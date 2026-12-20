import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sha } from './workspace-primitives.mjs';

// Both the static demo and the local workspace must bind extracted pages to
// the exact same original. Never mutate the caller's seed across openings.
export function prepareSeed(input, artifacts, store) {
  const corpus = structuredClone(input);
  for (const source of corpus.sources) {
    if (!source.artifact) continue;
    if (basename(source.artifact) !== source.artifact) throw new Error('Недопустимый путь оригинала.');
    const bytes = readFileSync(join(artifacts, source.artifact));
    source.digest = sha(bytes);
    const derivedPath = join(artifacts, source.artifact.replace(/\.pdf$/, '.pages.json'));
    if (derivedPath !== join(artifacts, source.artifact) && existsSync(derivedPath)) {
      const derived = JSON.parse(readFileSync(derivedPath, 'utf8'));
      if (derived.pdfSha256 !== source.digest || !Array.isArray(derived.pages)) {
        throw new Error('Извлечённый текст привязан к другой редакции PDF.');
      }
      source.pages.push(...derived.pages);
    }
    store(source, bytes);
  }
  return corpus;
}
