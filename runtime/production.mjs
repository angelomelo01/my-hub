import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { createApp } from './app.mjs';
import { forwardToPython } from './proxy.mjs';
import { openRepository } from './repository.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = process.env.MY_HUB_DATABASE || join(homedir(), '.local/share/my-hub/notes.sqlite3');
if (!isAbsolute(database)) {
  throw new Error('My Hub requires an absolute database path.');
}
const apiKey = Buffer.from(process.env.MY_HUB_AGENT_KEY ?? '');
const portValue = process.env.MY_HUB_PORT || '8787';
const publicPort = Number(portValue);
if (!/^\d+$/.test(portValue) || publicPort < 1 || publicPort > 65535) {
  throw new Error('MY_HUB_PORT must be an integer from 1 to 65535.');
}

const gatewayToken = randomBytes(32).toString('hex');
const pythonCommand = process.env.MY_HUB_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const python = spawn(pythonCommand, [join(root, 'server.py'), '--database', database, '--port', '0'], {
  cwd: root,
  env: { ...process.env, MY_HUB_PORT: String(publicPort), MY_HUB_PAGE_GATEWAY_TOKEN: gatewayToken },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const lines = createInterface({ input: python.stdout });
const exited = new Promise(resolve => {
  python.once('error', error => resolve(error));
  python.once('close', (code, signal) => resolve(new Error('Python origin stopped (' + (signal ?? code) + ').')));
});

let readyTimeout;
const ready = new Promise(resolve => {
  lines.on('line', line => {
    console.log(line);
    const match = /^My Hub listening at http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
    if (match) resolve(Number(match[1]));
  });
  readyTimeout = setTimeout(() => resolve(new Error('Python origin did not become ready.')), 20000);
});

let app;
let stopping = false;

async function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  try {
    if (app) await app.close();
  } catch {
    process.exitCode = 1;
  } finally {
    if (python.exitCode === null && python.signalCode === null) python.kill();
  }
}

process.once('SIGINT', () => { void stop(0); });
process.once('SIGTERM', () => { void stop(0); });

try {
  const port = await Promise.race([ready, exited]);
  clearTimeout(readyTimeout);
  if (port instanceof Error) throw port;
  if (!stopping) {
    const repository = openRepository(database);
    app = createApp(repository, apiKey, (request, reply, gateway) => forwardToPython(port, request, reply, gateway), gatewayToken);
    const address = await app.listen({ host: '127.0.0.1', port: publicPort });
    console.log('My Hub Fastify listening at ' + address);
    const outcome = await exited;
    if (!stopping) throw outcome;
  }
} catch (error) {
  clearTimeout(readyTimeout);
  if (!stopping) {
    console.error(error.message);
    await stop(1);
  }
}
