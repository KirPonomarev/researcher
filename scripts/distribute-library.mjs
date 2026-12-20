import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareSeed } from '../research-core/workspace/seed-corpus.mjs';

// Neither distribution may include a private archive dropped next to a demo.
// Browser pages are materialized. The native app also needs the raw seed files.
export function distributeLibrary(library, target, { native = false } = {}) {
  const { catalog, directory, entries, artifacts } = library;
  const assets = join(target, 'artifacts');
  mkdirSync(assets, { recursive:true });
  copyFileSync(join(artifacts, 'README.md'), join(assets, 'README.md'));
  writeFileSync(join(target,'catalog.json'), JSON.stringify(catalog));
  for (const { file, corpus } of entries) {
    const prepared = prepareSeed(corpus, artifacts, (source, bytes) => {
      writeFileSync(join(assets, source.artifact), bytes);
      const name = source.artifact.replace(/\.pdf$/, '.pages.json');
      if (native && existsSync(join(artifacts, name))) copyFileSync(join(artifacts, name), join(assets, name));
    });
    if (native) copyFileSync(join(directory, file), join(target, file));
    else writeFileSync(join(target, file), JSON.stringify(prepared));
  }
}
