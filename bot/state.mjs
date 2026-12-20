import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { database } from '../research-core/storage/sqlite.mjs';
import { DeskQueue } from '../research-core/desk/queue.mjs';

// Display series for each private queue. Never use these as usage metrics,
// authorisation tokens or the stable internal keys carried by Telegram buttons.
const series = 9000;

// The key is provisioned outside the state directory. Bind every encrypted
// value to its record so that swapping two valid ciphertexts fails closed.
export function box(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Нужен ключ хранилища.');
  return {
    encode(name, value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(Buffer.from(name));
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
    },
    decode(name, value) {
      const data = Buffer.from(value, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0,12));
      cipher.setAuthTag(data.subarray(12,28));
      cipher.setAAD(Buffer.from(name));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
    }
  };
}

export class BotState extends DeskQueue {
  constructor(file, key, clock) {
    super(database(file), clock, box(key));
    this.db.exec(`CREATE TABLE IF NOT EXISTS cells(name TEXT PRIMARY KEY, payload TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS library(k TEXT PRIMARY KEY, at INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reports(job TEXT REFERENCES jobs(id), cursor INTEGER, body TEXT NOT NULL,
        PRIMARY KEY(job,cursor));`);
    // Both create() and follow() insert jobs. Allocate within that same write,
    // including on rollback to an older bot. Deleting history cannot recycle IDs.
    if (!this.db.selectValue("SELECT 1 FROM sqlite_master WHERE type='table' AND name='request_numbers'")) {
      this.db.transaction(() => this.db.exec(`
        CREATE TABLE IF NOT EXISTS request_numbers(
          seq INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE);
        INSERT INTO request_numbers(job)
          SELECT id FROM jobs WHERE NOT EXISTS (SELECT 1 FROM request_numbers WHERE job=jobs.id) ORDER BY rowid;
        CREATE TRIGGER IF NOT EXISTS number_new_job AFTER INSERT ON jobs
          BEGIN INSERT INTO request_numbers(job) VALUES (NEW.id); END;
      `));
    }
    if (!this.get('version')) this.set('version', 1);
  }

  get(name) {
    const value = this.db.selectValue('SELECT payload FROM cells WHERE name=?', [name]);
    return value == null ? undefined : JSON.parse(this.codec.decode(name, value));
  }
  set(name, value) {
    this.write('INSERT OR REPLACE INTO cells VALUES(?,?,?)', name, this.codec.encode(name, JSON.stringify(value)), this.clock());
  }
  job(id) {
    const row = this.db.selectObject('SELECT * FROM jobs WHERE id=?', [id]);
    return row && this.parseJob(row);
  }
  number(id) {
    return this.db.selectValue('SELECT seq + ? FROM request_numbers WHERE job=?',[series,id]);
  }
  resolveNumber(input) {
    const number = input.replace(/^№\s*/u,'');
    const matches = new Set();
    if (/^[1-9]\d{3,15}$/.test(number) && Number.isSafeInteger(Number(number))) {
      const id = this.db.selectValue('SELECT job FROM request_numbers WHERE seq=?',[Number(number)-series]);
      if (id) matches.add(id);
    }
    // Older messages displayed a hex prefix. A bare 6-digit input could
    // match both namespaces. Refuse ambiguous stops, № selects the new series.
    if (/^[a-f0-9]{6,20}$/i.test(input)) {
      for (const row of this.db.selectObjects('SELECT id FROM jobs WHERE id LIKE ? LIMIT 2',[input+'%'])) matches.add(row.id);
    }
    if (matches.size === 1) return [...matches][0];
  }
  recent(watches = false) {
    const rows = this.db.selectObjects(`SELECT * FROM jobs ${watches ? "WHERE priority=0 AND state IN ('ready','running')" : "WHERE state!='done' OR result IS NOT NULL"}
      ORDER BY rowid DESC LIMIT 10`);
    return rows.map(row => this.parseJob(row));
  }
  // An existing report is the baseline. Do not spend another search or emit
  // a duplicate notification just because the user started watching it.
  follow(id, spec, report) {
    if (spec.kind !== 'watch' || !Number.isSafeInteger(spec.interval) || spec.interval <= 0) throw new Error('Bad interval');
    this.db.transaction(() => {
      const now = this.clock();
      const body = JSON.stringify(report);
      this.write(`INSERT INTO jobs(id,spec,priority,state,due,created,cursor,result)
        VALUES(?,?,0,'ready',?,?,1,?)`,id,this.codec.encode('spec/' + id,JSON.stringify(spec)),
        now + spec.interval,now,this.codec.encode('result/' + id,body));
      this.write('INSERT INTO reports VALUES(?,?,?)',id,0,this.codec.encode('report/' + id + '/0',body));
      this.event(id,'Наблюдение с текущего выпуска');
    });
  }
  // The transcript is a command, not the topic. Reuse its job and number so
  // a crash cannot produce two searches or a second repeating subscription.
  routeVoice(job,spec,baseline,confirmation) {
    return this.db.transaction(()=>{
      if (!this.owns('jobs',job) || job.cursor!==0 || !job.spec.voice) return false;
      const {id}=job;
      const initial=baseline && JSON.stringify(baseline);
      this.write(`UPDATE jobs SET spec=?,priority=?,state='ready',due=?,token=NULL,attempts=0,cursor=?,result=? WHERE id=?`,
        this.codec.encode('spec/'+id,JSON.stringify(spec)),spec.kind==='watch'?0:1,
        this.clock()+(initial?spec.interval:0),initial?1:0,initial?this.codec.encode('result/'+id,initial):null,id);
      if (initial) this.write('INSERT INTO reports VALUES(?,?,?)',id,0,this.codec.encode('report/'+id+'/0',initial));
      this.clearSteps(id,0);
      this.notify(id,'command',confirmation);
      this.event(id,'Голосовая команда принята');
      return true;
    });
  }
  // Voice navigation and service questions do not create research reports.
  finishReading(job, info) {
    this.db.transaction(() => {
      if (!this.owns('jobs',job)) return;
      this.write("UPDATE jobs SET state='done',token=NULL,due=? WHERE id=?",this.clock(),job.id);
      this.clearSteps(job.id,job.cursor);
      if (info) info.forEach((text,i)=>this.notify(job.id,'info-'+i,text));
      this.event(job.id,info ? 'Справка о боте' : 'Просмотр отчёта');
    });
  }
  checkpoint(job, signal) {
    return async (step, run) => {
      signal.throwIfAborted();
      const name = 'step/' + job.id + '/' + job.cursor + '/' + step;
      const saved = this.get(name);
      if (saved !== undefined) return saved;
      if (!this.renew(job)) throw new Error('Задание остановлено');
      const value = await run();
      signal.throwIfAborted();
      if (!this.renew(job)) throw new Error('Задание остановлено');
      this.set(name, value);
      return value;
    };
  }
  finish(job, output) {
    if (!this.owns('jobs', job)) return;
    super.finish(job, output);
    this.clearSteps(job.id, job.cursor);
  }
  // Called inside DeskQueue.finish's transaction.
  notify(id, key, body) {
    const version = this.job(id)?.result;
    if (version && typeof key === 'number') {
      this.write('INSERT INTO reports VALUES(?,?,?)', id, key,
        this.codec.encode('report/' + id + '/' + key, JSON.stringify(version)));
    }
    super.notify(id, key, body);
    if (key===0 && ['pdf','txt'].includes(version?.requestedFile)) {
      super.notify(id,'export-'+key+'-'+version.requestedFile,version.requestedFile);
    }
  }
  report(id, cursor) {
    const data = this.db.selectValue('SELECT body FROM reports WHERE job=? AND cursor=?', [id, cursor]);
    return data && JSON.parse(this.codec.decode('report/' + id + '/' + cursor, data));
  }
  latest(id) {
    return this.db.selectValue('SELECT max(cursor) FROM reports WHERE job=?', [id]);
  }
  erase() {
    this.db.transaction(() => {
      this.db.exec("DELETE FROM library; DELETE FROM cells WHERE name='library-salt'");
      for (const table of ['inbox','outbox','events','reports','jobs']) this.db.exec('DELETE FROM ' + table);
      this.db.exec("DELETE FROM cells WHERE name GLOB 'step/*' OR name GLOB 'reply/*'");
    });
  }
  clearSteps(id, cursor) {
    this.write('DELETE FROM cells WHERE name GLOB ?', 'step/' + id + '/' + cursor + '/*');
  }
  prune() {
    this.db.transaction(() => {
      const cutoff = this.clock() - 30 * 86400_000;
      this.write('DELETE FROM library WHERE at<?',cutoff);
      this.write("DELETE FROM cells WHERE (name GLOB 'reply/*' OR name GLOB 'step/*') AND updated<?", cutoff);
      const expired = this.db.selectObjects(`SELECT id FROM jobs WHERE state IN ('cancelled','done','failed')
        AND due<? AND NOT EXISTS (SELECT 1 FROM events WHERE job=jobs.id AND at>=?)`, [cutoff, cutoff]);
      for (const { id } of expired) {
        for (const table of ['inbox','outbox','events','reports']) this.write('DELETE FROM ' + table + ' WHERE job=?', id);
        this.write('DELETE FROM jobs WHERE id=?', id);
      }
      this.write("DELETE FROM outbox WHERE state='sent' AND due<?", this.clock() - 86400_000);
      this.write('DELETE FROM events WHERE at<?', cutoff);
      this.write(`DELETE FROM reports WHERE cursor < (SELECT max(r.cursor)-30 FROM reports r WHERE r.job=reports.job)
        AND NOT EXISTS (SELECT 1 FROM outbox WHERE outbox.job=reports.job AND state!='sent')`);
    });
  }
}
