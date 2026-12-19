import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ResearchIndex } from '../src/engine.js';
import { StudyIndex, stances, verdicts } from '../src/study.js';

import { IntakeLedger } from './intake-ledger.mjs';
import { Laboratory } from '../research-core/laboratory.mjs';
import { Monitor } from '../research-core/monitor.mjs';
import { ProposalBridge } from '../research-core/bridge.mjs';
import { blankOrDate, day as today, digestPattern, now as stamp, putOriginal, sha, text, WorkspaceError } from './workspace-primitives.mjs';

export { WorkspaceError };

export function database(file) {
  const native = new DatabaseSync(file);
  native.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  return {
    exec(input) {
      if (typeof input === 'string') native.exec(input);
      else native.prepare(input.sql).run(...input.bind);
    },
    selectObject(sql, bind = []) {
      const row = native.prepare(sql).get(...bind);
      return row && { ...row };
    },
    selectObjects(sql, bind = []) {
      return native.prepare(sql).all(...bind).map(row => ({ ...row }));
    },
    selectValue(sql, bind = []) {
      const row = native.prepare(sql).get(...bind);
      return row && Object.values(row)[0];
    },
    transaction(fn) {
      native.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        native.exec('COMMIT');
        return result;
      } catch (error) {
        native.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => native.close()
  };
}

const operationsSchema = `
  CREATE TABLE IF NOT EXISTS intake (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, state TEXT NOT NULL,
    created TEXT NOT NULL, updated TEXT NOT NULL, error TEXT
  );
  CREATE TABLE IF NOT EXISTS intake_pages (
    intakeId TEXT NOT NULL REFERENCES intake(id), page INTEGER NOT NULL,
    label TEXT NOT NULL, text TEXT NOT NULL, method TEXT,
    PRIMARY KEY (intakeId, page)
  );
  CREATE TABLE IF NOT EXISTS search_runs (
    id INTEGER PRIMARY KEY, searchedAt TEXT NOT NULL,
    query TEXT NOT NULL, kind TEXT NOT NULL, asOf TEXT NOT NULL, hits TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS study_reports (
    id TEXT PRIMARY KEY, created TEXT NOT NULL, digest TEXT NOT NULL,
    snapshot TEXT NOT NULL, markdown TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS port_previews (
    id TEXT PRIMARY KEY, created TEXT NOT NULL, port TEXT NOT NULL, payload TEXT NOT NULL
  );
`;

export class LocalWorkspace {
  constructor({ directory, corpus, artifacts, workspaceId = corpus.study.id, clock, router, lookup, ports }) {
    this.workspaceId = workspaceId;
    this.directory = directory;
    this.corpus = structuredClone(corpus);
    this.blobs = join(directory, 'originals');
    mkdirSync(this.blobs, { recursive: true, mode: 0o700 });
    for (const source of this.corpus.sources) {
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
      putOriginal(this.blobs, source.digest, bytes);
    }
    const db = database(join(directory, 'research.sqlite'));
    if (db.selectValue('PRAGMA user_version') > 3) {
      db.close();
      throw new WorkspaceError('Эта папка требует более новой версии приложения.', 409);
    }
    const initialize = !db.selectValue("SELECT name FROM sqlite_schema WHERE name = 'sources'");
    this.index = new ResearchIndex(null, this.corpus, { db, initialize });
    this.study = new StudyIndex(this.index, this.corpus.study, this.corpus.claims, {
      sources: this.corpus.sources, links: this.corpus.sourceRelations
    });
    db.exec(operationsSchema);
    this.ledger = new IntakeLedger(this.index, this.blobs, digest => this.original(digest), { clock });
    this.lab = new Laboratory(this, { clock, router });
    this.monitor = new Monitor(this, { clock, lookup });
    this.bridge = new ProposalBridge(this, ports);
    this.correctSeedSite();
    db.exec('PRAGMA user_version = 3');
  }

  correctSeedSite() {
    // Correct only the two known seed records. Released reports and frozen
    // evidence retain their original bytes and historical group names.
    this.index.db.transaction(() => {
      for (const [sourceId, doi] of [['joly-2004','10.1007/s00442-004-1633-0'],['joly-erratum-2005','10.1007/s00442-004-1802-1']]) {
        const old = 'joly-messier-saskatchewan-moose';
        const row = this.index.db.selectObject('SELECT * FROM study_bibliography WHERE sourceId=? AND doi=? AND datasetKey=?', [sourceId,doi,old]);
        if (!row) continue;
        this.index.write('UPDATE study_bibliography SET datasetKey=? WHERE sourceId=?', ['joly-messier-quebec-moose', sourceId]);
        this.study.logAction({ kind: 'cataloged', actor: 'Миграция 3', sourceId,
          note: 'Исправлена метка ' + old + '. В таблице 1 указан Квебек. Саскачеван относится к университету авторов. DOI 10.1007/s00442-004-1802-1.' });
      }
    });
  }

  bundle(asOf = '') {
    return {
      ...this.corpus,
      workspace: { id: this.workspaceId, title: this.corpus.study.title },
      sources: this.index.sources().map(row => this.index.source(row.id)),
      claimRows: this.study.claims({ asOf: blankOrDate(asOf) }),
      localWorkspace: true
    };
  }

  original(digest) {
    if (!digestPattern.test(digest) || !existsSync(join(this.blobs, digest))) {
      throw new WorkspaceError('Оригинал не найден.', 404);
    }
    const bytes = readFileSync(join(this.blobs, digest));
    if (sha(bytes) !== digest) throw new Error('Контрольная сумма файла не совпадает.');
    return bytes;
  }

  startIntake(input) { return this.ledger.start(input); }
  intake(id) { return this.ledger.intake(id); }
  intakeList() { return this.ledger.list(); }
  begin(id, options) { return this.ledger.begin(id, options); }
  checkpoint(id, page, value, token) { return this.ledger.checkpoint(id, page, value, token); }
  complete(id, expected, token) { return this.ledger.complete(id, expected, token); }
  fail(id, error, token) { return this.ledger.fail(id, error, token); }

  recordSearch(input) {
    const query = text(input.query, 256, 'поисковый запрос');
    const kind = text(input.kind ?? '', 100, 'тип');
    const asOf = blankOrDate(input.asOf);
    const matches = this.index.search({ query, kind, asOf });
    const hits = matches.map(({ id, page, score }) => ({ id, page, score }));
    this.index.write('INSERT INTO search_runs(searchedAt, query, kind, asOf, hits) VALUES (?, ?, ?, ?, ?)', [
      stamp(), query, kind, asOf, JSON.stringify(hits)
    ]);
    return { matches };
  }

  review(id, input) {
    if (!Number.isSafeInteger(input.expectedRevision) || !Array.isArray(input.evidence) || input.evidence.length > 100) {
      throw new WorkspaceError('Недопустимая редакция утверждения.');
    }
    return this.study.review(id, input.expectedRevision, {
      revisionDate: today(), verdict: input.verdict, reasoning: text(input.reasoning, 5000, 'обоснование'),
      actor: input.actor,
      evidence: input.evidence.map(ref => ({
        sourceId: text(ref.sourceId, 100, 'источник'), page: Number(ref.page), stance: ref.stance,
        note: text(ref.note ?? '', 1200, 'заметка')
      }))
    });
  }

  publish(asOf = '') {
    const date = blankOrDate(asOf);
    const study = this.corpus.study;
    const claims = this.study.claims({ asOf: date }).map(claim => ({
      ...claim,
      evidence: claim.evidence.map(ref => ({
        ...this.index.citation(ref.sourceId, ref.page), stance: ref.stance, note: ref.note,
        independenceGroup: ref.independenceGroup, lineageStatus: ref.lineageStatus,
        lineageGroup: ref.lineageGroup, lineageRoots: ref.lineageRoots,
        lineageSnapshot: ref.lineageSnapshot, doi: ref.doi
      }))
    }));
    if (!claims.length) throw new WorkspaceError('На выбранную дату ещё нет редакций.');
    const manifest = this.index.sources({ asOf: date }).map(row => {
      const source = this.index.source(row.id);
      const manifest = source.digest && this.index.db.selectValue('SELECT manifest FROM intake WHERE id = ?', [source.digest]);
      return {
        id: source.id, version: source.version, artifactSha256: source.digest,
        projectionSha256: sha(JSON.stringify(source.pages)), url: source.url,
        extraction: manifest ? JSON.parse(manifest) : null
      };
    });
    const runs = this.index.db.selectObjects('SELECT * FROM search_runs ORDER BY id').filter(run =>
      !date || run.searchedAt.slice(0, 10) <= date
    ).map(run => ({ ...run, hits: JSON.parse(run.hits) }));
    const snapshot = {
      schemaVersion: 3, study, asOf: date || null, manifest, claims, runs,
      reviews: this.lab.forReport(claims),
      discovery: this.index.db.selectObjects("SELECT * FROM discovery_log WHERE ?='' OR substr(occurredAt,1,10)<=? ORDER BY rowid", [date, date])
        .map(row => ({ ...row, hits: JSON.parse(row.hits) })),
      lineage: this.study.lineage({ asOf: date }),
      actions: this.study.actions({ asOf: date, limit: 500 })
    };
    const digest = sha(JSON.stringify(snapshot));
    const id = randomUUID();
    const created = stamp();
    const markdown = reportMarkdown(snapshot, created, digest);
    this.index.write('INSERT INTO study_reports VALUES (?, ?, ?, ?, ?)', [
      id, created, digest, JSON.stringify(snapshot), markdown
    ]);
    return { id, created, digest, snapshot, markdown };
  }

  report(id) {
    const row = this.index.db.selectObject('SELECT * FROM study_reports WHERE id = ?', [id]);
    if (!row) throw new WorkspaceError('Версия досье не найдена.', 404);
    if (sha(row.snapshot) !== row.digest) throw new WorkspaceError('Хеш сохранённого снимка не совпадает.', 409);
    return { ...row, snapshot: JSON.parse(row.snapshot) };
  }

  reports() {
    return this.index.db.selectObjects('SELECT id, created, digest FROM study_reports ORDER BY created DESC LIMIT 50');
  }

  archiveSummary() {
    const { db } = this.index;
    const rows = this.index.sources();
    return {
      sources: rows.length, fragments: rows.reduce((total, row) => total + row.pageCount, 0),
      originals: rows.filter(row => row.digest).length,
      queries: db.selectObjects('SELECT searchedAt, query, kind, asOf, hits FROM search_runs ORDER BY id DESC LIMIT 50')
        .map(row => ({ ...row, count: JSON.parse(row.hits).length })),
      reports: this.reports(),
      jobs: this.intakeList(), actions: this.study.actions({ limit: 50 }),
      lineage: this.study.lineage(),
      previews: db.selectObjects('SELECT * FROM port_previews ORDER BY created DESC LIMIT 20').map(row =>
        ({ id: row.id, created: row.created, port: row.port, ...JSON.parse(row.payload) }))

    };
  }

  recordPreview(result) {
    this.index.write('INSERT OR IGNORE INTO port_previews VALUES (?, ?, ?, ?)', [
      result.requestId, stamp(), result.port, JSON.stringify(result)
    ]);
    return result;
  }

  verify() {
    const { db } = this.index;
    const problems = [];
    if (db.selectValue('PRAGMA quick_check') !== 'ok') problems.push('SQLite сообщил об ошибке целостности.');
    if (db.selectObjects('PRAGMA foreign_key_check').length) problems.push('Есть ссылки на отсутствующие записи.');
    const stale = db.selectValue(`
      SELECT count(*) FROM pages p JOIN sources s ON s.id = p.sourceId
      LEFT JOIN search_index f ON f.rowid = p.id WHERE f.rowid IS NULL OR f.title <> s.title OR f.text <> p.text
    `);
    if (stale || db.selectValue('SELECT count(*) FROM search_index') !== db.selectValue('SELECT count(*) FROM pages')) {
      problems.push('Поисковый индекс расходится с таблицей фрагментов.');
    }
    const ids = db.selectObjects('SELECT digest FROM sources WHERE digest IS NOT NULL UNION SELECT id AS digest FROM intake');
    const originalIds = new Set(ids.map(row => row.digest));
    for (const digest of originalIds) {
      try { this.original(digest); } catch { problems.push('Оригинал отсутствует или повреждён · ' + digest); }
    }
    const orphaned = readdirSync(this.blobs).filter(name => digestPattern.test(name) && !originalIds.has(name)).length;
    const snapshots = db.selectObjects('SELECT id, digest, snapshot FROM study_reports');
    for (const row of snapshots) {
      if (sha(row.snapshot) !== row.digest) problems.push('Снимок досье не прошёл проверку · ' + row.id);
    }
    const runs = db.selectObjects('SELECT id FROM lab_runs');
    for (const { id } of runs) {
      try { this.lab.store.read(id); } catch { problems.push('Повреждён запуск · ' + id); }
    }
    for (const row of db.selectObjects('SELECT id,content,digest FROM discovery_items')) {
      if (sha(row.content) !== row.digest) problems.push('Повреждён кандидат · ' + row.id);
    }
    for (const row of db.selectObjects('SELECT requestId,response,digest FROM port_batches')) {
      if (sha(row.response) !== row.digest) problems.push('Повреждён ответ адаптера · ' + row.requestId);
    }
    return {
      researchRuns: runs.length,
      ok: !problems.length, checkedAt: stamp(), sources: db.selectValue('SELECT count(*) FROM sources'),
      originals: ids.length, snapshots: snapshots.length, orphaned, problems
    };
  }

  close() {
    this.index.close();
  }
}

function reportMarkdown({ study, asOf, manifest, claims, runs, reviews, discovery }, created, digest) {
  const inline = value => String(value ?? '').replace(/[\\`*_{}\[\]<>#!|]/g, '\\$&');
  const line = value => inline(value).replace(/[\r\n]+/g, ' ');
  const quote = value => String(value ?? '').split('\n').map(part => '> ' + inline(part)).join('\n');
  const lines = [
    '# ' + line(study.title), line(study.question), line(study.scope),
    'Выпуск ' + created + ' · Срез ' + (asOf || 'на момент выпуска'),
    'SHA-256 снимка · `' + digest + '`',
    '## Как проверяли', ...study.protocol.map(step => '- ' + line(step)),
    '## Утверждения и основания'
  ];
  for (const claim of claims) {
    lines.push('### ' + line(claim.statement), '**' + verdicts[claim.verdict] + '** · редакция ' + claim.revision,
      quote(claim.reasoning));
    for (const ref of claim.evidence) {
      lines.push('- **' + stances[ref.stance] + '** · ' + line(ref.title) + ' · ' + line(ref.label) +
        ' · версия ' + ref.version + ' · группа ' + line(ref.independenceGroup),
        quote(ref.note), quote(ref.text),
        ref.url ? 'Источник · ' + line(ref.url) : '');
    }
  }
  if (reviews.length) lines.push('## Принятые проверки лаборатории');
  for (const review of reviews) {
    lines.push('### ' + line(review.plan.title), 'Запуск ' + line(review.runId) + ' · SHA-256 `' + review.signature + '`',
      'Альтернатива · ' + line(review.plan.alternative), 'Следующая проверка · ' + line(review.result.next),
      ...review.result.concerns.map(item => '- ' + line(item)),
      ...review.searches.map(search => '- Поиск «' + line(search.query) + '» · ' + search.hits.length + ' фрагм.'));
  }
  if (discovery.length) lines.push('## Поиск новых публикаций', ...discovery.map(event =>
    '- ' + line(event.route) + ' · ' + line(event.query) + ' · ' + line(event.occurredAt) +
    (event.error ? ' · ' + line(event.error) : ' · просмотрено ' + event.screened + ' · новых ' + event.added)));
  lines.push('## Ограничения', ...study.limitations.map(item => '- ' + line(item)),
    '## Снимок корпуса', ...manifest.map(item => '- ' + line(item.id) + ' · версия ' +
      item.version + ' · SHA-256 текста `' + item.projectionSha256 + '`' +
      (item.artifactSha256 ? ' · SHA-256 оригинала `' + item.artifactSha256 + '`' : '')),
    '## Журнал поиска', ...runs.map(run => '- ' + line(run.searchedAt) + ' · ' + line(run.query) +
      ' · ' + run.hits.length + ' фрагментов' + (run.asOf ? ' · срез ' + run.asOf : '')));
  return lines.filter(Boolean).join('\n\n') + '\n';
}
