import { mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from '../research-core/storage/primitives.mjs';
import { Editor, menu } from './editor.mjs';
import { photoOf } from './photos.mjs';
import { BotState } from './state.mjs';
import { Expenses } from './expenses.mjs';
import { Visitors, stamp } from './visitors.mjs';
import { administer, ownerMenu } from './administration.mjs';
import { ServiceError } from './transport.mjs';

const ownerMenuVersion = sha(JSON.stringify(ownerMenu));
const guestMenuVersion = sha(JSON.stringify(menu));

// Some people already have a chat from the invitation-only version. Let
// their first question through, but never enrol on a callback, admin command
// or an unrelated /start payload (including an owner pairing code).
function entry(message, text, username) {
  if (!message) return;
  const start = /^\/start(?:@(\w+))?(?:\s+portfolio)?$/i.exec(text);
  if (start && (!start[1] || start[1].toLowerCase() === username.toLowerCase())) return 'start';
  const input = (message.caption ?? text).trim();
  if (input.startsWith('/')) {
    const command = /^\/(?:check|search|research|chat|watch)(?:@(\w+))?(?:\s|$)/i.exec(input);
    if (!command || (command[1] && command[1].toLowerCase() !== username.toLowerCase())) return;
  }
  if (text || message.voice?.file_id || photoOf(message)?.file) return 'question';
}

// One poller, one non-guest queue and one guest worker. Only open databases
// for the addresses currently being served. No guest job ever enters the
// owner's queue, including if an earlier owner-only binary is rolled back.
export class Portfolio {
  constructor({ editor, directory, username, guestTelegram }) {
    const { state, tg, ds } = editor;
    Object.assign(this,{ editor, state, tg, directory, guestTelegram });
    this.username = username;
    this.url = 'https://t.me/' + username;
    this.visitors = new Visitors(state);
    this.expenses = new Expenses({ state, tg, ds });
    this.live = new Map();
    this.bursts = new Map();
    mkdirSync(directory,{ recursive:true, mode:0o700 });
    // The central deadlines are a cache. Recover a crash between a guest
    // queue commit and the corresponding scheduling update on next boot.
    state.write('UPDATE visitors SET work_at=0,delivery_at=0 WHERE retired=0 AND revoked IS NULL AND until_ms>?',state.clock());
  }

  async syncMenu() {
    const owner = this.state.get('owner');
    if (!owner) return;
    if (this.state.get('portfolio-menu') !== owner || this.state.get('menu-reading') !== ownerMenuVersion) {
      await this.tg.setCommands(owner,ownerMenu);
      this.state.set('portfolio-menu',owner);
      this.state.set('menu-reading',ownerMenuVersion);
    }
    // Telegram keeps a separate command list per chat. Refresh existing
    // invitations once when commands change, without sending a greeting.
    if (!this.visitors.enabled || this.state.get('guest-menu') === guestMenuVersion) return;
    const active = this.state.db.selectObjects(
      'SELECT * FROM visitors WHERE retired=0 AND revoked IS NULL AND until_ms>?', [this.state.clock()]);
    for (const row of active) {
      if (!this.visitors.enabled) return;
      try {
        await this.session(row,editor => editor.tg.setCommands(editor.state.get('owner'),menu));
      } catch (error) {
        if (!(error instanceof ServiceError && error.permanent)) throw error;
        console.warn('Telegram · меню гостя недоступно');
      }
    }
    if (this.visitors.enabled) this.state.set('guest-menu',guestMenuVersion);
  }
  setEnabled(value) {
    this.visitors.enabled = value;
    if (!value) for (const id of this.live.keys()) this.interrupt(id);
  }
  interrupt(id) {
    const session = this.live.get(id);
    if (!session) return;
    session.controller.abort();
    session.editor.active?.controller.abort();
  }
  filename(row) {
    if (!/^[a-f0-9]{64}$/.test(row.tag)) throw new Error('Invalid workspace');
    return join(this.directory,row.tag + '.sqlite');
  }

  // This limits bursts, not total research volume. Don't grow a map with
  // arbitrary chat IDs from unsolicited messages.
  burst(id) {
    const now = this.state.clock();
    let bucket = this.bursts.get(id);
    if (!bucket || now >= bucket.until) {
      bucket = { until:now+10_000, n:0 };
      this.bursts.set(id,bucket);
    }
    return ++bucket.n;
  }

  async accept(update) {
    const cb = update.callback_query;
    const message = cb?.message ?? update.message;
    const from = (cb ?? message)?.from;
    const id = from?.id;
    const owner = this.state.get('owner');
    if (!Number.isSafeInteger(update.update_id)) return;
    if (!cb && update.channel_post && !update.message) return this.editor.accept(update);
    if (!Number.isSafeInteger(id) || id <= 0 || from.is_bot || message?.chat?.type !== 'private' || message.chat.id !== id) return;
    const text = message.text?.trim() ?? '';
    if (!owner) {
      await this.editor.accept(update);
      if (this.state.get('owner')) await this.syncMenu();
      return;
    }
    if (owner === id) {
      if (cb && cb.data?.startsWith('admin:')) {
        await this.tg.ack(cb.id).catch(() => {});
        return administer(this,cb.data.slice(6));
      }
      if (!cb && text.startsWith('/')) {
        const cmd = text.slice(1).replace(/^([a-z]+)@\w+/i,'$1');
        if (await administer(this,cmd)) return;
      }
      return this.editor.accept(update);
    }

    // A guest's rate-limited Telegram response must not hold the shared
    // update offset (and owner controls) hostage. Reopen a local failure
    // once. Already committed jobs and request counters are idempotent.
    for (let attempt=0;attempt<2;attempt++) {
      try { return await this.guestUpdate(update,from,text); }
      catch (error) {
        if (error instanceof ServiceError || attempt === 1) {
          console.warn('Telegram · ошибка приёма гостевого запроса');
          return;
        }
      }
    }
  }

  async guestUpdate(update,from,text) {
    const cb = update.callback_query;
    const id = from.id;
    const v = this.visitors;
    let row = v.byChat(id);
    const first = !row && !cb && entry(update.message,text,this.username);
    if (!row && !first) return;
    const n = this.burst(id);
    if (n > 9) return;
    if (n === 9) return this.tg.send(id,'Слишком много сообщений подряд. Повторите через 10 секунд.');
    if (!row && v.enabled) row = v.join(from);
    if (v.status(row) !== 'active') {
      if (cb) await this.tg.ack(cb.id).catch(() => {});
      if (!cb && text === '/forget ПОДТВЕРЖДАЮ' && row) {
        this.interrupt(row.id);
        return this.forget(row,id);
      }
      return this.tg.send(id,({ revoked:'Гостевой доступ отозван.', expired:'Срок гостевого доступа истёк.' })[v.status(row)]
        ?? 'Гостевой доступ приостановлен.');
    }
    if (!this.state.get('owner') || v.identity(row).chat !== id) throw new Error('Wrong recipient');
    this.state.write('UPDATE visitors SET last_seen=? WHERE id=?',v.now(),row.id);
    // Keep an individual input from fanning out into hundreds of paid fetches.
    const request = update.message?.caption ?? text;
    if (!cb && (request.match(/https?:\/\//ig)?.length ?? 0) > 10) {
      return this.tg.send(id,'Разделите подборку на сообщения до 10 ссылок каждое.');
    }
    return this.session(row,async editor => {
      if (first === 'question') await editor.start();
      return editor.accept(update);
    });
  }

  open(row) {
    const v = this.visitors;
    const { chat, key } = v.identity(row);
    if (v.tag(chat) !== row.tag || !Number.isSafeInteger(chat) || chat <= 0 ||
        chat === this.state.get('owner') || !key) throw new Error('Invalid guest');
    const controller = new AbortController();
    const allowed = () => !controller.signal.aborted && v.status(v.byId(row.id)) === 'active';
    const state = new BotState(this.filename(row),Buffer.from(key,'hex'),v.now);
    try {
      if (state.get('owner') === undefined) state.set('owner',chat);
      if (state.get('owner') !== chat) throw new Error('Wrong workspace');
      const transport = this.guestTelegram(controller.signal);
      const tg = {};
      for (const method of ['send','edit','prompt','setCommands','document','ack','download']) {
        tg[method] = async (...args) => {
          if (!allowed() || (!['ack','download'].includes(method) && args[0] !== chat)) {
            controller.abort();
            throw controller.signal.reason;
          }
          return transport[method](...args);
        };
      }
      const guest = { deadline:stamp(row.until_ms), allowed,
        record:(job,spec,created) => v.record(row.id,job,spec,created) };
      const editor = new Editor({ state, tg, ds:this.editor.ds, collector:this.editor.collector,
        canCache:this.editor.canCache, ffmpeg:this.editor.ffmpeg, guest });
      const session = { editor, controller, timer:null, uses:0 };
      // Node converts delays above the signed 32-bit limit to 1 ms.
      const scheduleExpiry = () => {
        const delay = Math.min(2_147_483_647,Math.max(0,row.until_ms-v.now()));
        session.timer = setTimeout(() => {
          if (controller.signal.aborted) return;
          if (v.now() >= row.until_ms) this.interrupt(row.id);
          else scheduleExpiry();
        },delay);
      };
      scheduleExpiry();
      return session;
    } catch (e) { state.db.close(); throw e; }
  }

  async session(row, run) {
    if (this.visitors.status(this.visitors.byId(row.id)) !== 'active') return;
    const handle = this.live.get(row.id) ?? this.open(row);
    if (handle.controller.signal.aborted) return;
    this.live.set(row.id,handle);
    handle.uses++;
    const db = handle.editor.state.db;
    try {
      return await run(handle.editor,handle.controller.signal);
    } catch (error) {
      if (!handle.controller.signal.aborted) throw error;
    } finally {
      try {
        this.state.write('UPDATE visitors SET work_at=?,delivery_at=? WHERE id=?',
          db.selectValue("SELECT min(due) FROM jobs WHERE state IN ('ready','running')"),
          db.selectValue("SELECT min(due) FROM outbox WHERE state IN ('ready','running')"),row.id);
      } finally {
        if (--handle.uses === 0) {
          this.live.delete(row.id);
          clearTimeout(handle.timer);
          db.close();
        }
      }
    }
  }

  async next(kind, signal) {
    if (!this.visitors.enabled) return;
    const work = kind === 'work';
    const field = work ? 'work_at' : 'delivery_at';
    const now = this.state.clock();
    const row = this.state.db.selectObject(`SELECT * FROM visitors WHERE revoked IS NULL
      AND retired=0 AND until_ms>? AND ${field}<=? ORDER BY picked,${field},id LIMIT 1`,[now,now]);
    if (!row) return;
    this.state.write('UPDATE visitors SET picked=? WHERE id=?',now,row.id);
    try {
      await this.session(row,(editor,abort) => work
        ? editor.work(AbortSignal.any([signal,abort])) : editor.deliver());
    } catch (error) {
      this.state.write(`UPDATE visitors SET ${field}=? WHERE id=?`,now+30_000,row.id);
      throw error;
    }
  }

  async forget(row,id) {
    if (this.live.has(row.id)) return this.tg.send(id,'Завершаю обработку. Повторите /forget ПОДТВЕРЖДАЮ через несколько секунд.');
    if (!row.retired) {
      const session = this.open(row);
      clearTimeout(session.timer);
      try { session.editor.state.erase(); } finally { session.editor.state.db.close(); }
    }
    return this.tg.send(id,'История на сервере удалена.');
  }

  maintain() {
    const now = this.state.clock();
    for (const [id,bucket] of this.bursts) if (bucket.until <= now) this.bursts.delete(id);
    const rows = this.state.db.selectObjects(`SELECT * FROM visitors WHERE retired=0
      AND (revoked IS NOT NULL OR until_ms<=?) LIMIT 50`,[now]);
    for (const row of rows) {
      if (this.live.has(row.id)) { this.interrupt(row.id); continue; }
      // Only the expired workspace is disposable. Keep a tombstone so splitting
      // sessions, /forget, restarting the service or replaying a link never renews it.
      for (const suffix of ['-wal','-shm','']) {
        try { unlinkSync(this.filename(row)+suffix); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      this.state.db.transaction(() => {
        const { label } = this.visitors.identity(row);
        this.state.set('visitor/' + row.tag,{ label });
        this.state.write('UPDATE visitors SET retired=1,work_at=NULL,delivery_at=NULL WHERE id=?',row.id);
      });
    }
  }
}
