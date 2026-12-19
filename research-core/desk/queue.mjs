import { randomUUID } from 'node:crypto';
import { WorkspaceError } from '../../scripts/workspace-primitives.mjs';
import { hash } from '../protocol.mjs';

// Each commit advances the cursor, saves the judgment and enqueues the reply together.
// Only the holder of a live lease may commit. Never hold a SQLite lock across an await.
const schema = `
  CREATE TABLE IF NOT EXISTS jobs(
    id TEXT PRIMARY KEY, spec TEXT NOT NULL, priority INTEGER NOT NULL,
    state TEXT NOT NULL, due INTEGER NOT NULL, token TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    cursor INTEGER NOT NULL DEFAULT 0, result TEXT, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ready_jobs ON jobs(state,due);
  CREATE TABLE IF NOT EXISTS events(
    seq INTEGER PRIMARY KEY, job TEXT NOT NULL REFERENCES jobs(id), at INTEGER NOT NULL, note TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS outbox(
    id TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES jobs(id), body TEXT NOT NULL,
    state TEXT NOT NULL, due INTEGER NOT NULL, token TEXT, attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS inbox(
    id TEXT PRIMARY KEY REFERENCES outbox(id), job TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL
  );
`;

const lease = 120_000; // Longer than the local laboratory's 90-second step lease.
const maxAttempts = 4;
const plain = { encode:(_, value) => value, decode:(_, value) => value };
const conflict = () => { throw new WorkspaceError('Состояние задания изменилось. Обновите пульт.', 409); };

export class DeskQueue {
  constructor(db, clock = Date.now, codec = plain) {
    this.codec = codec;
    this.db = db;
    this.clock = clock;
    db.exec(schema);
  }

  write(sql, ...bind) { this.db.exec({ sql, bind }); }
  parseJob(row) {
    return { ...row, spec:JSON.parse(this.codec.decode('spec/' + row.id, row.spec)),
      result:row.result == null ? null : JSON.parse(this.codec.decode('result/' + row.id, row.result)) };
  }
  renew(job) {
    return this.db.transaction(() => {
      if (!this.owns('jobs', job)) return false;
      this.write('UPDATE jobs SET due=? WHERE id=?', this.clock() + lease, job.id);
      return true;
    });
  }
  event(id, note) {
    this.write('INSERT INTO events(job,at,note) VALUES(?,?,?)', id, this.clock(), note);
  }

  create(id, spec) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,72}$/.test(id)) throw new WorkspaceError('Некорректный номер запроса.');
    return this.db.transaction(() => {
      const row = this.db.selectObject('SELECT spec FROM jobs WHERE id=?', [id]);
      if (row) {
        if (hash(JSON.parse(this.codec.decode('spec/' + id, row.spec))) !== hash(spec)) conflict();
        return id;
      }
      this.write(`INSERT INTO jobs(id,spec,priority,state,due,created) VALUES(?,?,?,'ready',?,?)`,
        id, this.codec.encode('spec/' + id, JSON.stringify(spec)), spec.kind === 'watch' ? 0 : 1, this.clock(), this.clock());
      this.event(id, 'В очереди');
      return id;
    });
  }

  claim(table) {
    if (!['jobs','outbox'].includes(table)) throw new Error('Неизвестная очередь');
    return this.db.transaction(() => {
      const order = table === 'jobs' ? 'priority DESC, due, rowid' : 'due, rowid';
      for (;;) {
        const row = this.db.selectObject(`SELECT * FROM ${table} WHERE state IN ('ready','running')
          AND due<=? ORDER BY ${order} LIMIT 1`, [this.clock()]);
        if (!row) return null;
        const id = row.job ?? row.id;
        if (row.attempts >= maxAttempts) {
          this.write(`UPDATE ${table} SET state='failed',token=NULL WHERE id=?`, row.id);
          this.event(id, 'Исчерпаны попытки восстановления');
          continue;
        }
        const token = randomUUID();
        this.write(`UPDATE ${table} SET state='running',token=?,due=?,attempts=attempts+1 WHERE id=?`,
          token, this.clock() + lease, row.id);
        if (table === 'jobs') this.event(id, row.state === 'running' ? 'Возобновлено после прерывания' : 'Начата проверка');
        return { ...(table === 'jobs' ? this.parseJob(row) : { ...row, body:this.codec.decode('out/' + row.id,row.body) }),
          token, attempts: row.attempts + 1 };
      }
    });
  }

  owns(table, row) {
    return this.db.selectValue(`SELECT 1 FROM ${table} WHERE id=? AND token=? AND state='running' AND due>?`,
      [row.id, row.token, this.clock()]);
  }

  failed(table, row, permanent, delay = 0) {
    this.db.transaction(() => {
      if (!this.owns(table, row)) return;
      const stop = permanent || row.attempts >= maxAttempts;
      this.write(`UPDATE ${table} SET state=?,token=NULL,due=? WHERE id=?`,
        stop ? 'failed' : 'ready', this.clock() + Math.max(delay, 2000 * 2 ** (row.attempts - 1)), row.id);
      const what = table === 'jobs' ? 'Проверка' : 'Доставка';
      this.event(row.job ?? row.id, what + (stop ? ' приостановлена из-за ошибки' : ' будет повторена'));
    });
  }

  notify(id, key, body) {
    const delivery = id + ':' + key;
    this.write(`INSERT INTO outbox(id,job,body,state,due) VALUES(?,?,?,'ready',?)`,
      delivery, id, this.codec.encode('out/' + delivery, body), this.clock());
  }

  finish(job, { result, note, reply, again = false, review = false }) {
    this.db.transaction(() => {
      if (!this.owns('jobs', job)) return;
      if (job.spec.profile === 'isolated' && (!review || reply || again)) conflict();
      const state = review ? 'review' : again ? 'ready' : 'done';
      this.write(`UPDATE jobs SET result=?,cursor=cursor+1,state=?,token=NULL,attempts=0,due=? WHERE id=?`,
        this.codec.encode('result/' + job.id,JSON.stringify(result)), state, this.clock() + (again ? job.spec.interval : 0), job.id);
      this.event(job.id, note);
      if (reply) this.notify(job.id, job.cursor, reply);
    });
  }

  control(id, action, cursor, release) {
    if (typeof id !== 'string' || !Number.isInteger(cursor)) throw new WorkspaceError('Выберите задание.');
    this.db.transaction(() => {
      const row = this.db.selectObject('SELECT * FROM jobs WHERE id=? AND cursor=?', [id, cursor]);
      if (!row) conflict();
      const job = this.parseJob(row);
      if (action === 'next' && job.spec.kind === 'watch' && row.state === 'ready') {
        this.write('UPDATE jobs SET due=? WHERE id=?', this.clock(), id);
        this.event(id, 'Запрошен следующий выпуск');
      } else if (action === 'cancel' && ['ready','running','review','failed'].includes(row.state)) {
        this.write("UPDATE jobs SET state='cancelled',token=NULL WHERE id=?", id);
        this.write("UPDATE outbox SET state='cancelled',token=NULL WHERE job=? AND state IN ('ready','failed')", id);
        this.event(id, 'Остановлено редактором');
      } else if (action === 'approve' && row.state === 'review' && job.spec.profile === 'isolated') {
        this.notify(id, 'release', release(job.result));
        this.write("UPDATE jobs SET state='done' WHERE id=?", id);
        this.event(id, 'Редактор одобрил краткую сводку');
      } else if (action === 'retry' && row.state === 'failed') {
        this.write("UPDATE jobs SET state='ready',attempts=0,due=? WHERE id=?", this.clock(), id);
        this.event(id, 'Запрошен повтор');
      } else if (action === 'redeliver' && row.state !== 'cancelled') {
        this.write("UPDATE outbox SET state='ready',attempts=0,due=? WHERE job=? AND state='failed'", this.clock(), id);
        if (!this.db.selectValue('SELECT changes()')) conflict();
        this.event(id, 'Редактор запросил повторную доставку');
      } else conflict();
    });
  }

  // Local transport. The receipt key is also the idempotency key for a future adapter.
  receive({ id, job, body }) {
    this.write('INSERT OR IGNORE INTO inbox VALUES(?,?,?,?)', id, job, this.clock(), this.codec.encode('in/' + id,body));
  }

  async deliver(send = message => this.receive(message)) {
    const row = this.claim('outbox');
    if (!row) return;
    try {
      await send({ id: row.id, job: row.job, body: row.body });
      this.db.transaction(() => {
        if (!this.owns('outbox', row)) return;
        this.write("UPDATE outbox SET state='sent',token=NULL WHERE id=?", row.id);
        this.event(row.job, 'Сводка доставлена');
      });
    } catch (error) { this.failed('outbox', row, error?.permanent === true, error?.delay); }
  }

  revision() {
    return this.db.selectValue('SELECT coalesce(max(seq),0) FROM events');
  }

  snapshot() {
    const jobs = this.db.selectObjects(`SELECT id,spec,state,due,attempts,cursor,result,created
      FROM jobs ORDER BY rowid DESC LIMIT 50`).map(row => this.parseJob(row));
    const recent = 'SELECT id FROM jobs ORDER BY rowid DESC LIMIT 50';
    const events = this.db.selectObjects(`SELECT * FROM events WHERE job IN (${recent}) ORDER BY seq DESC`);
    const messages = this.db.selectObjects(`SELECT * FROM inbox WHERE job IN (${recent}) ORDER BY rowid DESC`)
      .map(row => ({ ...row, body:this.codec.decode('in/' + row.id,row.body) }));
    const deliveries = this.db.selectObjects(`SELECT job,state,attempts FROM outbox WHERE state NOT IN ('sent','cancelled')
      AND job IN (${recent}) ORDER BY state`);
    return { jobs, events, messages, deliveries, revision:this.revision() };
  }
}
