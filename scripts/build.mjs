import { prepareSeed } from './seed-corpus.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'dist');
const sqlite = join(root, 'node_modules/@sqlite.org/sqlite-wasm/dist');
const pdf = join(root, 'node_modules/pdfjs-dist');
const tesseract = join(root, 'node_modules/tesseract.js');
const ocrCore = join(root, 'node_modules/tesseract.js-core');
const ocrLanguages = join(root, 'node_modules/@tesseract.js-data');
const sqliteFiles = (await readdir(sqlite)).filter(name => /^(?:index\.mjs|LICENSE\.md|sqlite3(?:[.-].*))$/.test(name));
const ocrCoreFiles = [
  'tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm.js', 'LICENSE'
];

await rm(out, { recursive: true, force: true });
await Promise.all(['sqlite', 'ocr/core', 'ocr/lang'].map(directory =>
  mkdir(join(out, 'vendor', directory), { recursive: true })));
await Promise.all([
  ...['index.html', 'styles.css', 'src'].map(name =>
    cp(join(root, name), join(out, name), { recursive: true })),
  cp(join(root, 'data/demo.json'), join(out, 'data/demo.json')),
  ...sqliteFiles.map(name => cp(join(sqlite, name), join(out, 'vendor/sqlite', name))),
  cp(join(pdf, 'build/pdf.min.mjs'), join(out, 'vendor/pdf.mjs')),
  cp(join(pdf, 'build/pdf.worker.min.mjs'), join(out, 'vendor/pdf.worker.mjs')),
  ...['cmaps', 'standard_fonts', 'wasm', 'iccs'].map(name =>
    cp(join(pdf, name), join(out, 'vendor', name), { recursive: true })),
  cp(join(pdf, 'LICENSE'), join(out, 'vendor/pdf-license.txt')),
  cp(join(tesseract, 'dist/tesseract.esm.min.js'), join(out, 'vendor/ocr/tesseract.mjs')),
  ...['worker.min.js', 'worker.min.js.LICENSE.txt', 'tesseract.min.js.LICENSE.txt'].map(name =>
    cp(join(tesseract, 'dist', name), join(out, 'vendor/ocr', name))),
  cp(join(tesseract, 'LICENSE.md'), join(out, 'vendor/ocr/LICENSE.md')),
  ...ocrCoreFiles.map(name => cp(join(ocrCore, name), join(out, 'vendor/ocr/core', name))),
  ...['rus', 'eng'].map(language => cp(
    join(ocrLanguages, language, '4.0.0_best_int', language + '.traineddata.gz'),
    join(out, 'vendor/ocr/lang', language + '.traineddata.gz')
  ))
]);

// Allowlist the publishable case. Never include a live SQLite database, user
// exports, operational scripts or bot state in GitHub Pages.
const wolfCase = JSON.parse(readFileSync(join(root, 'data/wolves.json'), 'utf8'));
await mkdir(join(out, 'data/artifacts'), { recursive: true });
const prepared = prepareSeed(wolfCase, join(root, 'data/artifacts'), (source, bytes) => {
  if (source.artifact !== 'hoy-2022.pdf') throw new Error('Вне списка публичных оригиналов.');
  writeFileSync(join(out, 'data/artifacts', source.artifact), bytes);
});
writeFileSync(join(out, 'data/wolves.json'), JSON.stringify(prepared));
await cp(join(root, 'data/artifacts/README.md'), join(out, 'data/artifacts/README.md'));
