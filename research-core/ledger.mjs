import { randomUUID } from 'node:crypto';
import { now, WorkspaceError } from '../scripts/workspace-primitives.mjs';
import { hash } from './protocol.mjs';

export const labTables = ['lab_protocols','lab_runs','lab_steps','lab_decisions'];
export const schema = `
  CREATE TABLE IF NOT EXISTS lab_protocols(
    claimId TEXT REFERENCES claims(id), version INTEGER NOT NULL, plan TEXT NOT NULL, created TEXT NOT NULL,
    PRIMARY KEY (claimId, version)
  );
  CREATE TABLE IF NOT EXISTS lab_runs(
    id TEXT PRIMARY KEY, created TEXT NOT NULL, updated TEXT NOT NULL, state TEXT NOT NULL,
    token TEXT, expires INTEGER NOT NULL DEFAULT 0, packet TEXT NOT NULL, digest TEXT NOT NULL,
    result TEXT, signature TEXT, error TEXT
  );
  CREATE TABLE IF NOT EXISTS lab_steps(
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES lab_runs(id), claimId TEXT NOT NULL REFERENCES claims(id),
    step TEXT NOT NULL, attempt INTEGER NOT NULL, state TEXT NOT NULL, cost INTEGER NOT NULL,
    receipt TEXT NOT NULL, digest TEXT NOT NULL, UNIQUE(runId,claimId,step,attempt)
  );
  CREATE TABLE IF NOT EXISTS lab_decisions(
    runId TEXT NOT NULL REFERENCES lab_runs(id), claimId TEXT NOT NULL, revision INTEGER NOT NULL,
    accepted TEXT NOT NULL, PRIMARY KEY(runId,claimId),
    FOREIGN KEY(claimId,revision) REFERENCES claim_revisions(claimId,revision)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS lab_request_id
    ON lab_runs(json_extract(packet,'$.request.id'))
    WHERE json_type(packet,'$.request.id') = 'text';
`;

function ensure(condition, message = 'Нарушена целостность запуска.') {
  if (!condition) throw new WorkspaceError(message, 409);
}

function unpack(row) {
  const data = JSON.parse(row.receipt);
  ensure(hash(data) === row.digest && row.step === data.key && row.state === data.state && row.cost === data.maxCost
    && row.claimId === data.claimId && row.runId === data.runId && row.attempt === data.attempt && row.id === data.id);
  return data;
}

function signature(row, steps, result) {
  return hash([row.id, row.digest, steps.map(s => s.digest), result]);
}

export class RunLedger {
  constructor(index, clock = Date.now) {
    this.index = index;
    this.db = index.db;
    this.clock = clock;
    this.db.exec(schema);
  }

  create(packet) {
    const id = randomUUID();
    const created = now();
    this.index.write(`INSERT INTO lab_runs(id,created,updated,state,packet,digest)
      VALUES (?,?,?,'pending',?,?)`, [id, created, created, JSON.stringify(packet), hash(packet)]);
    return id;
  }

  findRequest(requestId) {
    const id = this.db.selectValue(`SELECT id FROM lab_runs
      WHERE json_type(packet,'$.request.id') = 'text' AND json_extract(packet,'$.request.id') = ?`, [requestId]);
    return id ? this.read(id) : null;
  }

  list() {
    return this.db.selectObjects(`SELECT id,created,updated,state,expires,error,digest,
      json_extract(packet,'$.origin') AS origin,json_array_length(packet,'$.branches') AS branches,
      (SELECT count(*) FROM lab_steps WHERE runId=lab_runs.id AND state='done') AS finished
      FROM lab_runs ORDER BY rowid DESC LIMIT 50`).map(row => this.status(row));
  }

  status(row) {
    return { ...row, state: row.state === 'running' && row.expires <= this.clock() ? 'interrupted' : row.state };
  }

  read(id) {
    const row = this.db.selectObject('SELECT * FROM lab_runs WHERE id=?', [id]);
    if (!row) throw new WorkspaceError('Запуск не найден.', 404);
    const packet = JSON.parse(row.packet);
    ensure(hash(packet) === row.digest);
    const steps = this.db.selectObjects('SELECT * FROM lab_steps WHERE runId=? ORDER BY rowid', [id]);
    const receipts = steps.map(unpack);
    const result = JSON.parse(row.result);
    ensure(row.state === 'completed' ? result && row.signature === signature(row, steps, result) : !result && !row.signature);
    const decisions = this.db.selectObjects('SELECT * FROM lab_decisions WHERE runId=?', [id]);
    const { token, ...run } = this.status(row);
    return { ...run, packet, receipts, result, decisions };
  }

  acquire(id) {
    return this.db.transaction(() => {
      const row = this.read(id);
      ensure(['pending','waiting','interrupted'].includes(row.state), 'Этот запуск уже выполняется или завершён.');
      const token = randomUUID();
      this.index.write(`UPDATE lab_runs SET state='running',token=?,expires=?,updated=?,error=NULL WHERE id=?`,
        [token, this.clock() + 90000, now(), id]);
      const run = { id, token, packet: row.packet };
      for (const step of row.receipts.filter(r => r.state === 'running')) {
        this.finish(run, step, { state: step.mode === 'external' ? 'ambiguous' : 'interrupted',
          error: 'Исполнитель был остановлен.' });
      }
      return run;
    });
  }

  guard(run) {
    ensure(this.db.selectValue(`SELECT 1 FROM lab_runs WHERE state='running' AND token=? AND id=? AND expires>?`,
      [run.token, run.id, this.clock()]), 'Попытка завершена или право записи истекло.');
  }

  finish(run, attempt, outcome) {
    this.guard(run);
    const receipt = { ...attempt, ...outcome, finished: now() };
    this.index.write('UPDATE lab_steps SET state=?,receipt=?,digest=? WHERE id=? AND runId=?',
      [receipt.state, JSON.stringify(receipt), hash(receipt), receipt.id, run.id]);
  }

  forBranch(run, claimId) {
    const { db, index } = this;
    const { limits } = run.packet;
    return {
      timeout: limits.timeout,
      done: (key, prompt) => {
        this.guard(run);
        const row = db.selectObject(`SELECT * FROM lab_steps WHERE runId=? AND claimId=? AND step=?
          AND state IN ('done','ambiguous') ORDER BY rowid DESC LIMIT 1`, [run.id, claimId, key]);
        if (!row) return null;
        const receipt = unpack(row);
        ensure(receipt.state === 'done', 'Неизвестен результат доставки. Автоматический повтор запрещён.');
        ensure(receipt.prompt === prompt, 'Изменился контекст завершённой задачи.');
        return receipt.output;
      },
      start: meta => db.transaction(() => {
        this.guard(run);
        const totals = db.selectObject('SELECT count(*) AS calls,coalesce(sum(cost),0) AS reserved FROM lab_steps WHERE runId=?', [run.id]);
        ensure(totals.calls < limits.calls && totals.reserved + meta.maxCost <= limits.budget, 'Исчерпан лимит вызовов или расходов.');
        const attempt = 1 + db.selectValue('SELECT count(*) FROM lab_steps WHERE runId=? AND claimId=? AND step=?',
          [run.id, claimId, meta.key]);
        const id = randomUUID();
        const receipt = { ...meta, id, runId: run.id, claimId, attempt, state: 'running',
          requestId: hash([run.id, claimId, meta.key, meta.prompt, meta.provider, meta.model]) };
        index.write('INSERT INTO lab_steps VALUES (?,?,?,?,?,?,?,?,?)',
          [id, run.id, claimId, meta.key, attempt, 'running', meta.maxCost, JSON.stringify(receipt), hash(receipt)]);
        index.write('UPDATE lab_runs SET expires=?,updated=? WHERE id=?', [this.clock() + 90000, now(), run.id]);
        return receipt;
      }),
      finish: (step, outcome) => db.transaction(() => this.finish(run, step, outcome))
    };
  }

  settle(run, result, error = null) {
    this.db.transaction(() => {
      this.guard(run);
      const current = this.read(run.id);
      const blocked = current.receipts.some(step => step.state === 'ambiguous') || error?.message?.includes('лимит');
      const state = result ? 'completed' : blocked ? 'blocked' : 'waiting';
      const steps = this.db.selectObjects('SELECT digest FROM lab_steps WHERE runId=? ORDER BY rowid', [run.id]);
      this.index.write(`UPDATE lab_runs SET state=?,updated=?,token=NULL,expires=0,result=?,signature=?,error=? WHERE id=?`,
        [state, now(), result ? JSON.stringify(result) : null, result ? signature(current, steps, result) : null,
          error?.message?.slice(0, 500) ?? null, run.id]);
    });
  }
}
