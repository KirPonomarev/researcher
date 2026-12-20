import { distributeLibrary } from './distribute-library.mjs';
import { readLibrary } from '../research-core/workspace/case-library.mjs';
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

const library = readLibrary();
await rm(out, { recursive: true, force: true });
await Promise.all(['sqlite', 'ocr/core', 'ocr/lang'].map(directory =>
  mkdir(join(out, 'vendor', directory), { recursive: true })));
await Promise.all([
  ...['index.html', 'styles.css', 'src'].map(name =>
    cp(join(root, name), join(out, name), { recursive: true })),
  ...sqliteFiles.map(name => cp(join(sqlite, name), join(out, 'vendor/sqlite', name))),
  cp(join(pdf, 'build/pdf.min.mjs'), join(out, 'vendor/pdf.mjs')),
  cp(join(pdf, 'build/pdf.worker.min.mjs'), join(out, 'vendor/pdf.worker.mjs')),
  ...['cmaps', 'standard_fonts', 'wasm', 'iccs'].map(name =>
    cp(join(pdf, name), join(out, 'vendor', name), { recursive: true })),
  cp(join(root, 'THIRD_PARTY_NOTICES.md'), join(out, 'vendor/THIRD_PARTY_NOTICES.txt')),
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

distributeLibrary(library, join(out, 'data'));
