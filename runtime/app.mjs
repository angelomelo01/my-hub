import Fastify from 'fastify';

import { handleRead, readPaths } from './read-api.mjs';
import { proxyToPython } from './proxy.mjs';
import { registerAppData } from './app-data.mjs';

export function createApp(repository, apiKey, proxy = proxyToPython, gatewayToken) {
  const app = Fastify({ logger: false, exposeHeadRoutes: false, bodyLimit: 8 * 1024 * 1024 });
  app.addHook('onClose', async () => repository.close());
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.split('?', 1)[0].startsWith('/api/app-data/')) {
      reply
        .header('Access-Control-Allow-Origin', '*')
        .header('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS')
        .header('Access-Control-Allow-Headers', 'X-App-Password, Content-Type')
        .header('Access-Control-Max-Age', '600')
        .header('Vary', 'Origin')
        .header('Cache-Control', 'no-store')
        .header('X-Content-Type-Options', 'nosniff');
    }
  });
  app.setErrorHandler((error, request, reply) => {
    const status = error.statusCode === 413 ? 413 : 400;
    reply.code(status).send({ error: status === 413 ? 'Request body is too large.' : 'Invalid request.' });
  });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.split('?', 1)[0].startsWith('/api/app-data/')) {
      return reply.code(404).send({ error: 'Endpoint not found.' });
    }
    return reply.code(404).send({ message: 'Not Found' });
  });

  registerAppData(app, repository, proxy, gatewayToken);

  for (const path of readPaths) {
    app.route({
      method: ['GET', 'HEAD'],
      url: path,
      handler(request, reply) {
        const headers = request.raw.rawHeaders;
        const keys = [];
        for (let index = 0; index < headers.length; index += 2) {
          if (headers[index].toLowerCase() === 'x-api-key') keys.push(headers[index + 1]);
        }
        const result = handleRead(path, keys, apiKey, repository);
        return reply
          .code(result.status)
          .header('X-My-Hub-Backend', 'fastify')
          .header('Cache-Control', 'no-store')
          .header('X-Content-Type-Options', 'nosniff')
          .header('X-Frame-Options', 'DENY')
          .header('Referrer-Policy', 'no-referrer')
          .type('application/json; charset=utf-8')
          .send(result.body);
      },
    });
  }

  for (const path of ['/', '/*']) {
    app.all(path, {
      async onRequest(request, reply) {
        return proxy(request, reply);
      },
    }, () => {});
  }
  return app;
}
