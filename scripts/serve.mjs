import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../dist', import.meta.url));
const port = Number(process.env.RESEARCHER_PORT ?? 4173);
const types = {
  '.html': 'text/html;charset=utf-8', '.css': 'text/css;charset=utf-8',
  '.mjs': 'application/javascript;charset=utf-8', '.js': 'application/javascript;charset=utf-8',
  '.json': 'application/json;charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png'
};

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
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
