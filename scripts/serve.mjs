import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../dist', import.meta.url));
const research = process.argv.includes('--research');
const port = Number(process.env.RESEARCHER_PORT ?? (research ? 4182 : 4173));
const origin = 'http://127.0.0.1:' + port;
let workspace;
let researchApi;
if (research) {
  const [{ LocalWorkspace }, api, corpus] = await Promise.all([
    import('./local-workspace.mjs'), import('./research-api.mjs'),
    readFile(new URL('../data/wolves.json', import.meta.url), 'utf8').then(JSON.parse)
  ]);
  researchApi = api.researchApi;
  workspace = new LocalWorkspace({
    directory: process.env.RESEARCHER_WORKSPACE ?? fileURLToPath(new URL('../.researcher/wolf-study/', import.meta.url)),
    artifacts: fileURLToPath(new URL('../data/artifacts/', import.meta.url)),
    corpus
  });
}
const types = {
  '.html': 'text/html;charset=utf-8', '.css': 'text/css;charset=utf-8',
  '.mjs': 'application/javascript;charset=utf-8', '.js': 'application/javascript;charset=utf-8',
  '.json': 'application/json;charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png'
};

createServer(async (request, response) => {
  try {
    if (request.headers.host !== new URL(origin).host && request.headers.host !== 'localhost:' + port) {
      response.writeHead(403).end();
      return;
    }
    const url = new URL(request.url, origin);
    if (url.pathname.startsWith('/api/')) {
      if (workspace) await researchApi(workspace, request, response, url,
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
    response.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log('Ресерчер · http://127.0.0.1:' + port));
