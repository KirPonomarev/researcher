import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../dist', import.meta.url));
const research = process.argv.includes('--research');
let port = Number(process.env.RESEARCHER_PORT ?? (research ? 4182 : 4173));
let origin;
let catalog;
let researchApi;
if (research) {
  const [{ WorkspaceCatalog }, api, corpus] = await Promise.all([
    import('./workspace-catalog.mjs'), import('./research-api.mjs'),
    readFile(new URL('../data/wolves.json', import.meta.url), 'utf8').then(JSON.parse)
  ]);
  researchApi = api.researchApi;
  const directory = process.env.RESEARCHER_HOME ?? process.env.RESEARCHER_WORKSPACE ?? fileURLToPath(new URL('../.researcher/', import.meta.url));
  catalog = new WorkspaceCatalog({
    directory, seedCorpus: process.env.RESEARCHER_EMPTY === '1' ? null : corpus,
    seedDirectory: process.env.RESEARCHER_WORKSPACE,
    artifacts: fileURLToPath(new URL('../data/artifacts/', import.meta.url))
  });
}
const types = {
  '.html': 'text/html;charset=utf-8', '.css': 'text/css;charset=utf-8',
  '.mjs': 'application/javascript;charset=utf-8', '.js': 'application/javascript;charset=utf-8',
  '.json': 'application/json;charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml'
};

const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== new URL(origin).host && request.headers.host !== 'localhost:' + port) {
      response.writeHead(403).end();
      return;
    }
    const url = new URL(request.url, origin);
    if (url.pathname.startsWith('/api/')) {
      if (catalog) await researchApi(catalog, request, response, url,
        request.headers.host === 'localhost:' + port ? 'http://localhost:' + port : origin);
      else response.writeHead(404).end();
      return;
    }
    const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = resolve(base, '.' + pathname);
    if (!file.startsWith(base + sep) || !(await stat(file)).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const headers = {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
    };
    if (catalog && pathname === '/index.html' && request.method !== 'HEAD') {
      const html = await readFile(file, 'utf8');
      response.writeHead(200, headers).end(html.replace('<head>',
        '<head>\n  <meta name="researcher-mode" content="local">'));
      return;
    }
    response.writeHead(200, headers);
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
const timer = catalog && setInterval(() => void catalog.tick(), 30000);
server.listen(port, '127.0.0.1', () => {
  port = server.address().port;
  origin = 'http://127.0.0.1:' + port;
  console.log('Ресерчер · ' + origin);
});
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  server.close(() => catalog?.close());
  server.closeIdleConnections();
  process.stdin.pause();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, shutdown);
if (process.argv.includes('--desktop')) {
  process.stdin.once('end', shutdown);
  process.stdin.resume();
}
