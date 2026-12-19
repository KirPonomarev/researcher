const schema = `
  CREATE TABLE IF NOT EXISTS claims (
    id TEXT PRIMARY KEY, statement TEXT NOT NULL, question TEXT NOT NULL, category TEXT NOT NULL, horizon TEXT
  );
  CREATE TABLE IF NOT EXISTS claim_revisions (
    claimId TEXT NOT NULL REFERENCES claims(id), revision INTEGER NOT NULL, revisionDate TEXT NOT NULL,
    verdict TEXT NOT NULL, reasoning TEXT NOT NULL, PRIMARY KEY (claimId, revision)
  );
  CREATE TABLE IF NOT EXISTS claim_evidence (
    claimId TEXT NOT NULL, revision INTEGER NOT NULL, sourceId TEXT NOT NULL, page INTEGER NOT NULL,
    stance TEXT NOT NULL, note TEXT NOT NULL, independenceGroup TEXT NOT NULL,
    PRIMARY KEY (claimId, revision, sourceId, page),
    FOREIGN KEY (claimId, revision) REFERENCES claim_revisions(claimId, revision),
    FOREIGN KEY (sourceId, page) REFERENCES pages(sourceId, page)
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

export class StudyIndex {
  constructor(index, study, claims) {
    this.index = index;
    this.study = study;
    const { db } = index;
    db.exec(schema);
    if (db.selectValue('SELECT count(*) FROM claims')) return;
    db.transaction(() => {
      for (const claim of claims) {
        index.write('INSERT INTO claims VALUES (?, ?, ?, ?, ?)', [
          claim.id, claim.statement, claim.question, claim.category, claim.horizon ?? null
        ]);
        claim.revisions.forEach((value, i) => this.insertRevision(claim.id, i + 1, value));
      }
    });
  }

  validEvidence(evidence, revisionDate) {
    const seen = new Set();
    return evidence.map(ref => {
      const key = ref.sourceId + '/' + ref.page;
      const citation = this.index.citation(ref.sourceId, ref.page);
      if (!citation || !citation.text.trim() || citation.received > revisionDate || seen.has(key)
        || !Object.hasOwn(stances, ref.stance) || !ref.independenceGroup?.trim()) {
        throw new Error('В редакции указано недоступное, пустое или повторное основание.');
      }
      seen.add(key);
      return ref;
    });
  }

  insertRevision(claimId, revision, { revisionDate, verdict, reasoning, evidence }) {
    if (!Object.hasOwn(verdicts, verdict) || !reasoning?.trim()) {
      throw new Error('Укажите статус и обоснование.');
    }
    const refs = this.validEvidence(evidence, revisionDate);
    if (verdict === 'supported' && !refs.some(ref => ref.stance === 'supports')) {
      throw new Error('Для подтверждения нужно указать хотя бы одно свидетельство в пользу утверждения.');
    }
    if (verdict === 'refuted' && !refs.some(ref => ref.stance === 'refutes')) {
      throw new Error('Для опровержения нужно указать хотя бы одно свидетельство против утверждения.');
    }
    const { index } = this;
    index.write('INSERT INTO claim_revisions VALUES (?, ?, ?, ?, ?)', [
      claimId, revision, revisionDate, verdict, reasoning.trim()
    ]);
    for (const ref of refs) {
      index.write('INSERT INTO claim_evidence VALUES (?, ?, ?, ?, ?, ?, ?)', [
        claimId, revision, ref.sourceId, ref.page, ref.stance, ref.note ?? '', ref.independenceGroup.trim()
      ]);
    }
  }

  claims({ asOf = '' } = {}) {
    const { db } = this.index;
    return db.selectObjects('SELECT * FROM claims ORDER BY rowid').flatMap(claim => {
      const history = db.selectObjects(`
        SELECT revision, revisionDate, verdict, reasoning
        FROM claim_revisions WHERE claimId = ? AND (? = '' OR revisionDate <= ?) ORDER BY revision DESC
      `, [claim.id, asOf, asOf]);
      if (!history.length) return [];
      const current = history[0];
      const evidence = db.selectObjects(`
        SELECT e.sourceId, e.page, e.stance, e.note, e.independenceGroup, s.title, p.label, s.publisher,
          s.received, s.version, s.coverage, s.url, s.digest
        FROM claim_evidence e JOIN sources s ON s.id = e.sourceId
        JOIN pages p ON p.sourceId = e.sourceId AND p.page = e.page
        WHERE claimId = ? AND revision = ? ORDER BY e.rowid
      `, [claim.id, current.revision]);
      return [{ ...claim, ...current, evidence, history }];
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
      this.insertRevision(claimId, current.revision + 1, review);
    });
    return this.claims().find(claim => claim.id === claimId);
  }
}
