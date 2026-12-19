import { sha } from '../scripts/workspace-primitives.mjs';
import { research, formatReport } from './research.mjs';
import { splitVoice, ServiceError } from './transport.mjs';

const commands = {
  auto:'Запрос',
  check:'Проверить факт', research:'Исследовать', search:'Найти материалы', chat:'Обсудить без поиска',
  watch:'Следить за темой', deep:'Углубить', challenge:'Оспорить'
};
const prompts = {
  check:'Какое утверждение проверить?',
  search:'Какие материалы найти?',
  research:'Какую гипотезу разобрать?',
  chat:'Что обсудим без веб-поиска?',
  watch:'За какой темой следить? После ответа я буду проверять её каждые 30 минут до остановки. На каждую проверку расходуется баланс DeepSeek.',
  stop:'Укажите номер задания из /history.'
};
export const menu = Object.entries({
  check:'Проверить факт', search:'Найти первоисточники', research:'Разобрать гипотезу и возражения',
  chat:'Задать вопрос без веб-поиска', watch:'Следить за темой каждые 30 минут',
  watches:'Показать активные темы', history:'Открыть последние отчёты', stop:'Остановить задачу по номеру',
  help:'Как пользоваться ботом', forget:'Запросить удаление истории'
}).map(([command,description]) => ({ command, description }));
const help = [
  'Ресерчер',
  'Напишите вопрос или отправьте голосовое. Чтобы выбрать режим, откройте меню и ответьте на мой вопрос.',
  '/check — проверить утверждение\n/search — найти материалы\n/research — углублённый разбор\n/chat — диалог без поиска',
  '/watch — следить каждые 30 минут\n/watches — активные темы\n/history — последние задания\n/stop номер — остановить\n/forget — удалить историю и остановить задачи',
  'Для продолжения ответьте на сводку. Текст, аудио и запросы отправляются в DeepSeek. Не передавайте конфиденциальные данные.'
].join('\n\n');
const button = (text, callback_data) => ({ text, callback_data });
const choices = [[button('Проверить факт','ask:check'),button('Исследовать','ask:research')],
  [button('Найти источники','ask:search'),button('Следить за темой','ask:watch')]];
const context = report => report && ({ question:report.question, summary:report.summary, claims:report.claims });
const messageKey = (room, message) => 'reply/' + sha(room + '/' + message);
const link = (id, version) => id + ':' + version;
const rows = (id, version, watching) => {
  const key = link(id, version);
  return [[button('Углубить', 'deep:' + key), button('Оспорить', 'challenge:' + key)],
    [button('Полный отчёт', 'report:' + key),
      watching ? button('Остановить', 'cancel:' + key) : button('Следить · 30 мин', 'watch:' + key)]];
};

export class Editor {
  constructor({ state, tg, ds, pairingHash, channel, ffmpeg, guest }) {
    Object.assign(this, { state, tg, ds, pairingHash, channel, ffmpeg, guest });
  }

  async ask(owner, cmd) {
    const asked = await this.tg.prompt(owner, prompts[cmd]);
    this.state.set(messageKey(owner, asked.message_id), { prompt:cmd, until:this.state.clock() + 15 * 60_000 });
  }

  async accept(update) {
    const s = this.state;
    const cb = update.callback_query;
    const message = cb?.message ?? update.message ?? update.channel_post;
    const chat = message?.chat;
    if (!chat || !Number.isSafeInteger(update.update_id)) return;
    const owner = s.get('owner');
    const personal = chat.type === 'private' && chat.id === (cb ?? message).from?.id && Number.isSafeInteger(chat.id);
    const text = message.text?.trim() ?? '';
    if (!owner) {
      if (this.guest) return;
      if (!cb && personal && /^\/start [a-f0-9]{48}$/.test(text) && sha(text.slice(7)) === this.pairingHash) {
        s.set('owner', chat.id);
        await this.tg.setCommands(chat.id, menu).catch(() => console.warn('Telegram · меню недоступно'));
        await this.tg.send(chat.id, help);
      }
      return;
    }
    const fromChannel = !!update.channel_post && chat.type === 'channel' && chat.id === this.channel;
    if (!(personal && chat.id === owner) && !fromChannel) return;
    const key = sha([chat.id, message.message_id, update.update_id].join('/')).slice(0,20);
    const send = (body, buttons) => this.tg.send(owner, body, buttons);
    if (cb) {
      await this.tg.ack(cb.id).catch(() => {});
      const ask = /^ask:(check|research|search|watch)$/.exec(cb.data);
      if (ask) return this.ask(owner,ask[1]);
      const match = /^(report|deep|challenge|watch|cancel|retry|redeliver):([a-f0-9]{20}):(\d{1,9})$/.exec(cb.data);
      if (!match) return;
      const [, action, id, revision] = match;
      const job = s.job(id);
      if (!job) return send('Задание недоступно.');
      if (['cancel','retry','redeliver'].includes(action)) return this.control(job, action);
      const prior = s.report(id, Number(revision));
      if (!prior) return send('Эта версия отчёта недоступна.');
      if (action === 'report') return this.tg.document(owner, formatReport(prior, true));
      const next = key;
      if (action === 'watch') {
        const existing = s.db.selectObjects("SELECT * FROM jobs WHERE priority=0 AND state IN ('ready','running')")
          .some(row => s.parseJob(row).spec.query === prior.question);
        if (existing) return send('За этой темой уже ведётся наблюдение. См. /watches.');
      }
      return this.enqueue(next, { kind:action, query:prior.question, prior:context(prior) });
    }
    const parts = text.match(/^\/([a-z]+)(?:@[\w]+)?(?:\s+([\s\S]*))?$/i);
    const reply = message.reply_to_message?.message_id;
    const prev = personal && reply && s.get(messageKey(owner, reply));
    const cmd = parts?.[1].toLowerCase() ?? prev?.prompt;
    const query = (parts ? parts[2] ?? '' : text).trim();
    if (fromChannel && !['check','research','search'].includes(cmd)) return;
    if (!parts && prev?.prompt && s.clock() > prev.until) return send('Выберите команду в меню ещё раз.');
    if (personal && Object.hasOwn(prompts,cmd) && !query && !message.voice) {
      // Bind the mode to a reply, never to the next unrelated message.
      return this.ask(owner,cmd);
    }
    if (cmd === 'start' && this.guest) {
      await this.tg.setCommands(owner,menu).catch(() => console.warn('Telegram · меню гостя недоступно'));
      return send(['Ресерчер', 'Редакционная исследовательская система', '',
        'Задайте вопрос текстом или голосом. Я найду источники, сопоставлю факты и отмечу, что пока не удалось проверить.',
        '', 'Доступ на 7 дней, до ' + this.guest.deadline + '.',
        'Запросы и аудио обрабатывает DeepSeek. Не отправляйте конфиденциальные данные.',
        'Владелец видит имя и статистику использования. Удалить историю на сервере можно через /forget.'].join('\n'),choices);
    }
    if (cmd === 'start' || cmd === 'help') return send(help + (this.guest ? '\n\nДоступ до ' + this.guest.deadline : ''),choices);
    if (cmd === 'forget') {
      if (query !== 'ПОДТВЕРЖДАЮ') return send('Удалить задания, подписки и отчёты с VPS? Отправьте /forget ПОДТВЕРЖДАЮ. В Telegram сообщения сохранятся.');
      this.active?.controller.abort();
      s.erase();
      return send('Локальные задания и история удалены.');
    }
    if (cmd === 'history' || cmd === 'watches') {
      const jobs = s.recent(cmd === 'watches');
      if (!jobs.length) return send('Заданий пока нет.');
      const keyboard = jobs.map(job => {
        const name = (job.result?.question ?? job.spec.query ?? 'Голосовое').slice(0, 34);
        const line = [];
        if (job.result) line.push(button(name, 'report:' + link(job.id, s.latest(job.id))));
        if (['ready','running'].includes(job.state)) line.push(button('Стоп · ' + job.id.slice(0,6), 'cancel:' + link(job.id,0)));
        if (job.state === 'failed') line.push(button('Повторить · ' + job.id.slice(0,6), 'retry:' + link(job.id,0)));
        if (s.db.selectValue("SELECT 1 FROM outbox WHERE job=? AND state='failed'", [job.id])) {
          line.push(button('Доставить', 'redeliver:' + link(job.id,0)));
        }
        return line;
      }).filter(line => line.length);
      const states = { ready:'ожидает', running:'в работе', done:'готово', failed:'ошибка', cancelled:'остановлено' };
      return send(jobs.map(j => j.id.slice(0,6) + ' · ' + states[j.state] + ' · ' +
        (j.result?.question ?? j.spec.query ?? 'Голосовое').slice(0,90)).join('\n'), keyboard);
    }
    if (cmd === 'stop') {
      const ids = /^[a-f0-9]{6,20}$/i.test(query) ? s.db.selectObjects('SELECT id FROM jobs WHERE id LIKE ?', [query + '%']) : [];
      if (ids.length !== 1) return send('Укажите номер задания из /history.');
      return this.control(s.job(ids[0].id), 'cancel');
    }
    if (cmd && !['chat','search','research','check','watch'].includes(cmd)) return send(help);
    if (!query && !message.voice) return send('Добавьте вопрос после команды или пришлите голосовое.');
    if (message.voice?.file_size > 20 * 1024 * 1024) return send('Файл больше 20 МБ. Пришлите запись частями.');
    const prior = prev?.id && context(s.report(prev.id, prev.version));
    const voice = message.voice && { file:message.voice.file_id, seconds:message.voice.duration };
    return this.enqueue(key, { kind:cmd === 'research' ? 'deep' : cmd ?? 'auto', query:query || undefined, voice, prior });
  }

  async enqueue(id, task) {
    const existing = this.state.job(id);
    if (existing) {
      this.guest?.record(id,existing.spec,existing.created);
      return;
    }
    if (this.guest && !this.guest.allowed()) return;
    const spec = { version:1, profile:'open', ...task, interval:task.kind === 'watch' ? 1800000 : 0 };
    this.state.create(id, spec);
    this.guest?.record(id,spec,this.state.clock());
    await this.tg.send(this.state.get('owner'), '№ ' + id.slice(0,6) + ' · ' + commands[task.kind] +
      (task.kind === 'watch' ? ' · каждые 30 минут до остановки' : ' · принято'),
      [[button('Остановить', 'cancel:' + link(id,0))]]);
  }

  async control(job, action) {
    let notice;
    try {
      this.state.control(job.id, action, job.cursor);
      if (action === 'cancel') {
        if (this.active?.id === job.id) this.active.controller.abort();
        this.state.clearSteps(job.id, job.cursor);
      }
      notice = action === 'cancel' ? 'Задание остановлено.' : 'Повтор запланирован.';
    } catch { notice = 'Задание уже завершено или его состояние изменилось.'; }
    await this.tg.send(this.state.get('owner'), notice);
  }

  async work(parentSignal) {
    if (this.active) return;
    const job = this.state.claim('jobs');
    if (!job) return;
    const controller = new AbortController();
    const signal = parentSignal ? AbortSignal.any([parentSignal,controller.signal]) : controller.signal;
    this.active = { id:job.id, controller };
    const timer = setInterval(() => {
      if (!this.state.renew(job)) controller.abort();
    }, 30_000);
    try {
      const { spec } = job;
      if (spec.version !== 1 || spec.profile !== 'open' || !Object.hasOwn(commands, spec.kind)) {
        throw new ServiceError('Задание', 'профиль недоступен', true);
      }
      const checkpoint = this.state.checkpoint(job, signal);
      const memo = (name,run) => {
        if (this.guest && !this.guest.allowed()) controller.abort();
        return checkpoint(name,run);
      };
      let query = spec.query;
      if (spec.voice) {
        const audio = await this.tg.download(spec.voice.file, signal);
        const parts = [];
        for await (const chunk of splitVoice(audio, spec.voice.seconds, signal, this.ffmpeg)) {
          parts.push(await memo('asr/' + parts.length, () => this.ds.asr(chunk, signal)));
        }
        query = parts.join(' ');
      }
      // Check the final text as well as incoming messages. A voice transcript
      // or a follow-up based on a report may also include arbitrary URLs.
      if (this.guest && (query.match(/https?:\/\//ig)?.length ?? 0) > 10) {
        throw new ServiceError('Запрос', 'разделите подборку на сообщения до 10 ссылок', true);
      }
      const watch = spec.kind === 'watch';
      const report = await research({ query, kind:spec.kind, prior:spec.prior, previous:job.result, ds:this.ds,
        signal, memo, day:new Date(this.state.clock()).toISOString().slice(0,10) });
      if (this.guest && !this.guest.allowed()) controller.abort();
      signal.throwIfAborted();
      const quiet = watch && job.result && !report.changed;
      const result = quiet ? { ...job.result, signature:report.signature } : report;
      const notice = !watch && report.suggestWatch ? '\n\nДля регулярной проверки нажмите «Следить · 30 мин».' : '';
      this.state.finish(job, { result, again:watch,
        reply:quiet ? null : formatReport(report) + notice, note:quiet ? 'Без изменений' : 'Сводка готова' });
    } catch (error) {
      if (signal.aborted) return;
      this.state.failed('jobs', job, error.permanent, error.delay);
      if (this.state.job(job.id)?.state === 'failed') {
        this.state.clearSteps(job.id, job.cursor);
        this.state.notify(job.id, 'error-' + job.token, 'Не удалось завершить задание ' + job.id.slice(0,6) +
          '. ' + (error instanceof ServiceError ? error.message : 'Внутренняя ошибка.') + ' Проверьте /history.');
      }
    } finally { clearInterval(timer); this.active = null; }
  }

  deliver() {
    return this.state.deliver(async ({ id, job, body }) => {
      const owner = this.state.get('owner');
      const version = Number(id.split(':')[1]);
      if (!Number.isInteger(version)) { await this.tg.send(owner, body); return; }
      const report = this.state.report(job, version);
      if (!report || !owner) throw new ServiceError('Отчёт', 'нет доступа', true);
      const buttons = rows(job, version, this.state.job(job).spec.kind === 'watch');
      const summary = body.length <= 4000 ? body : body.slice(0,3500).replace(/[\uD800-\uDBFF]$/, '') +
        '\n\nПродолжение доступно по кнопке «Полный отчёт».';
      const sent = await this.tg.send(owner, summary, buttons);
      if (this.state.job(job)) this.state.set(messageKey(owner, sent.message_id), { id:job, version });
    });
  }
}
