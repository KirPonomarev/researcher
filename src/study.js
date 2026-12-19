import { buildLineage, sourceRelations } from './lineage.js';

export { independenceLabels, sourceRelations } from './lineage.js';

const schema = `
  CREATE TABLE IF NOT EXISTS claims (
    id TEXT PRIMARY KEY, statement TEXT NOT NULL, question TEXT NOT NULL, category TEXT NOT NULL, horizon TEXT
  );
  CREATE TABLE IF NOT EXISTS claim_revisions (
    claimId TEXT NOT NULL REFERENCES claims(id), revision INTEGER NOT NULL, revisionDate TEXT NOT NULL,
    verdict TEXT NOT NULL, reasoning TEXT NOT NULL, actor TEXT, PRIMARY KEY (claimId, revision)
  );
  CREATE TABLE IF NOT EXISTS claim_evidence (
    claimId TEXT NOT NULL, revision INTEGER NOT NULL, sourceId TEXT NOT NULL, page INTEGER NOT NULL,
    stance TEXT NOT NULL, note TEXT NOT NULL, independenceGroup TEXT NOT NULL,
    lineageGroup TEXT, lineageStatus TEXT, lineageRoots TEXT,
    PRIMARY KEY (claimId, revision, sourceId, page),
    FOREIGN KEY (claimId, revision) REFERENCES claim_revisions(claimId, revision),
    FOREIGN KEY (sourceId, page) REFERENCES pages(sourceId, page)
  );
  CREATE TABLE IF NOT EXISTS study_bibliography (
    sourceId TEXT PRIMARY KEY REFERENCES sources(id), doi TEXT, datasetKey TEXT,
    actor TEXT NOT NULL, recordedAt TEXT NOT NULL, doiAt TEXT, datasetAt TEXT
  );
  CREATE TABLE IF NOT EXISTS study_source_links (
    sourceId TEXT NOT NULL REFERENCES sources(id), targetId TEXT NOT NULL REFERENCES sources(id),
    relation TEXT NOT NULL CHECK (relation IN ('cites','corrects','derived-from','same-dataset')),
    note TEXT NOT NULL, actor TEXT NOT NULL, recordedAt TEXT NOT NULL,
    PRIMARY KEY (sourceId, targetId, relation), CHECK (sourceId <> targetId)
  );
  CREATE TABLE IF NOT EXISTS study_actions (
    id TEXT PRIMARY KEY, occurredAt TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN (
      'question','selected','excluded','observation','coverage',
      'claim-created','reviewed','linked','cataloged','searched','published'
    )),
    actor TEXT NOT NULL, note TEXT NOT NULL,
    sourceId TEXT REFERENCES sources(id), page INTEGER, claimId TEXT REFERENCES claims(id),
    FOREIGN KEY (sourceId, page) REFERENCES pages(sourceId, page),
    CHECK (page IS NULL OR sourceId IS NOT NULL)
  );
`;

export const verdicts = {
  supported: 'Подтверждается в пределах данных',
  limited: 'Есть ограниченные основания',
  unproven: 'Пока не подтверждено',
  refuted: 'Опровергнуто в проверенных пределах',
  undefined: 'Недостаточно определения'
};
export const stances = {
  supports: 'В пользу утверждения', limits: 'Ограничивает вывод',
  context: 'Контекст', refutes: 'Против утверждения'
};
export const researchActions = {
  question: 'Открытый вопрос', selected: 'Отбор источника', excluded: 'Исключение источника',
  observation: 'Наблюдение', coverage: 'Охват проверки', 'claim-created': 'Создано утверждение',
  reviewed: 'Редакция утверждения', linked: 'Связь источников', cataloged: 'Библиографическая запись',
  searched: 'Поиск', published: 'Выпуск досье'
};

function now() {
  return new Date().toISOString();
}

function stampDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Дата должна быть указана в формате ГГГГ-ММ-ДД.');
  }
  const timestamp = date + 'T00:00:00.000Z';
  const parsed = new Date(timestamp);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== timestamp) {
    throw new Error('Укажите действительную дату.');
  }
  return timestamp;
}

function readText(value, label, limit, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    throw new Error('Проверьте поле «' + label + '».');
  }
  return value.trim();
}

function reviewer(value) {
  return readText(value, 'Автор', 160) || 'Локальный исследователь';
}

function normalizeDoi(value) {
  const doi = readText(value, 'DOI', 320)
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '').toLowerCase();
  if (doi && !/^10\.\d{4,9}\/\S+$/.test(doi)) throw new Error('Укажите корректный DOI.');
  return doi || null;
}

function addColumns(db) {
  const additions = {
    claim_revisions: ['actor'],
    claim_evidence: ['lineageGroup', 'lineageStatus', 'lineageRoots'],
    study_bibliography: ['doiAt', 'datasetAt']
  };
  for (const [table, columns] of Object.entries(additions)) {
    const existing = new Set(db.selectObjects('PRAGMA table_info(' + table + ')').map(column => column.name));
    for (const name of columns) {
      if (!existing.has(name)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' TEXT');
    }
  }
  db.exec("UPDATE study_bibliography SET doiAt = recordedAt WHERE doi IS NOT NULL AND doiAt IS NULL");
  db.exec("UPDATE study_bibliography SET datasetAt = recordedAt WHERE datasetKey IS NOT NULL AND datasetAt IS NULL");
}

function refKey(ref) {
  return ref.sourceId + '/' + ref.page;
}

function evidenceCoverage(evidence) {
  const counts = { supports: 0, limits: 0, context: 0, refutes: 0 };
  const groups = new Set();
  let supportWithUnassessedIndependence = 0;
  for (const ref of evidence) {
    counts[ref.stance]++;
    if (ref.stance !== 'supports') continue;
    for (const root of ref.lineageRoots) groups.add(root);
    if (ref.lineageStatus === 'unassessed') supportWithUnassessedIndependence++;
  }
  return { counts, supportingLineageRoots: [...groups].sort(), supportWithUnassessedIndependence };
}

export class StudyIndex {
  constructor(index, study, claims, { sources = [], links = [] } = {}) {
    this.index = index;
    this.study = study;
    const { db } = index;
    db.transaction(() => {
      db.exec(schema);
      addColumns(db);
      this.seedLineage(sources, links);
      if (db.selectValue('SELECT count(*) FROM claims')) return;
      for (const claim of claims) {
        this.writeClaim(claim);
        claim.revisions.forEach((value, i) => this.insertRevision(claim.id, i + 1, value, { legacy: true }));
      }
    });
  }

  seedLineage(sources, links) {
    const declared = new Set(links.map(link => link.sourceId + '/' + link.targetId));
    for (const source of sources) {
      if (!this.hasSource(source.id)) continue;
      const recordedAt = source.received ? stampDate(source.received) : now();
      if (source.doi || source.datasetKey) {
        this.writeBibliography(source.id, { ...source, actor: 'Реестр корпуса', recordedAt }, { seed: true });
      }
      for (const target of source.references ?? []) {
        const targetId = typeof target === 'string' ? target : target.targetId;
        if (!this.hasSource(targetId) || declared.has(source.id + '/' + targetId)) continue;
        this.writeLink({
          sourceId: source.id, targetId, relation: typeof target === 'string' ? 'cites' : target.relation,
          note: typeof target === 'string' ? 'Библиографическая ссылка из реестра корпуса.' : target.note,
          actor: 'Реестр корпуса', recordedAt
        });
      }
    }
    for (const link of links) {
      const row = sources.find(item => item.id === link.sourceId);
      this.writeLink({
        ...link, actor: link.actor ?? 'Реестр корпуса',
        recordedAt: row?.received ? stampDate(row.received) : now()
      });
    }
  }

  hasSource(id) {
    return Boolean(this.index.db.selectValue('SELECT 1 FROM sources WHERE id = ?', [id ?? '']));
  }

  lineage({ asOf = '' } = {}) {
    if (asOf) stampDate(asOf);
    const upper = asOf ? asOf + 'T23:59:59.999Z' : '';
    const { db } = this.index;
    const sources = db.selectObjects(`
      SELECT s.id AS sourceId, s.title, s.published, s.received, s.version, s.previousId,
        CASE WHEN ? = '' OR b.doiAt <= ? THEN b.doi END AS doi,
        CASE WHEN ? = '' OR b.datasetAt <= ? THEN b.datasetKey END AS datasetKey,
        b.actor, b.recordedAt
      FROM sources s LEFT JOIN study_bibliography b ON b.sourceId = s.id
        AND (? = '' OR b.recordedAt <= ?)
      WHERE ? = '' OR s.received <= ? ORDER BY s.id
    `, [upper, upper, upper, upper, upper, upper, asOf, asOf]);
    const ids = new Set(sources.map(source => source.sourceId));
    const links = db.selectObjects(`
      SELECT * FROM study_source_links WHERE ? = '' OR recordedAt <= ? ORDER BY recordedAt, rowid
    `, [upper, upper]).filter(link => ids.has(link.sourceId) && ids.has(link.targetId));
    return { sources: buildLineage(sources, links), links };
  }

  writeBibliography(sourceId, input, { seed = false } = {}) {
    if (!this.hasSource(sourceId)) throw new Error('Источник отсутствует в архиве.');
    const doi = normalizeDoi(input.doi);
    const datasetKey = readText(input.datasetKey, 'Ключ набора данных', 120).normalize('NFC').toLowerCase() || null;
    const current = this.index.db.selectObject('SELECT * FROM study_bibliography WHERE sourceId = ?', [sourceId]);
    if (current) {
      if ((doi && current.doi && current.doi !== doi) || (datasetKey && current.datasetKey && current.datasetKey !== datasetKey)) {
        if (seed) return { entry: current, changed: false };
        throw new Error('Библиографическая запись уже закреплена. Зафиксируйте исправление через новый источник и явную связь.');
      }
      if ((!doi || current.doi) && (!datasetKey || current.datasetKey)) return { entry: current, changed: false };
    }
    if (!doi && !datasetKey) throw new Error('Укажите DOI или ключ набора данных.');
    const recordedAt = input.recordedAt ?? now();
    this.index.write(`
      INSERT INTO study_bibliography(sourceId, doi, datasetKey, actor, recordedAt, doiAt, datasetAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(sourceId) DO UPDATE SET doi = coalesce(study_bibliography.doi, excluded.doi),
        datasetKey = coalesce(study_bibliography.datasetKey, excluded.datasetKey),
        doiAt = coalesce(study_bibliography.doiAt, excluded.doiAt),
        datasetAt = coalesce(study_bibliography.datasetAt, excluded.datasetAt)
    `, [sourceId, doi, datasetKey, reviewer(input.actor), recordedAt, doi && recordedAt, datasetKey && recordedAt]);
    return {
      entry: this.index.db.selectObject('SELECT * FROM study_bibliography WHERE sourceId = ?', [sourceId]),
      changed: true
    };
  }

  setBibliography(sourceId, input) {
    return this.index.db.transaction(() => {
      const { entry, changed } = this.writeBibliography(sourceId, input);
      if (changed) {
        this.logAction({ kind: 'cataloged', sourceId, actor: input.actor,
          note: [entry.doi && 'DOI ' + entry.doi, entry.datasetKey && 'Набор данных ' + entry.datasetKey].filter(Boolean).join('. ') });
      }
      return entry;
    });
  }

  writeLink(input) {
    let sourceId = readText(input.sourceId, 'Источник', 160, true);
    let targetId = readText(input.targetId, 'Связанный источник', 160, true);
    const { relation } = input;
    if (!Object.hasOwn(sourceRelations, relation) || sourceId === targetId
      || !this.hasSource(sourceId) || !this.hasSource(targetId)) {
      throw new Error('Выберите два разных источника из архива и вид их связи.');
    }
    if (relation === 'same-dataset' && sourceId > targetId) [sourceId, targetId] = [targetId, sourceId];
    const note = readText(input.note, 'Основание связи', 2500, true);
    const existing = this.index.db.selectObject(`
      SELECT * FROM study_source_links WHERE sourceId = ? AND targetId = ? AND relation = ?
    `, [sourceId, targetId, relation]);
    if (existing) return { link: existing, changed: false };
    if (relation !== 'same-dataset') {
      const cycle = this.index.db.selectValue(`
        WITH RECURSIVE ancestry(id) AS (
          SELECT ?
          UNION
          SELECT l.targetId FROM study_source_links l JOIN ancestry a ON l.sourceId = a.id WHERE l.relation <> 'same-dataset'
          UNION
          SELECT s.previousId FROM sources s JOIN ancestry a ON s.id = a.id WHERE s.previousId IS NOT NULL
        )
        SELECT 1 FROM ancestry WHERE id = ?
      `, [targetId, sourceId]);
      if (cycle) throw new Error('Связь создаёт циклическую цепочку происхождения.');
    }
    const link = { sourceId, targetId, relation, note, actor: reviewer(input.actor), recordedAt: input.recordedAt ?? now() };
    this.index.write('INSERT INTO study_source_links VALUES (?, ?, ?, ?, ?, ?)', Object.values(link));
    this.lineage();
    return { link, changed: true };
  }

  linkSource(input) {
    return this.index.db.transaction(() => {
      const { link, changed } = this.writeLink(input);
      if (changed) {
        this.logAction({ kind: 'linked', sourceId: link.sourceId, actor: link.actor,
          note: sourceRelations[link.relation] + ' ' + link.targetId + '. ' + link.note });
      }
      return link;
    });
  }

  logAction(input) {
    const { kind } = input;
    if (!Object.hasOwn(researchActions, kind)) throw new Error('Неизвестный вид исследовательской записи.');
    const sourceId = readText(input.sourceId, 'Источник', 160) || null;
    const claimId = readText(input.claimId, 'Утверждение', 160) || null;
    const page = input.page ?? null;
    if (sourceId && !this.hasSource(sourceId)) throw new Error('Источник отсутствует в архиве.');
    if (page !== null && (!sourceId || !Number.isSafeInteger(page) || page < 1 || !this.index.citation(sourceId, page))) {
      throw new Error('Фрагмент отсутствует в архиве.');
    }
    if (claimId && !this.index.db.selectValue('SELECT 1 FROM claims WHERE id = ?', [claimId])) {
      throw new Error('Утверждение отсутствует в деле.');
    }
    const action = {
      id: crypto.randomUUID(), occurredAt: now(), kind, actor: reviewer(input.actor),
      note: readText(input.note, 'Исследовательская запись', 6000, true), sourceId, page, claimId
    };
    this.index.write('INSERT INTO study_actions VALUES (?, ?, ?, ?, ?, ?, ?, ?)', Object.values(action));
    return action;
  }

  actions({ asOf = '', kind = '', limit = 100 } = {}) {
    if (asOf) stampDate(asOf);
    if (kind && !Object.hasOwn(researchActions, kind)) throw new Error('Неизвестный вид исследовательской записи.');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) throw new Error('Недопустимый размер журнала.');
    return this.index.db.selectObjects(`
      SELECT * FROM study_actions WHERE (? = '' OR occurredAt <= ?) AND (? = '' OR kind = ?)
      ORDER BY occurredAt DESC, rowid DESC LIMIT ?
    `, [asOf, asOf + 'T23:59:59.999Z', kind, kind, limit]).map(row => ({ ...row }));
  }

  writeClaim(claim) {
    this.index.write('INSERT INTO claims VALUES (?, ?, ?, ?, ?)', [
      claim.id, claim.statement, claim.question, claim.category, claim.horizon ?? null
    ]);
  }

  createClaim(input, { onCreate } = {}) {
    const id = input.id ?? crypto.randomUUID();
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,80}$/i.test(id)) {
      throw new Error('Недопустимый идентификатор утверждения.');
    }
    const claim = {
      id, question: readText(input.question, 'Вопрос', 500, true),
      statement: readText(input.statement, 'Проверяемое утверждение', 1600, true),
      category: readText(input.category, 'Категория', 120) || 'Рабочее утверждение',
      horizon: readText(input.horizon, 'Границы применимости', 1600) || null
    };
    const revisionDate = input.revisionDate ?? now().slice(0, 10);
    stampDate(revisionDate);
    const reasoning = readText(input.reasoning, 'Обоснование', 5000) || 'Утверждение зарегистрировано для проверки.';
    this.index.db.transaction(() => {
      if (this.index.db.selectValue('SELECT 1 FROM claims WHERE id = ?', [id])) {
        throw new Error('Утверждение с этим идентификатором уже существует.');
      }
      this.writeClaim(claim);
      this.insertRevision(id, 1, { revisionDate, verdict: 'unproven', reasoning, evidence: [], actor: input.actor });
      this.logAction({ kind: 'claim-created', claimId: id, actor: input.actor, note: claim.question });
      onCreate?.(claim);
    });
    return this.claims().find(item => item.id === id);
  }

  validEvidence(evidence, revisionDate, legacy) {
    if (!Array.isArray(evidence) || evidence.length > 100) throw new Error('Проверьте список свидетельств.');
    const seen = new Set();
    const groups = new Map(this.lineage({ asOf: revisionDate }).sources.map(source => [source.sourceId, source]));
    return evidence.map(ref => {
      if (!ref || typeof ref.sourceId !== 'string' || !Number.isSafeInteger(ref.page) || ref.page < 1) {
        throw new Error('Свидетельство должно ссылаться на конкретный фрагмент источника.');
      }
      const key = refKey(ref);
      const citation = this.index.citation(ref.sourceId, ref.page);
      const lineage = groups.get(ref.sourceId);
      if (!citation || !citation.text.trim() || !lineage || seen.has(key) || !Object.hasOwn(stances, ref.stance)) {
        throw new Error('В редакции указано недоступное, пустое или повторное основание.');
      }
      seen.add(key);
      const { lineageGroup, lineageStatus, lineageRoots } = lineage;
      const independenceGroup = legacy && ref.independenceGroup?.trim()
        ? ref.independenceGroup.trim() : lineageGroup;
      return {
        sourceId: ref.sourceId, page: ref.page, stance: ref.stance,
        note: readText(ref.note, 'Обоснование свидетельства', 3000),
        independenceGroup, lineageGroup, lineageStatus, lineageRoots
      };
    });
  }

  insertRevision(claimId, revision, { revisionDate, verdict, reasoning, evidence, actor }, { legacy = false } = {}) {
    stampDate(revisionDate);
    if (!Object.hasOwn(verdicts, verdict)) throw new Error('Укажите статус утверждения.');
    const reason = readText(reasoning, 'Обоснование', 6000, true);
    const refs = this.validEvidence(evidence, revisionDate, legacy);
    const requestedStance = verdict === 'supported' ? 'supports' : verdict === 'refuted' ? 'refutes' : null;
    if (requestedStance && !refs.some(ref => ref.stance === requestedStance && (legacy || ref.note))) {
      throw new Error('Добавьте точное свидетельство с заметкой о том, как оно обосновывает оценку.');
    }
    if (!legacy && requestedStance) {
      const horizon = this.index.db.selectValue('SELECT horizon FROM claims WHERE id = ?', [claimId]);
      if (!horizon?.trim()) throw new Error('Для этой оценки нужны явные границы применимости утверждения.');
    }
    if (!legacy && revision > 1) {
      const previous = this.index.db.selectObjects(`
        SELECT sourceId, page, stance, note FROM claim_evidence WHERE claimId = ? AND revision = ?
      `, [claimId, revision - 1]);
      const byRef = new Map(previous.map(ref => [refKey(ref), ref]));
      if (refs.some(ref => {
        const before = byRef.get(refKey(ref));
        return before && before.stance !== ref.stance && (!ref.note || before.note === ref.note);
      })) {
        throw new Error('При изменении роли свидетельства укажите новое обоснование для фрагмента.');
      }
    }

    const { index } = this;
    index.write(`
      INSERT INTO claim_revisions(claimId, revision, revisionDate, verdict, reasoning, actor) VALUES (?, ?, ?, ?, ?, ?)
    `, [claimId, revision, revisionDate, verdict, reason, legacy && !actor ? null : reviewer(actor)]);
    for (const ref of refs) {
      index.write(`
        INSERT INTO claim_evidence(claimId, revision, sourceId, page, stance, note, independenceGroup,
          lineageGroup, lineageStatus, lineageRoots) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [claimId, revision, ref.sourceId, ref.page, ref.stance, ref.note, ref.independenceGroup,
        ref.lineageGroup, ref.lineageStatus, JSON.stringify(ref.lineageRoots)]);
    }
  }

  claims({ asOf = '' } = {}) {
    if (asOf) stampDate(asOf);
    const { db } = this.index;
    const groups = new Map(this.lineage({ asOf }).sources.map(source => [source.sourceId, source]));
    return db.selectObjects('SELECT * FROM claims ORDER BY rowid').flatMap(claim => {
      const history = db.selectObjects(`
        SELECT revision, revisionDate, verdict, reasoning, actor
        FROM claim_revisions WHERE claimId = ? AND (? = '' OR revisionDate <= ?) ORDER BY revision DESC
      `, [claim.id, asOf, asOf]);
      if (!history.length) return [];
      const current = history[0];
      const evidence = db.selectObjects(`
        SELECT e.sourceId, e.page, e.stance, e.note, e.independenceGroup, e.lineageGroup,
          e.lineageStatus, e.lineageRoots, s.title, p.label, s.publisher, s.received, s.version,
          s.coverage, s.url, s.digest
        FROM claim_evidence e JOIN sources s ON s.id = e.sourceId
        JOIN pages p ON p.sourceId = e.sourceId AND p.page = e.page
        WHERE claimId = ? AND revision = ? ORDER BY e.rowid
      `, [claim.id, current.revision]).map(ref => {
        const lineage = groups.get(ref.sourceId);
        return {
          ...ref, doi: lineage?.doi ?? null,
          lineageGroup: ref.lineageGroup ?? lineage?.lineageGroup ?? 'source:' + ref.sourceId,
          lineageStatus: ref.lineageStatus ?? lineage?.lineageStatus ?? 'unassessed',
          lineageRoots: ref.lineageRoots ? JSON.parse(ref.lineageRoots) : lineage?.lineageRoots ?? [],
          lineageSnapshot: Boolean(ref.lineageGroup)
        };
      });
      return [{ ...claim, ...current, evidence, evidenceCoverage: evidenceCoverage(evidence), history }];
    });
  }

  review(claimId, expectedRevision, review) {
    const { db } = this.index;
    db.transaction(() => {
      const current = db.selectObject(`
        SELECT revision, revisionDate FROM claim_revisions WHERE claimId = ? ORDER BY revision DESC LIMIT 1
      `, [claimId]);
      if (!current || current.revision !== expectedRevision) {
        throw new Error('Редакция уже изменилась. Откройте актуальную карточку.');
      }
      if (review.revisionDate < current.revisionDate) {
        throw new Error('Дата новой редакции предшествует предыдущей.');
      }
      const next = current.revision + 1;
      this.insertRevision(claimId, next, review);
      this.logAction({ kind: 'reviewed', claimId, actor: review.actor,
        note: 'Редакция ' + next + '. ' + verdicts[review.verdict] + '. ' + review.reasoning.trim() });
    });
    return this.claims().find(claim => claim.id === claimId);
  }
}
