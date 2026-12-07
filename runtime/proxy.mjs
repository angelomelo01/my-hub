import { request as httpRequest } from 'node:http';
import { pipeline } from 'node:stream';

const hopByHop = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

export function forwardedHeaders(headers) {
  const namedByConnection = new Set(String(headers.connection || '')
    .split(',').map(value => value.trim().toLowerCase()));
  return Object.fromEntries(Object.entries(headers)
    .filter(([name]) => name !== 'x-hub-page-gateway' && !hopByHop.has(name) && !namedByConnection.has(name)));
}

export function proxyToPython(request, reply, gateway) {
  return forwardToPython(18787, request, reply, gateway);
}

export function forwardToPython(port, request, reply, gateway) {
  const input = request.raw;
  const output = reply.raw;
  const headers = forwardedHeaders(input.headers);
  const gatewayHeaders = {};
  if (gateway) {
    headers['x-hub-page-gateway'] = gateway.token;
    delete headers['x-app-password'];
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (name.startsWith('access-control-') || name === 'vary') gatewayHeaders[name] = value;
    }
  }
  reply.hijack();
  const upstream = httpRequest({
    hostname: '127.0.0.1',
    port,
    method: input.method,
    path: gateway?.path ?? input.url,
    headers,
  }, response => {
    const headers = forwardedHeaders(response.headers);
    headers['x-my-hub-backend'] = 'fastify';
    output.writeHead(response.statusCode, { ...headers, ...gatewayHeaders });
    pipeline(response, output, () => {});
  });

  upstream.setTimeout(30000, () => upstream.destroy());
  upstream.on('error', () => {
    if (output.headersSent || output.destroyed) {
      if (!output.destroyed) output.destroy();
      return;
    }
    output.writeHead(502, {
      ...gatewayHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    output.end(input.method === 'HEAD' ? undefined : '{"error":"The Python preview is unavailable."}');
  });

  input.on('error', () => upstream.destroy());
  output.on('close', () => {
    if (!output.writableFinished) upstream.destroy();
  });
  input.pipe(upstream);
}
