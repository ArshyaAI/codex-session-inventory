import { randomUUID } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sanitizePayloadForDemo } from './lib/demo-sanitize.mjs';
import {
  DatabaseUnavailableError,
  DEFAULT_DB_PATH,
  SessionStore,
  UnsupportedSchemaError,
} from './lib/session-store.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const HOST = '127.0.0.1';
const DEFAULT_PORT = 4317;
const POLL_MS = 2_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const SAFE_STATIC_FILES = new Set(['index.html', 'styles.css', 'app.js', 'core.mjs', 'mode.mjs']);

function shareSafeRequested(url) {
  return url.searchParams.get('share') === '1' || url.searchParams.get('demo') === '1';
}

export function requestedPort(argv) {
  const index = argv.indexOf('--port');
  if (index === -1) return DEFAULT_PORT;
  const value = Number(argv[index + 1]);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error('--port must be an integer between 1 and 65535');
  }
  return value;
}

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'clipboard-write=(self)',
  };
}

function jsonBody(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...securityHeaders(),
  });
  res.end(body);
}

function json(res, status, payload) {
  jsonBody(res, status, JSON.stringify(payload));
}

function sendStatic(res, fileName) {
  if (!SAFE_STATIC_FILES.has(fileName)) {
    json(res, 404, { error: 'Not found' });
    return;
  }

  try {
    const filePath = join(PUBLIC, fileName);
    const stat = statSync(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      ...securityHeaders(),
    });
    createReadStream(filePath).pipe(res);
  } catch {
    json(res, 404, { error: 'Not found' });
  }
}

function databaseState(error) {
  if (error instanceof UnsupportedSchemaError) return 'unsupported-schema';
  if (error instanceof DatabaseUnavailableError && error.causeCode === 'read locked') {
    return 'reconnecting-locked';
  }
  return 'reconnecting-unavailable';
}

function stateLabel(state) {
  if (state === 'connected') return 'SNAPSHOT STREAM CONNECTED';
  if (state === 'reconnecting-locked') return 'RECONNECTING · READ LOCKED';
  if (state === 'reconnecting-unavailable') return 'RECONNECTING · DATABASE UNAVAILABLE';
  if (state === 'unsupported-schema') return 'UNSUPPORTED CODEX STATE SCHEMA';
  return 'LOADING LOCAL SNAPSHOT';
}

export function createSessionServer({
  dbPath = DEFAULT_DB_PATH,
  host = HOST,
  port = DEFAULT_PORT,
  pollMs = POLL_MS,
  serverSessionId = randomUUID(),
  storeFactory = (path) => new SessionStore(path),
} = {}) {
  let store = null;
  let currentSnapshot = null;
  let shareSafeSnapshot = null;
  let normalWire = '';
  let shareSafeWire = '';
  let revision = 0;
  let streamState = 'loading';
  let lastSuccessfulAt = null;
  let terminal = false;
  let refreshing = false;
  let pollTimer = null;
  let heartbeatTimer = null;
  const clients = new Set();

  function statusPayload() {
    return {
      state: streamState,
      label: stateLabel(streamState),
      lastSuccessfulAt,
      revision: currentSnapshot?.revision ?? 0,
      serverSessionId,
    };
  }

  function writeEvent(client, name, body, id = null) {
    if (id) client.res.write(`id: ${id}\n`);
    client.res.write(`event: ${name}\ndata: ${body}\n\n`);
  }

  function writeCurrentSnapshot(client) {
    if (!currentSnapshot) return;
    const body = client.shareSafe ? shareSafeWire : normalWire;
    writeEvent(client, 'snapshot-replace', body, `${serverSessionId}:${currentSnapshot.revision}`);
  }

  function writeStatus(client) {
    const body = JSON.stringify(statusPayload());
    const event = terminal ? 'unsupported-schema' : 'status';
    writeEvent(client, event, body);
  }

  function broadcastSnapshot() {
    for (const client of clients) {
      writeCurrentSnapshot(client);
      writeStatus(client);
    }
  }

  function broadcastStatus() {
    for (const client of clients) writeStatus(client);
  }

  function acceptSnapshot(rawSnapshot) {
    revision += 1;
    currentSnapshot = Object.freeze({
      ...rawSnapshot,
      serverSessionId,
      revision,
      pollMs,
    });
    shareSafeSnapshot = Object.freeze(sanitizePayloadForDemo(currentSnapshot));
    normalWire = JSON.stringify(currentSnapshot);
    shareSafeWire = JSON.stringify(shareSafeSnapshot);
    streamState = 'connected';
    lastSuccessfulAt = currentSnapshot.generatedAt;
    terminal = false;
    broadcastSnapshot();
  }

  function closeStore() {
    store?.close();
    store = null;
  }

  function handleRuntimeFailure(error) {
    closeStore();
    streamState = databaseState(error);
    if (streamState === 'unsupported-schema') terminal = true;
    broadcastStatus();
  }

  function openAndSnapshot() {
    const nextStore = storeFactory(dbPath);
    try {
      const snapshot = nextStore.snapshot();
      store = nextStore;
      acceptSnapshot(snapshot);
    } catch (error) {
      nextStore.close();
      throw error;
    }
  }

  function pollNow() {
    if (terminal || refreshing) return false;
    refreshing = true;
    try {
      if (!store) {
        openAndSnapshot();
        return true;
      }
      const replacement = store.refreshIfChanged();
      if (!replacement) return false;
      acceptSnapshot(replacement);
      return true;
    } catch (error) {
      handleRuntimeFailure(error);
      return false;
    } finally {
      refreshing = false;
    }
  }

  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${host}:${port}`);

      if (req.method !== 'GET') {
        json(res, 405, { error: 'Method not allowed' });
        return;
      }

      if (url.pathname === '/api/health') {
        json(res, 200, {
          ok: streamState === 'connected',
          state: streamState,
          pollMs,
          clients: clients.size,
          revision: currentSnapshot?.revision ?? 0,
          lastSuccessfulAt,
        });
        return;
      }

      if (url.pathname === '/api/snapshot') {
        const shareSafe = shareSafeRequested(url);
        const snapshot = shareSafe ? shareSafeSnapshot : currentSnapshot;
        if (!snapshot) {
          json(res, 503, { error: 'No complete snapshot available' });
          return;
        }
        json(res, 200, { ...snapshot, streamState, lastSuccessfulAt });
        return;
      }

      if (url.pathname === '/api/events') {
        const client = {
          res,
          shareSafe: shareSafeRequested(url),
        };
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          ...securityHeaders(),
        });
        res.write('retry: 1500\n\n');
        clients.add(client);
        // A complete current snapshot on every subscription closes the race
        // between /api/snapshot and EventSource registration. Revision guards
        // make the duplicate harmless.
        writeCurrentSnapshot(client);
        writeStatus(client);
        req.on('close', () => clients.delete(client));
        return;
      }

      const fileName = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      sendStatic(res, fileName);
    } catch {
      json(res, 500, { error: 'Local server error' });
    }
  });

  async function start() {
    if (server.listening) return api;
    openAndSnapshot();

    await new Promise((resolveStart, rejectStart) => {
      const onError = (error) => {
        server.off('listening', onListening);
        closeStore();
        rejectStart(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolveStart();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });

    pollTimer = setInterval(pollNow, pollMs);
    pollTimer.unref();
    heartbeatTimer = setInterval(() => {
      for (const client of clients) client.res.write(': heartbeat\n\n');
    }, 15_000);
    heartbeatTimer.unref();
    return api;
  }

  async function close() {
    if (pollTimer) clearInterval(pollTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    pollTimer = null;
    heartbeatTimer = null;
    for (const client of clients) client.res.end();
    clients.clear();
    closeStore();
    if (!server.listening) return;
    await new Promise((resolveClose) => server.close(resolveClose));
  }

  function getState() {
    return {
      ...statusPayload(),
      clients: clients.size,
      count: currentSnapshot?.count ?? 0,
      terminal,
    };
  }

  const api = {
    server,
    start,
    close,
    pollNow,
    getState,
    address: () => server.address(),
  };

  return api;
}

const isMain = process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  let app = null;
  try {
    const port = requestedPort(process.argv.slice(2));
    app = createSessionServer({ port });
    await app.start();
    console.log(`Codex Session Inventory: http://${HOST}:${port}`);
    console.log('Local, read-only metadata. Database recency is not runtime liveness.');

    const shutdown = async () => {
      await app.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    await app?.close();
    if (error instanceof UnsupportedSchemaError || error instanceof DatabaseUnavailableError) {
      console.error(error.message);
      process.exitCode = error.exitCode;
    } else {
      console.error(error?.message || 'Codex Session Inventory failed to start.');
      process.exitCode = 2;
    }
  }
}

export { DEFAULT_PORT, HOST, POLL_MS };
