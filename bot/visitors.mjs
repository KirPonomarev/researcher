import { randomBytes } from 'node:crypto';
import { sha } from '../research-core/storage/primitives.mjs';

const dayMs = 86_400_000;
export const guestDays = 30;
export const guestDuration = guestDays * dayMs;
const previousDuration = 7 * dayMs;
const day = at => new Date(at).toISOString().slice(0,10);
export const stamp = at => new Date(at).toISOString().slice(0,16).replace('T',' ') + ' UTC';
const modes = { auto:'Без команды', check:'Фактчекинг', search:'Поиск', deep:'Исследования',
  challenge:'Критика', chat:'Диалог', watch:'Мониторинг' };

// The directory never contains questions or reports. Chat id, display name and
// the independent workspace key are sealed by the owner's existing state codec.
export class Visitors {
  constructor(state) {
    this.state = state;
    this.db = state.db;
    this.now = state.clock;
    this.db.exec(`CREATE TABLE IF NOT EXISTS visitors(
      id INTEGER PRIMARY KEY, tag TEXT UNIQUE NOT NULL, since INTEGER NOT NULL,
      until_ms INTEGER NOT NULL, revoked INTEGER, last_seen INTEGER NOT NULL,
      work_at INTEGER, delivery_at INTEGER, picked INTEGER NOT NULL DEFAULT 0,
      retired INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS visitor_work ON visitors(work_at);
      CREATE INDEX IF NOT EXISTS visitor_delivery ON visitors(delivery_at);
      CREATE TABLE IF NOT EXISTS requests(
        visitor INTEGER NOT NULL REFERENCES visitors(id), job TEXT NOT NULL, day TEXT NOT NULL,
        kind TEXT NOT NULL, voice INTEGER NOT NULL, PRIMARY KEY(visitor,job));
      CREATE INDEX IF NOT EXISTS requests_day ON requests(day);`);
    // Extend only live, standard seven-day grants, once, from the original start.
    state.write(`UPDATE visitors SET until_ms=since+?
      WHERE retired=0 AND revoked IS NULL AND until_ms=since+? AND until_ms>?`,
      guestDuration,previousDuration,this.now());
    if (!state.get('directory-salt')) state.set('directory-salt',randomBytes(32).toString('hex'));
    this.salt = state.get('directory-salt');
  }

  get enabled() { return this.state.get('portfolio-enabled') === true; }
  set enabled(value) { this.state.set('portfolio-enabled',value === true); }
  tag(id) { return sha(this.salt + '/' + id); }
  byChat(id) { return this.db.selectObject('SELECT * FROM visitors WHERE tag=?',[this.tag(id)]); }
  byId(id) { return this.db.selectObject('SELECT * FROM visitors WHERE id=?',[id]); }
  identity(row) { return this.state.get('visitor/' + row.tag); }
  status(row) {
    if (!row) return 'unknown';
    if (row.revoked != null) return 'revoked';
    if (row.until_ms <= this.now() || row.retired) return 'expired';
    return this.enabled ? 'active' : 'paused';
  }

  join(from) {
    return this.db.transaction(() => {
      const current = this.byChat(from.id);
      if (current) return current;
      if (!this.enabled || !this.state.get('owner') || this.state.get('owner') === from.id) return;
      const tag = this.tag(from.id);
      const now = this.now();
      this.state.write('INSERT INTO visitors(tag,since,until_ms,last_seen) VALUES(?,?,?,?)',tag,now,now+guestDuration,now);
      const label = from.username ? '@' + from.username : from.first_name || 'Гость';
      this.state.set('visitor/' + tag, { chat:from.id, key:randomBytes(32).toString('hex'),
        label:label.replace(/[\p{C}\s]+/gu,' ').trim().slice(0,40) });
      return this.byChat(from.id);
    });
  }
  revoke(id) {
    this.state.write('UPDATE visitors SET revoked=? WHERE id=? AND revoked IS NULL AND until_ms>?',this.now(),id,this.now());
    return this.db.selectValue('SELECT changes()') === 1;
  }
  record(id, job, spec, created) {
    this.state.write('INSERT OR IGNORE INTO requests VALUES(?,?,?,?,?)',id,job,day(created),spec.kind,Number(!!spec.voice));
  }
  stats() {
    const now = this.now();
    const counts = this.db.selectObject(`SELECT count(*) AS total,
      count(*) FILTER(WHERE revoked IS NULL AND until_ms>?) AS valid,
      count(*) FILTER(WHERE last_seen>=?) AS today FROM visitors`, [now, Date.parse(day(now))]);
    const q = this.db.selectObject(`SELECT count(*) AS total, count(*) FILTER(WHERE day=?) AS today,
      coalesce(sum(voice),0) AS voice FROM requests`,[day(now)]);
    const rows = this.db.selectObjects('SELECT kind,count(*) AS n FROM requests GROUP BY kind ORDER BY n DESC');
    return ['Ресерчер · гости', this.enabled ? 'Доступ открыт' : 'Доступ приостановлен',
      '', 'Всего гостей · ' + counts.total, 'С действующим сроком · ' + counts.valid,
      'Активны сегодня · ' + counts.today, '', 'Запросов · ' + q.total,
      'Сегодня · ' + q.today, 'Из них голосовых за всё время · ' + q.voice, '',
      ...rows.map(r => modes[r.kind] + ' · ' + r.n),
      '', 'День по UTC. Повторные проверки подписок и внутренние вызовы моделей не считаются запросами.'].join('\n');
  }
  list(page) {
    return this.db.selectObjects(`SELECT v.*,(SELECT count(*) FROM requests r WHERE r.visitor=v.id) AS total
      FROM visitors v ORDER BY id DESC LIMIT 9 OFFSET ?`,[page*8]);
  }
  detail(id) {
    return this.db.selectObjects('SELECT kind,count(*) AS n FROM requests WHERE visitor=? GROUP BY kind',[id])
      .map(r => modes[r.kind] + ' · ' + r.n);
  }
}
