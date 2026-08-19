import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const host = '127.0.0.1';
const port = 4321;
const allowed = new Set([
  'index.html',
  'app.js',
  'core.mjs',
  'mode.mjs',
  'styles.css',
  'sample-snapshot.json',
  'demo-snapshot.json',
  'robots.txt',
  'og.png',
]);
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
};

const server = createServer((request, response) => {
  const url = new URL(request.url || '/', `http://${host}:${port}`);
  const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (request.method !== 'GET' || !allowed.has(name)) {
    response.writeHead(404).end('Not found');
    return;
  }
  try {
    const path = join(dist, name);
    const stat = statSync(path);
    response.writeHead(200, {
      'Content-Type': mime[extname(path)] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    });
    createReadStream(path).pipe(response);
  } catch {
    response.writeHead(404).end('Not found');
  }
});

server.listen(port, host, () => {
  console.log(`Public sample preview: http://${host}:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
