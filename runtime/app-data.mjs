import { createHash, scryptSync, timingSafeEqual } from 'node:crypto';

const MAX_DATA_BYTES = 1024 * 1024;
const PASSWORD_VERSION = 1;
const failures = new Map();
const dummySalt = Buffer.alloc(16, 7);
const dummyDigest = scryptSync('not-a-real-app-password', dummySalt, 32, {
  N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024,
});

const validAppId = value => /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(value);
const jsonError = (reply, status, message) => reply.code(status).send({ error: message });
const isoNow = () => new Date().toISOString().replace('.000Z', 'Z');

function sameBytes(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

function passwordMatches(repository, appId, supplied) {
  let row;
  try {
    row = repository.getAppPassword(appId);
  } catch {
    return null;
  }
  const salt = row?.salt ? Buffer.from(row.salt) : dummySalt;
  const expected = row?.digest ? Buffer.from(row.digest) : dummyDigest;
  const actual = scryptSync(supplied, salt, 32, {
    N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024,
  });
  const matches = sameBytes(actual, expected);
  return Boolean(row && row.version === PASSWORD_VERSION && matches);
}

function rateLimitKey(request, appId) {
  const address = request.headers['cf-connecting-ip'] || request.ip || request.socket?.remoteAddress || 'unknown';
  return createHash('sha256').update(address).digest('hex') + ':' + appId;
}

function checkPassword(request, appId, repository, reply) {
  const key = rateLimitKey(request, appId);
  const now = Date.now();
  let state = failures.get(key);
  if (state?.blockedUntil && state.blockedUntil <= now) {
    failures.delete(key);
    state = undefined;
  }
  if (state && state.blockedUntil > now) {
    reply.header('Retry-After', String(Math.ceil((state.blockedUntil - now) / 1000)));
    jsonError(reply, 429, 'Too many failed app password attempts. Try again later.');
    return false;
  }
  const supplied = request.headers['x-app-password'];
  let matched = false;
  if (typeof supplied === 'string' && supplied.length <= 1024) {
    matched = passwordMatches(repository, appId, supplied);
    if (matched === null) {
      jsonError(reply, 503, 'App data storage is temporarily unavailable.');
      return false;
    }
  } else {
    passwordMatches(repository, appId, '');
  }
  if (!matched) {
    const count = (state?.count ?? 0) + 1;
    failures.set(key, { count, blockedUntil: count >= 5 ? now + 15 * 60 * 1000 : 0 });
    if (failures.size > 10_000) {
      for (const [entry, value] of failures) {
        if (value.blockedUntil && value.blockedUntil <= now) failures.delete(entry);
      }
    }
    jsonError(reply, 401, 'A valid X-App-Password is required.');
    return false;
  }
  failures.delete(key);
  return true;
}

function cors(reply, methods = 'GET, PUT, DELETE, OPTIONS') {
  return reply
    .header('Access-Control-Allow-Origin', '*')
    .header('Access-Control-Allow-Methods', methods)
    .header('Access-Control-Allow-Headers', 'X-App-Password, Content-Type')
    .header('Access-Control-Max-Age', '600')
    .header('Vary', 'Origin')
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff');
}

export function registerAppData(app, repository, proxy, gatewayToken) {
  for (const [suffix, methods] of [
    ['', ['GET', 'POST']],
    ['/:recordId', ['GET', 'PUT', 'PATCH', 'DELETE']],
  ]) {
    app.route({
      method: [...methods, 'OPTIONS'],
      url: '/api/app-data/:appId/collections/:name/records' + suffix,
      onRequest(request, reply) {
        cors(reply, 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        const { appId, name, recordId } = request.params;
        if (!validAppId(appId)) return jsonError(reply, 400, 'Invalid appId.');
        if (!/^[a-z0-9-]{1,48}$/.test(name) || `app-${appId}-${name}`.length > 48) {
          return jsonError(reply, 400, 'The mapped collection name must fit in 48 characters.');
        }
        if (recordId && !/^[0-9a-f-]{36}$/.test(recordId)) return jsonError(reply, 404, 'Record not found.');
        if (request.method === 'OPTIONS') return reply.code(204).send();
        if (!checkPassword(request, appId, repository, reply)) return reply;
        if (!gatewayToken) return jsonError(reply, 503, 'Page Collections are temporarily unavailable.');
        const queryIndex = request.url.indexOf('?');
        const query = queryIndex < 0 ? '' : request.url.slice(queryIndex);
        const path = `/internal/page-collections/${appId}/${name}/records` + (recordId ? '/' + recordId : '');
        return proxy(request, reply, { path: path + query, token: gatewayToken });
      },
      handler() {},
    });
  }

  app.route({
    method: 'OPTIONS',
    url: '/api/app-data/:appId',
    handler(request, reply) {
      cors(reply);
      if (!validAppId(request.params.appId)) return jsonError(reply, 400, 'Invalid appId.');
      return reply.code(204).send();
    },
  });

  app.route({
    method: ['GET', 'PUT', 'DELETE'],
    url: '/api/app-data/:appId',
    handler(request, reply) {
      cors(reply);
      const { appId } = request.params;
      if (!validAppId(appId)) return jsonError(reply, 400, 'Invalid appId.');
      if (!checkPassword(request, appId, repository, reply)) return reply;

      try {
        if (request.method === 'GET') {
          const saved = repository.getAppData(appId);
          if (!saved) return jsonError(reply, 404, 'No saved data exists for this app.');
          return reply.send({ appId, data: JSON.parse(saved.data), updatedAt: saved.updatedAt });
        }
        if (request.method === 'DELETE') {
          repository.deleteAppData(appId);
          return reply.send({ ok: true });
        }
        if (!request.isMultipart && request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
          return jsonError(reply, 415, 'Content-Type must be application/json.');
        }
        if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body) || !Object.hasOwn(request.body, 'data')) {
          return jsonError(reply, 400, 'Body must be a JSON object containing data.');
        }
        const serialized = JSON.stringify(request.body.data);
        if (Buffer.byteLength(serialized, 'utf8') > MAX_DATA_BYTES) {
          return jsonError(reply, 413, 'App data exceeds the 1 MiB limit.');
        }
        const updatedAt = isoNow();
        repository.putAppData(appId, serialized, updatedAt);
        return reply.send({ appId, data: request.body.data, updatedAt });
      } catch {
        return jsonError(reply, 503, 'App data storage is temporarily unavailable.');
      }
    },
  });
}
