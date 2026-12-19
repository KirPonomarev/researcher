import { randomUUID } from 'node:crypto';
import { WorkspaceError } from '../../scripts/workspace-primitives.mjs';
import { hash } from '../protocol.mjs';
import { examples } from './intake.mjs';

// Offline, single-owner Bot API boundary. Only trusted, authenticated transport
// can supply updates. Never expose this parser as an HTTP webhook by itself.
const deny = () => { throw new WorkspaceError('Закрытый пульт.', 403); };

function intent(message) {
  if (message.voice) {
    if (typeof message.voice.file_id !== 'string' || message.text != null) deny();
    return { kind:'check', profile:'open', voice:message.voice.file_id };
  }
  if (message.text === '/isolated') return { kind:'check', profile:'isolated', text:examples.isolated };
  const match = typeof message.text === 'string' && message.text.match(/^\/(watch|search|check)\s+([\s\S]+)$/);
  return { kind:match ? match[1] : 'check', profile:'open', text:match ? match[2] : message.text };
}

export class TelegramDesk {
  constructor(desk, owner) {
    if (!Number.isSafeInteger(owner) || owner <= 0) deny();
    this.desk = desk;
    this.owner = owner;
    this.queue = desk.queue;
    this.queue.db.exec(`CREATE TABLE IF NOT EXISTS bot_plans(
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, token TEXT UNIQUE NOT NULL, plan TEXT NOT NULL,
      expires INTEGER NOT NULL, scope TEXT NOT NULL
    )`);
  }

  async handle(update) {
    const callback = update?.callback_query;
    const message = callback ? callback.message : update?.message;
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0 ||
        message?.chat?.type !== 'private' || message.chat.id !== this.owner ||
        (callback ?? message).from?.id !== this.owner || (callback && update.message)) deny();
    if (callback) return this.confirm(callback.data);

    const command = intent(message);
    const id = 'tg-' + hash([this.owner, update.update_id]);
    const digest = hash(command);
    const { db, clock } = this.queue;
    const read = () => db.selectObject('SELECT * FROM bot_plans WHERE id=?', [id]);
    let row = read();
    if (!row) {
      const plan = await this.desk.command({ action:'plan', ...command });
      row = db.transaction(() => {
        this.queue.write('DELETE FROM bot_plans WHERE expires<=?', clock());
        this.queue.write('INSERT OR IGNORE INTO bot_plans VALUES (?,?,?,?,?,?)',
          id, digest, randomUUID(), JSON.stringify(plan), clock() + 600_000, hash(this.owner));
        return read();
      });
    }
    if (row.digest !== digest || row.expires <= clock()) deny();
    const { spec, steps } = JSON.parse(row.plan);
    return { chat_id:this.owner, text:[spec.query, ...steps].join('\n'),
      reply_markup:{ inline_keyboard:[[{ text:'Подтвердить', callback_data:'ok/' + row.token }]] } };
  }

  confirm(data) {
    if (typeof data !== 'string' || !/^ok\/[a-f0-9-]{36}$/.test(data)) deny();
    const row = this.queue.db.selectObject('SELECT * FROM bot_plans WHERE token=? AND expires>?', [data.slice(3), this.queue.clock()]);
    if (!row || row.scope !== hash(this.owner)) deny();
    const plan = JSON.parse(row.plan);
    if (plan.confirmation !== hash([plan.spec, plan.steps])) deny();
    this.queue.create(row.id, plan.spec);
    return { chat_id:this.owner, text:'Задание принято · ' + row.id.slice(3, 11) };
  }
}
