import { randomUUID } from 'node:crypto';
import { day, now, text, WorkspaceError } from '../scripts/workspace-primitives.mjs';
import { branches, hash } from './protocol.mjs';
import { candidate, europePMC, queryFor } from './discovery.mjs';

export const monitorTables = ['watch_queries','discovery_log','discovery_items','port_batches'];
const schema = `
  CREATE TABLE IF NOT EXISTS watch_queries(
    id TEXT PRIMARY KEY, route TEXT NOT NULL, query TEXT NOT NULL, intervalMin INTEGER NOT NULL,
    nextAt INTEGER NOT NULL, enabled INTEGER NOT NULL, rerun INTEGER NOT NULL, cursor TEXT NOT NULL,
    UNIQUE (route,query)
  );
  CREATE TABLE IF NOT EXISTS discovery_log(
    id TEXT PRIMARY KEY, occurredAt TEXT NOT NULL, route TEXT NOT NULL, query TEXT NOT NULL,
    total INTEGER NOT NULL, screened INTEGER NOT NULL, added INTEGER NOT NULL, duplicates INTEGER NOT NULL,
    error TEXT, hits TEXT NOT NULL, runId TEXT REFERENCES lab_runs(id)
  );
  CREATE TABLE IF NOT EXISTS discovery_items(
    id TEXT PRIMARY KEY, itemKey TEXT NOT NULL, discoveryId TEXT NOT NULL REFERENCES discovery_log(id),
    content TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, reason TEXT,
    sourceId TEXT REFERENCES sources(id), UNIQUE (itemKey,digest)
  );
`;

function changedClaims(workspace, ids) {
  const versions = workspace.study.lineage().sources.filter(row => ids.has(row.sourceId)).flatMap(row => row.lineageRoots);
  return branches(workspace).filter(branch =>
    branch.refs.some(ref => ref.roots.some(root => versions.includes(root))) ||
    branch.plan.queries.some(query => workspace.index.search({ query, limit: 500 }).some(hit => ids.has(hit.id)))
  ).map(row => row.id);
}

export class Monitor {
  #running = false;
  constructor(workspace, { clock = Date.now, lookup = europePMC } = {}) {
    this.workspace = workspace;
    this.clock = clock;
    this.lookup = lookup;
    this.index = workspace.index;
    this.db = this.index.db;
    this.db.exec(schema);
  }

  summary() {
    return {
      watches: this.db.selectObjects('SELECT * FROM watch_queries ORDER BY rowid DESC').map(({cursor, ...rest}) => rest),
      events: this.db.selectObjects('SELECT * FROM discovery_log ORDER BY rowid DESC LIMIT 50')
        .map(row => ({ ...row, hits: JSON.parse(row.hits) })),
      items: this.db.selectObjects("SELECT * FROM discovery_items ORDER BY (state='pending') DESC, rowid DESC LIMIT 150")
        .map(row => ({ ...row, content: JSON.parse(row.content) }))
    };
  }

  changes(after = '0') {
    if (!/^(0|[1-9][0-9]*)$/.test(after) || !Number.isSafeInteger(Number(after))) {
      throw new WorkspaceError('Некорректная позиция очереди.');
    }
    const rows = this.db.selectObjects(`SELECT i.rowid AS position,i.id,i.itemKey,i.digest,i.state,i.content,
      d.route,d.occurredAt FROM discovery_items i JOIN discovery_log d ON d.id=i.discoveryId
      WHERE i.rowid>? ORDER BY i.rowid LIMIT 51`, [Number(after)]);
    const items = rows.slice(0, 50).map(({ content, ...row }) => {
      const item = JSON.parse(content);
      if (hash(item) !== row.digest) throw new WorkspaceError('Содержимое кандидата изменено.', 409);
      return { ...row, title: item.title, url: item.url, provider: item.provider, warning: item.warning };
    });
    return { items, cursor: items.length ? String(items.at(-1).position) : after, hasMore: rows.length > 50 };
  }

  subscribe({ route, query, intervalMin, rerun, consent }) {
    query = queryFor(route, query);
    if (![15,60,360,1440].includes(intervalMin) || (route !== 'archive' && consent !== true)) {
      throw new WorkspaceError('Укажите период и подтвердите отправку запроса каталогу.');
    }
    const id = randomUUID();
    this.index.write(`INSERT INTO watch_queries VALUES(?,?,?,?,?,1,?,'[]')
      ON CONFLICT(route,query) DO UPDATE SET intervalMin=excluded.intervalMin,enabled=1,nextAt=excluded.nextAt,rerun=excluded.rerun`,
    [id, route, query, intervalMin, this.clock(), Number(route === 'archive' && rerun === true)]);
    return this.summary();
  }

  pause(id) {
    this.index.write('UPDATE watch_queries SET enabled=0 WHERE id=?', [id]);
    return this.summary();
  }

  async tick() {
    if (this.#running) return;
    this.#running = true;
    try {
      const job = this.db.transaction(() => {
        const job = this.db.selectObject('SELECT * FROM watch_queries WHERE enabled=1 AND nextAt<=? ORDER BY nextAt LIMIT 1', [this.clock()]);
        if (job) this.index.write('UPDATE watch_queries SET nextAt=? WHERE id=?', [this.clock() + job.intervalMin * 60000, job.id]);
        return job;
      });
      if (job) await this.search(job, job);
    } finally { this.#running = false; }
  }

  log(route, query, { total = 0, hits = [], added = 0, duplicates = 0, error = null, runId = null }) {
    const id = randomUUID();
    this.index.write('INSERT INTO discovery_log VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      [id, now(), route, query, total, hits.length, added, duplicates, error, JSON.stringify(hits), runId]);
    return id;
  }

  async search(input, job = null) {
    const { route } = input;
    const query = route === 'feed' ? text(input.query, 256, 'имя ленты') : queryFor(route, input.query);
    if (!job && !['archive','feed'].includes(route) && input.consent !== true) {
      throw new WorkspaceError('Подтвердите отправку запроса в Europe PMC.');
    }
    try {
      if (route === 'archive') {
        const matches = this.index.search({ query, limit: 500 });
        const hits = matches.map(({ id, page, label, title }) => ({ id, page, label, title }));
        const previous = new Set(JSON.parse(job?.cursor ?? '[]'));
        const ids = new Set(hits.filter(hit => !previous.has(hit.id)).map(hit => hit.id));
        const affected = ids.size && job?.rerun ? changedClaims(this.workspace, ids) : [];
        const runId = affected.length ? this.workspace.lab.prepare({ ids: affected.slice(0, 24) }, 'monitor') : null;
        this.db.transaction(() => {
          if (job) this.index.write('UPDATE watch_queries SET cursor=? WHERE id=?',
            [JSON.stringify([...new Set(hits.map(hit => hit.id))]), job.id]);
          this.log(route, query, { hits, total: hits.length, added: ids.size, runId });
        });
        if (runId) await this.workspace.lab.execute(runId);
      } else {
        let data;
        if (route === 'feed') {
          if (!Array.isArray(input.items) || !input.items.length || input.items.length > 100) throw new WorkspaceError('Нужно от 1 до 100 записей.');
          data = { total: input.items.length, items: input.items.map(item => candidate(item, 'RSS / Atom')).filter(Boolean) };
        } else data = await this.lookup(route, query);
        this.db.transaction(() => this.ingest(route, query, data));
      }
    } catch (error) {
      this.log(route, query, { error: error.message.slice(0, 300) });
      throw error;
    }
    return this.summary();
  }

  ingest(route, query, { items, total }) {
    const batch = new Set();
    const records = [];
    const hits = [];
    for (const item of items) {
      const digest = hash(item);
      const known = this.db.selectObject('SELECT * FROM discovery_items WHERE itemKey=? ORDER BY rowid DESC LIMIT 1', [item.key]);
      const inLibrary = this.db.selectValue('SELECT sourceId FROM study_bibliography WHERE doi=?', [item.doi]);
      const duplicate = batch.has(item.key) || this.db.selectValue('SELECT id FROM discovery_items WHERE itemKey=? AND digest=?', [item.key,digest])
        || (!known && inLibrary && !item.warning);
      hits.push({ key: item.key, title: item.title, duplicate: Boolean(duplicate) });
      if (duplicate) continue;
      batch.add(item.key);
      records.push({ item, digest, predecessor: known?.sourceId || inLibrary || null });
    }
    const discoveryId = this.log(route, query, { total, hits, added: records.length, duplicates: items.length - records.length });
    for (const { item, digest, predecessor } of records) {
      this.index.write(`INSERT INTO discovery_items VALUES(?,?,?,?,?,'pending',NULL,?)`,
        [randomUUID(), item.key, discoveryId, JSON.stringify(item), digest, predecessor]);
    }
    return { added:records.length, discoveryId };
  }

  screen(id, { decision, reason }) {
    const note = text(reason, 1200, 'причина отбора');
    if (!['included','excluded'].includes(decision) || !note) throw new WorkspaceError('Запишите причину решения.');
    this.db.transaction(() => {
      const record = this.db.selectObject("SELECT * FROM discovery_items WHERE id=? AND state='pending'", [id]);
      if (!record) throw new WorkspaceError('Материал уже рассмотрен или не найден.', 409);
      const item = JSON.parse(record.content);
      if (hash(item) !== record.digest) throw new WorkspaceError('Содержимое кандидата изменено.');
      let sourceId = null;
      if (decision === 'included') {
        const previous = this.db.selectObject(`SELECT s.id,s.version FROM sources s LEFT JOIN study_bibliography b ON b.sourceId=s.id
          WHERE b.doi=? OR s.id=? OR s.id IN (SELECT sourceId FROM discovery_items WHERE itemKey=? AND state='included')
          ORDER BY s.version DESC LIMIT 1`, [item.doi, record.sourceId, item.key]);
        sourceId = 'discovery-' + id;
        this.index.insertSource({ id: sourceId, title: item.title, publisher: item.publisher, kind: 'Библиографическая запись',
          url: item.url, previousId: previous?.id, version: (previous?.version ?? 0) + 1,
          published: item.published ? item.published + '-01-01' : '', publicationPrecision: 'year', received: day(),
          coverage: 'Метаданные из ' + item.provider + '. Полный текст не проверен.', filename: sourceId + '.txt',
          pages: [{ label: 'Карточка каталога', method: 'metadata', text: [item.title,item.summary,...item.corrections].filter(Boolean).join('\n') }] });
        if (item.doi) this.workspace.study.writeBibliography(sourceId, { doi: item.doi, actor: item.provider });
      }
      this.index.write('UPDATE discovery_items SET state=?,reason=?,sourceId=? WHERE id=?', [decision, note, sourceId, id]);
      this.workspace.study.logAction({ kind: decision === 'included' ? 'selected' : 'excluded',
        sourceId, note: item.title + ' · ' + note });
    });
    return this.summary();
  }
}
