import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const artifact = fileURLToPath(new URL('../data/artifacts/hoy-2022.pdf', import.meta.url));
const file = readFileSync(artifact);
const pages = execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', artifact, '-'], { encoding: 'utf8' }).split('\f');
if (!pages.at(-1)?.trim()) pages.pop();
if (pages.length !== 9 || pages.some(page => !page.trim())) throw new Error('В проверенном PDF ожидается девять непустых страниц.');
const derived = {
  source: 'https://doi.org/10.3389/fevo.2022.819137',
  license: 'CC BY 4.0',
  tool: execFileSync('pdftotext', ['-v'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || 'pdftotext',
  pdfSha256: createHash('sha256').update(file).digest('hex'),
  pages: pages.map((page, i) => ({
    label: 'PDF с. ' + (i + 1) + ' · текст оригинала', text: page.trim(), artifactPage: i + 1, method: 'native'
  }))
};
writeFileSync(new URL('../data/artifacts/hoy-2022.pages.json', import.meta.url), JSON.stringify(derived, null, 2) + '\n');
console.log('Извлечено страниц · ' + pages.length);
