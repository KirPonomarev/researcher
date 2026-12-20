const schema = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE sources (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, publisher TEXT NOT NULL,
    published TEXT NOT NULL, received TEXT NOT NULL, version INTEGER NOT NULL,
    previousId TEXT REFERENCES sources(id) DEFERRABLE INITIALLY DEFERRED,
    filename TEXT NOT NULL, digest TEXT UNIQUE, local INTEGER NOT NULL DEFAULT 0,
    url TEXT, coverage TEXT, artifact TEXT, publicationPrecision TEXT
  );
  CREATE TABLE pages (
    id INTEGER PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES sources(id),
    page INTEGER NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL,
    method TEXT NOT NULL, artifactPage INTEGER, url TEXT, UNIQUE (sourceId, page)
  );
  CREATE VIRTUAL TABLE search_index USING fts5(title, text, tokenize='unicode61');
  CREATE TABLE entities (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, description TEXT NOT NULL
  );
  CREATE TABLE relations (
    id TEXT PRIMARY KEY, origin TEXT NOT NULL REFERENCES entities(id),
    target TEXT NOT NULL REFERENCES entities(id), type TEXT NOT NULL, date TEXT NOT NULL,
    sourceId TEXT NOT NULL, page INTEGER NOT NULL,
    FOREIGN KEY(sourceId, page) REFERENCES pages(sourceId, page)
  );
  CREATE TABLE events (
    id TEXT PRIMARY KEY, date TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('confirmed','reported','disputed')),
    topic TEXT, datePrecision TEXT
  );
  CREATE TABLE evidence (
    eventId TEXT NOT NULL REFERENCES events(id), sourceId TEXT NOT NULL, page INTEGER NOT NULL,
    note TEXT NOT NULL, FOREIGN KEY(sourceId, page) REFERENCES pages(sourceId, page)
  );
`;

function searchExpression(input) {
  const parts = input.slice(0, 256).match(/"[^"]+"|[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return parts.slice(0, 16).map(part => {
    const words = part.match(/[\p{L}\p{M}\p{N}]+/gu);
    if (!words) return '';
    const phrase = '"' + words.join(' ') + '"';
    return part.startsWith('"') ? phrase : phrase + '*';
  }).filter(Boolean).join(' AND ');
}

export class ResearchIndex {
  constructor(sqlite, corpus, { db, initialize = true } = {}) {
    this.db = db ?? new sqlite.oo1.DB();
    this.case = corpus.case;
    if (!initialize) return;
    this.db.exec(schema);
    this.db.transaction(() => {
      for (const source of corpus.sources) this.insertSource(source);
      for (const entity of corpus.entities) {
        this.write('INSERT INTO entities VALUES (?, ?, ?, ?)', [
          entity.id, entity.name, entity.type, entity.description
        ]);
      }
      for (const edge of corpus.relations) {
        this.write('INSERT INTO relations VALUES (?, ?, ?, ?, ?, ?, ?)', [
          edge.id, edge.from, edge.to, edge.type, edge.date, edge.sourceId, edge.page
        ]);
      }
      for (const event of corpus.events) {
        this.write('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)', [
          event.id, event.date, event.title, event.description, event.status, event.topic ?? null, event.datePrecision ?? null
        ]);
        if (!event.evidence.length) throw new Error('Для события требуется источник.');
        for (const ref of event.evidence) {
          this.write('INSERT INTO evidence VALUES (?, ?, ?, ?)', [
            event.id, ref.sourceId, ref.page, ref.note ?? ''
          ]);
        }
      }
    });
  }

  write(sql, bind) {
    this.db.exec({ sql, bind });
  }

  insertSource(source) {
    this.write('INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      source.id, source.title, source.kind, source.publisher, source.published, source.received,
      source.version, source.previousId ?? null, source.filename, source.digest ?? null, Number(Boolean(source.local)),
      source.url ?? null, source.coverage ?? null, source.artifact ?? null, source.publicationPrecision ?? null
    ]);
    source.pages.forEach((page, i) => {
      this.write('INSERT INTO pages(sourceId, page, label, text, method, artifactPage, url) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        source.id, i + 1, page.label, page.text, page.method ?? 'text', page.artifactPage ?? null, page.url ?? null
      ]);
      this.write('INSERT INTO search_index(rowid, title, text) VALUES (last_insert_rowid(), ?, ?)', [
        source.title, page.text
      ]);
    });
  }

  addSource(source) {
    const match = this.findDuplicate(source.digest);
    if (match) return { duplicate: match };
    this.db.transaction(() => this.insertSource(source));
    return { source };
  }

  findDuplicate(digest) {
    return digest && this.db.selectObject('SELECT id, title FROM sources WHERE digest = ?', [digest]);
  }

  search({ query = '', kind = '', asOf = '', limit = 80 } = {}) {
    const match = searchExpression(query);
    if (!match) return [];
    return this.db.selectObjects(`
      SELECT s.*, p.page, p.label, p.method, snippet(search_index, -1, char(1), char(2), ' … ', 30) AS snippet,
        bm25(search_index, 2.0, 1.0) AS score
      FROM search_index JOIN pages p ON p.id = search_index.rowid JOIN sources s ON s.id = p.sourceId
      WHERE search_index MATCH ? AND (? = '' OR s.kind = ?) AND (? = '' OR s.received <= ?)
      ORDER BY score, s.published DESC, s.id, p.page LIMIT ?
    `, [match, kind, kind, asOf, asOf, limit]);
  }

  sources({ asOf = '', kind = '' } = {}) {
    return this.db.selectObjects(`
      SELECT s.*, count(p.id) AS pageCount FROM sources s JOIN pages p ON s.id = p.sourceId
      WHERE (? = '' OR s.kind = ?) AND (? = '' OR s.received <= ?)
      GROUP BY s.id ORDER BY s.published DESC, s.title, s.version DESC
    `, [kind, kind, asOf, asOf]);
  }

  source(id) {
    const row = this.db.selectObject('SELECT * FROM sources WHERE id = ?', [id]);
    if (!row) return null;
    return {
      ...row,
      pages: this.db.selectObjects('SELECT page, label, text, method, artifactPage, url FROM pages WHERE sourceId = ? ORDER BY page', [id])
    };
  }

  versions(id) {
    return this.db.selectObjects(`
      WITH RECURSIVE ancestors(id, previousId) AS (
        SELECT id, previousId FROM sources WHERE id = ?
        UNION ALL SELECT s.id, s.previousId FROM sources s JOIN ancestors a ON s.id = a.previousId
      ), versions(id) AS (
        SELECT id FROM ancestors WHERE previousId IS NULL
        UNION ALL SELECT s.id FROM sources s JOIN versions v ON s.previousId = v.id
      )
      SELECT s.id, s.version, s.received, s.title FROM versions v JOIN sources s ON s.id = v.id
      ORDER BY version DESC, received DESC
    `, [id]);
  }

  entities() {
    return this.db.selectObjects('SELECT * FROM entities ORDER BY name');
  }

  relations(asOf = '') {
    return this.db.selectObjects(`
      SELECT r.id, r.origin AS "from", r.target AS "to", r.type, r.date, r.sourceId, r.page,
        a.name AS fromName, b.name AS toName
      FROM relations r JOIN entities a ON a.id = r.origin JOIN entities b ON b.id = r.target
      JOIN sources s ON s.id = r.sourceId
      WHERE ? = '' OR (r.date <= ? AND s.received <= ?)
      ORDER BY r.date DESC, r.id
    `, [asOf, asOf, asOf]);
  }

  events(asOf = '') {
    const events = this.db.selectObjects(`
      SELECT * FROM events WHERE ? = '' OR date <= ? ORDER BY date, id
    `, [asOf, asOf]);
    return events.map(event => ({
      ...event,
      evidence: this.db.selectObjects(`
        SELECT e.sourceId, e.page, e.note, s.title, s.version, s.received, p.label
        FROM evidence e JOIN sources s ON s.id = e.sourceId
        JOIN pages p ON p.sourceId = e.sourceId AND p.page = e.page
        WHERE e.eventId = ? AND (? = '' OR s.received <= ?) ORDER BY s.received, e.sourceId
      `, [event.id, asOf, asOf])
    })).filter(event => event.evidence.length);
  }

  citation(id, page) {
    const source = this.source(id);
    const excerpt = source?.pages.find(item => item.page === page);
    if (!excerpt) return null;
    const { title, publisher, published, received, version, digest, url, coverage, artifact } = source;
    return { sourceId:id, title, publisher, published, publicationPrecision:source.publicationPrecision,
      received, version, digest, coverage, artifact, ...excerpt, url:excerpt.url ?? url };
  }

  close() {
    this.db.close();
  }
}
