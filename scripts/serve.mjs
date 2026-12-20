import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep, join } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../dist', import.meta.url));
const research = process.argv.includes('--research');
const presentation = research && process.argv.includes('--desk');
let port = Number(process.env.RESEARCHER_PORT ?? (presentation ? 4184 : research ? 4182 : 4173));
let origin;
let catalog;
let researchApi;
let newsroom, desk;
if (research) {
  const [{ WorkspaceCatalog }, api, { readLibrary }] = await Promise.all([
    import('../research-core/workspace/workspace-catalog.mjs'), import('./research-api.mjs'),
    import('../research-core/workspace/case-library.mjs')
  ]);
  researchApi = api.researchApi;
  const root = process.env.RESEARCHER_HOME ?? process.env.RESEARCHER_WORKSPACE ?? fileURLToPath(new URL('../.researcher/', import.meta.url));
  const directory = presentation ? join(root, 'presentation') : root;
  const { Newsroom } = await import('../research-core/desk/runtime.mjs');
  const deskPath = join(directory, 'newsroom');
  newsroom = () => desk ??= new Newsroom(deskPath);
  if (presentation || existsSync(join(deskPath, 'desk.sqlite'))) newsroom();
  const library = process.env.RESEARCHER_EMPTY === '1' ? { seeds:[] } : readLibrary();
  catalog = new WorkspaceCatalog({
    directory, seeds: library.seeds,
    labels: new Map(library.entries?.map(item => [item.studyId, item.label])),
    seedDirectory: presentation ? undefined : process.env.RESEARCHER_WORKSPACE,
    artifacts: library.artifacts
  });
}
const types = {
  '.html': 'text/html;charset=utf-8', '.css': 'text/css;charset=utf-8',
  '.mjs': 'application/javascript;charset=utf-8', '.js': 'application/javascript;charset=utf-8',
  '.json': 'application/json;charset=utf-8', '.pdf': 'application/pdf', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml'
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
        request.headers.host === 'localhost:' + port ? 'http://localhost:' + port : origin, newsroom);
      else response.writeHead(404).end();
      return;
    }
    const showDesk = research && url.pathname === '/desk';
    const pathname = showDesk ? '/src/desk/index.html' : url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = resolve(base, '.' + pathname);
    if (!file.startsWith(base + sep) || !(await stat(file)).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const headers = {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
    };
    if (pathname === '/src/desk/index.html') {
      headers['Content-Security-Policy'] = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
    }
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
const deskTimer = research && setInterval(() => {
  if (desk) desk.tick().catch(() => console.warn('Пульт · сбой очереди'));
}, 1000);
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
  clearInterval(deskTimer);
  server.close(async () => { await desk?.close(); catalog?.close(); });
  server.closeIdleConnections();
  process.stdin.pause();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, shutdown);
if (process.argv.includes('--desktop')) {
  process.stdin.once('end', shutdown);
  process.stdin.resume();
}
