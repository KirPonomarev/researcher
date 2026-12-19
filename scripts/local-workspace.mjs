import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ResearchIndex } from '../src/engine.js';
import { StudyIndex, stances, verdicts } from '../src/study.js';

const today = () => new Date().toISOString().slice(0, 10);
const stamp = () => new Date().toISOString();
const sha = value => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
export class WorkspaceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max) throw new WorkspaceError('Проверьте поле «' + label + '».');
  return value.trim();
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function blankOrDate(asOf) {
  if (asOf && !validDate(asOf)) throw new WorkspaceError('Укажите дату в формате ГГГГ-ММ-ДД.');
  return asOf ?? '';
}

function database(file) {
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
`;

function putOriginal(directory, digest, bytes) {
  const target = join(directory, digest);
  if (!existsSync(target)) {
    try {
      writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  if (sha(readFileSync(target)) !== digest) throw new Error('Контрольная сумма оригинала не совпадает с архивом.');
}

export class LocalWorkspace {
  constructor({ directory, corpus, artifacts }) {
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
    const initialize = !db.selectValue("SELECT name FROM sqlite_schema WHERE name = 'sources'");
    this.index = new ResearchIndex(null, this.corpus, { db, initialize });
    this.study = new StudyIndex(this.index, this.corpus.study, this.corpus.claims);
    db.exec(operationsSchema);
  }

  bundle(asOf = '') {
    return {
      ...this.corpus,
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

  startIntake(input) {
    const filename = basename(text(input.filename, 260, 'имя файла'));
    const extension = filename.split('.').pop().toLowerCase();
    if (!filename.includes('.') || !['pdf', 'txt', 'md'].includes(extension)) {
      throw new WorkspaceError('Поддерживается импорт PDF, TXT и Markdown.');
    }
    if (!validDate(input.published)) throw new WorkspaceError('Проверьте дату публикации.');
    if (typeof input.original !== 'string' || input.original.length > 14_000_000) {
      throw new WorkspaceError('Файл превышает лимит 10 МБ.');
    }
    const bytes = Buffer.from(input.original, 'base64');
    if (!bytes.length || bytes.length > 10 * 1024 * 1024 || bytes.toString('base64') !== input.original) {
      throw new WorkspaceError('Оригинал пуст или не прошёл проверку формата.');
    }
    const digest = sha(bytes);
    const duplicate = this.index.findDuplicate(digest);
    if (duplicate) return { duplicate };
    const previous = input.previousId && this.index.source(text(input.previousId, 100, 'идентификатор версии'));
    if (input.previousId && (!previous?.local || this.index.versions(previous.id)[0].id !== previous.id)) {
      throw new WorkspaceError('Для обновления выберите последнюю пользовательскую версию.');
    }
    const source = {
      id: 'local-' + digest, title: text(input.title, 160, 'название') || filename.slice(0, 160),
      publisher: text(input.publisher, 120, 'издатель') || 'Локальный источник',
      kind: previous?.kind ?? 'Файл пользователя', published: input.published, received: today(),
      filename, digest, version: (previous?.version ?? 0) + 1, previousId: previous?.id,
      coverage: 'Текст извлечён из локально переданного оригинала. Содержание требует проверки.',
      local: true
    };
    putOriginal(this.blobs, digest, bytes);
    const now = stamp();
    this.index.write("INSERT OR IGNORE INTO intake VALUES (?, ?, 'pending', ?, ?, NULL)", [
      digest, JSON.stringify(source), now, now
    ]);
    return this.intake(digest);
  }

  intake(id) {
    if (!digestPattern.test(id)) throw new WorkspaceError('Импорт не найден.', 404);
    const row = this.index.db.selectObject('SELECT * FROM intake WHERE id = ?', [id]);
    if (!row) throw new WorkspaceError('Импорт не найден.', 404);
    return {
      ...row, source: JSON.parse(row.source),
      pages: this.index.db.selectObjects('SELECT page, label, text, method FROM intake_pages WHERE intakeId = ? ORDER BY page', [id])
    };
  }

  intakeList() {
    return this.index.db.selectObjects(`
      SELECT i.id, i.state, i.source, i.updated, i.error, count(p.page) AS pageCount
      FROM intake i LEFT JOIN intake_pages p ON i.id = p.intakeId GROUP BY i.id ORDER BY i.updated DESC LIMIT 50
    `).map(row => ({ ...row, source: JSON.parse(row.source) }));
  }

  checkpoint(id, page, value) {
    const job = this.intake(id);
    if (job.state === 'indexed') return { indexed: true };
    if (!Number.isSafeInteger(page) || page < 1 || page > 600 || page > job.pages.length + 1) {
      throw new WorkspaceError('Нарушена последовательность страниц.');
    }
    const label = text(value.label, 150, 'локатор');
    const body = text(value.text, 750_000, 'текст страницы');
    const method = value.method === 'ocr' ? 'ocr' : null;
    const previous = job.pages.find(item => item.page === page);
    if (previous && (previous.text !== body || previous.label !== label || previous.method !== method)) {
      throw new WorkspaceError('Результат страницы уже зафиксирован.', 409);
    }
    this.index.db.transaction(() => {
      this.index.write('INSERT OR IGNORE INTO intake_pages VALUES (?, ?, ?, ?, ?)', [id, page, label, body, method]);
      this.index.write("UPDATE intake SET state = 'pending', updated = ?, error = NULL WHERE id = ?", [stamp(), id]);
    });
    return { page };
  }

  complete(id, expected) {
    const job = this.intake(id);
    if (!Number.isSafeInteger(expected) || expected !== job.pages.length || !job.pages.some(page => page.text)) {
      throw new WorkspaceError('Архив не содержит полного извлечения с непустым текстом.');
    }
    const source = { ...job.source, pages: job.pages };
    this.index.db.transaction(() => {
      if (!this.index.source(source.id)) {
        const parent = source.previousId;
        if (parent && this.index.versions(parent)[0]?.id !== parent) {
          throw new WorkspaceError('У исходной версии уже появился другой преемник.', 409);
        }
        this.index.insertSource(source);
      }
      this.index.write("UPDATE intake SET state = 'indexed', updated = ?, error = NULL WHERE id = ?", [stamp(), id]);
    });
    return { source };
  }

  fail(id, error) {
    this.intake(id);
    this.index.write("UPDATE intake SET state = 'failed', updated = ?, error = ? WHERE id = ? AND state <> 'indexed'", [
      stamp(), text(error, 600, 'ошибка'), id
    ]);
  }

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
      evidence: input.evidence.map(ref => ({
        sourceId: text(ref.sourceId, 100, 'источник'), page: Number(ref.page), stance: ref.stance,
        note: text(ref.note ?? '', 1200, 'заметка'),
        independenceGroup: text(ref.independenceGroup, 100, 'группа источника')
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
        independenceGroup: ref.independenceGroup
      }))
    }));
    if (!claims.length) throw new WorkspaceError('На выбранную дату ещё нет редакций.');
    const manifest = this.index.sources({ asOf: date }).map(row => {
      const source = this.index.source(row.id);
      return {
        id: source.id, version: source.version, artifactSha256: source.digest,
        projectionSha256: sha(JSON.stringify(source.pages)), url: source.url
      };
    });
    const runs = this.index.db.selectObjects('SELECT * FROM search_runs ORDER BY id').filter(run =>
      !date || run.searchedAt.slice(0, 10) <= date
    ).map(run => ({ ...run, hits: JSON.parse(run.hits) }));
    const snapshot = { study, asOf: date || null, manifest, claims, runs };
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
      jobs: this.intakeList()
    };
  }

  close() {
    this.index.close();
  }
}

function reportMarkdown({ study, asOf, manifest, claims, runs }, created, digest) {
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
  lines.push('## Ограничения', ...study.limitations.map(item => '- ' + line(item)),
    '## Снимок корпуса', ...manifest.map(item => '- ' + line(item.id) + ' · версия ' +
      item.version + ' · SHA-256 текста `' + item.projectionSha256 + '`' +
      (item.artifactSha256 ? ' · SHA-256 оригинала `' + item.artifactSha256 + '`' : '')),
    '## Журнал поиска', ...runs.map(run => '- ' + line(run.searchedAt) + ' · ' + line(run.query) +
      ' · ' + run.hits.length + ' фрагментов' + (run.asOf ? ' · срез ' + run.asOf : '')));
  return lines.filter(Boolean).join('\n\n') + '\n';
}
