import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLibrary } from '../research-core/workspace/case-library.mjs';
import { WorkspaceCatalog } from '../research-core/workspace/workspace-catalog.mjs';
import { exportBackup } from '../research-core/workspace/workspace-backup.mjs';
import { runStudy } from '../research-core/workspace/study-session.mjs';
import { verdicts } from '../src/study.js';

const home = process.env.RESEARCHER_HOME ?? process.env.RESEARCHER_WORKSPACE ?? fileURLToPath(new URL('../.researcher/',import.meta.url));
const { entries, seeds, artifacts } = readLibrary();
const args = process.argv.slice(2);
const save = args.includes('--save');
const check = args.includes('--check');
const [key, ...extra] = args.filter(arg => !['--save','--check'].includes(arg));
if (extra.length || save && check || save && !key) {
  throw new Error('npm run study -- <ключ дела> [--save] или npm run study -- --check');
}

if (!key && !check) {
  for (const item of entries.filter(e => e.studyId)) console.log(item.key + ' · ' + item.corpus.study.title);
} else {
  const directory = save ? home : mkdtempSync(join(tmpdir(), 'researcher-run-'));
  const catalog = new WorkspaceCatalog({ directory, seeds, artifacts,
    seedDirectory:save ? process.env.RESEARCHER_WORKSPACE : undefined });
  try {
    const ids = key ? [entries.find(e => e.key === key)?.studyId ?? key] : seeds.map(s => s.study.id);
    for (const id of ids) {
      const workspace = catalog.open(id);
      const { summary, report } = await runStudy(workspace, { issue:!check });
      console.log(`${workspace.corpus.study.title} · источников ${summary.sources}, шагов ${summary.steps}, повтор совпал.`);
      for (const target of summary.targets) {
        console.log('  ' + target.id + ' · ' + verdicts[target.recommendation]);
        if (check && target.editorial !== target.recommendation) {
          throw new Error('Проверьте расхождение с эталоном · ' + target.id);
        }
      }
      if (check) continue;
      const folder = join(home, 'exports', id, report.id);
      mkdirSync(folder, { recursive:true, mode:0o700 });
      const write = (name, value) => writeFileSync(join(folder, name), value, { flag:'wx', mode:0o600 });
      write('report.md', report.markdown);
      write('review.json', JSON.stringify(summary, null, 2) + '\n');
      write('workspace.json', JSON.stringify(exportBackup(workspace)));
      console.log(folder);
    }
  } finally {
    catalog.close();
    if (!save) rmSync(directory, { recursive:true, force:true });
  }
}
