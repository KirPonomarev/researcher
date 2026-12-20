import { sha } from '../research-core/storage/primitives.mjs';
import { research, formatReport } from './research.mjs';
import { actions, progress, welcome, welcomeEntities, intervalPicker, periods, asksAboutBot, toolkit } from './guide.mjs';
import { reading, summary, pages } from './reading.mjs';
import { intentOf, refersToReport, reportDetails, withExport } from './intents.mjs';
import { splitVoice, ServiceError } from './transport.mjs';
import { missingPhoto, needPhoto, photoOf } from './photos.mjs';
import { storeSources, searchArchive } from './archive.mjs';

const prompts = {
  check:'Какое утверждение проверить?',
  search:'Какие материалы найти?',
  research:'Какую гипотезу разобрать?',
  chat:'Что обсудим без веб-поиска?',
  archive:'Какие слова найти в архиве источников? Ответьте текстом.',
  watch:'За какой темой следить?',
  stop:'Укажите номер задания из /history.'
};
export const menu = Object.entries({
  restart:'Перезапустить бота',
  check:'Проверить факт', search:'Найти первоисточники', research:'Разобрать гипотезу и возражения',
  chat:'Задать вопрос без веб-поиска', watch:'Выбрать интервал наблюдения',
  watches:'Показать активные темы', history:'Открыть последние отчёты', stop:'Остановить задачу по номеру',
  archive:'Поиск по сохранённым источникам',
  help:'Как пользоваться ботом', forget:'Запросить удаление истории'
}).map(([command,description]) => ({ command, description }));
const help = [
  'Ресерчер',
  'Напишите вопрос или отправьте голосовое. Добавьте вопрос в подпись к фото или PDF до 20 МБ. Для мониторинга ленты укажите /watch 15 и ссылку на RSS или Atom.',
  '/restart — снова показать приветствие\n/archive слова — поиск по сохранённым источникам без вызова модели',
  '/check — проверить утверждение\n/search — найти материалы\n/research — углублённый разбор\n/chat — диалог без поиска',
  '/watch — выбрать интервал наблюдения\n/watches — активные темы\n/history — последние задания\n/stop номер — остановить\n/forget — удалить историю и остановить задачи',
  'Спросите «Как ты устроен?» или пришлите задачу. После сводки можно сказать «Найди научные статьи», «Оспорь вывод», «Покажи источники» или «Как ты это проверил?».',
  '«Полный отчёт» открывает текст и кнопки скачивания PDF и TXT. Можно написать или сказать «Пришли PDF», «Покажи подробнее», «Дальше» или «Сверни».',
  'Текст, аудио, фото и фрагменты PDF обрабатывает DeepSeek. Публичные поисковые термины могут отправляться в научные каталоги. Не передавайте конфиденциальные данные.'
].join('\n\n');
const button = (text, callback_data) => ({ text, callback_data });
const context = report => report && ({ question:report.question, summary:report.summary, claims:report.claims });
const messageKey = (room, message) => 'reply/' + sha(room + '/' + message);
const lastReport = 'reply/latest';
const link = (id, version) => id + ':' + version;
const renderPdf = async report => (await import('./pdf.mjs')).reportPdf(report);
export class Editor {
  constructor({ state, tg, ds, pairingHash, channel, ffmpeg, guest, pdf = renderPdf,collector,canCache=()=>true }) {
    Object.assign(this, { state, tg, ds, pairingHash, channel, ffmpeg, guest, pdf,collector,canCache });
  }

  greet(owner) {
    return this.tg.send(owner,welcome(this.guest),undefined,welcomeEntities);
  }

  async start() {
    const owner = this.state.get('owner');
    if (this.guest) await this.tg.setCommands(owner,menu).catch(() => console.warn('Telegram · меню гостя недоступно'));
    return this.greet(owner);
  }

  async ask(owner, cmd, minutes) {
    const asked = await this.tg.prompt(owner, prompts[cmd] + (minutes ? ' Интервал · ' + minutes + ' мин.' : ''));
    this.state.set(messageKey(owner, asked.message_id), { prompt:cmd, minutes, until:this.state.clock() + 15 * 60_000 });
  }

  async history(cmd, messageId) {
    const s = this.state;
    const owner = s.get('owner');
    const jobs = s.recent(cmd === 'watches').map(job => ({...job, number:'№ ' + s.number(job.id)}));
    const available = [];
    const keyboard = jobs.map(job => {
      const name = (job.result?.question ?? job.spec.query ?? 'Голосовое').slice(0, 34);
      const line = [];
      if (job.result) {
        const key = link(job.id, s.latest(job.id));
        available.push(key);
        line.push(button(name, 'open:' + key));
      }
      if (['ready','running'].includes(job.state)) line.push(button('Стоп · ' + job.number, 'cancel:' + link(job.id,0)));
      if (job.state === 'failed') line.push(button('Повторить · ' + job.number, 'retry:' + link(job.id,0)));
      if (s.db.selectValue("SELECT 1 FROM outbox WHERE job=? AND state='failed'", [job.id])) {
        line.push(button('Доставить', 'redeliver:' + link(job.id,0)));
      }
      return line;
    }).filter(line => line.length);
    const states = { ready:'ожидает', running:'в работе', done:'готово', failed:'ошибка', cancelled:'остановлено' };
    const text = jobs.map(j => j.number + ' · ' + states[j.state] +
      (j.spec.kind === 'watch' ? ' · ' + j.spec.interval / 60_000 + ' мин' : '') + ' · ' +
      (j.result?.question ?? j.spec.query ?? 'Голосовое').slice(0,90)).join('\n') || 'Заданий пока нет.';
    if (messageId) await this.tg.edit(owner,messageId,text,keyboard);
    else messageId = (await this.tg.send(owner,text,keyboard)).message_id;
    s.set(messageKey(owner,messageId),{ list:cmd, available });
  }

  async show(messageId, ref, page) {
    const s = this.state;
    const owner = s.get('owner');
    const job = s.job(ref.id);
    const report = job && s.report(ref.id,ref.version);
    if (!report) return this.tg.send(owner,'Эта версия отчёта недоступна. Проверьте /history.');
    const watching = job.spec.kind === 'watch' && ['ready','running'].includes(job.state);
    const view = reading(report,{ ...ref, watching, page, number:s.number(ref.id) });
    if (!view) return this.tg.send(owner,'Это последняя страница отчёта. Можно написать «Назад» или «Сверни».');
    if (messageId) {
      try { await this.tg.edit(owner,messageId,view.text,view.buttons); }
      catch (error) {
        if (!(error instanceof ServiceError) || !error.permanent) throw error;
        return this.tg.send(owner,'Не удалось обновить сообщение. Откройте отчёт через /history.');
      }
    } else messageId = (await this.tg.send(owner,view.text,view.buttons)).message_id;
    if (s.job(ref.id)) this.remember(messageId,{...ref,page});
  }

  remember(reply,ref,background=false) {
    const s=this.state;
    s.set(messageKey(s.get('owner'),reply),ref);
    // An unsolicited update must not silently change the subject of a conversation.
    if(!background) s.set(lastReport,{id:ref.id,version:ref.version,reply,until:s.clock()+3600_000});
  }

  target(reply) {
    const s=this.state;
    const last=s.get(lastReport);
    if(!reply && (!last || last.until<=s.clock())) return;
    const mid=reply || last.reply;
    const ref=s.get(messageKey(s.get('owner'),mid));
    if(!ref?.id || (!reply && (last.id!==ref.id || last.version!==ref.version))) return;
    return {id:ref.id,version:ref.version,page:ref.page,reply:mid};
  }

  async sendFile(messageId, { id, version }, format, signal) {
    const s = this.state;
    const owner = s.get('owner');
    const report = s.report(id,version);
    if (!report) return this.tg.send(owner,'Эта версия отчёта недоступна. Проверьте /history.');
    if (format === 'txt') return this.tg.document(owner,formatReport(report,true));
    // History can be reopened on another revision or erased while the PDF renders.
    const bytes = await this.pdf(report).catch(() => null);
    if (signal?.aborted || (this.guest && !this.guest.allowed())) return;
    if(messageId!=null) {
      const ref = s.get(messageKey(owner,messageId));
      if (ref?.id !== id || ref.version !== version) return;
    } else if(!s.report(id,version)) return;
    if (!bytes) return this.tg.send(owner,'Не удалось подготовить PDF. Откройте «Полный отчёт» и выберите «Скачать TXT».');
    return this.tg.document(owner,bytes,'pdf');
  }

  hasWatch(query,photo) {
    return this.state.db.selectObjects("SELECT * FROM jobs WHERE priority=0 AND state IN ('ready','running')")
      .some(row => {
        const {spec}=this.state.parseJob(row);
        return spec.query===query && spec.photo?.file===photo?.file;
      });
  }

  // The text and voice paths share the same controls and version checks.
  async command(key,query,target,voiceJob,signal) {
    const s=this.state, owner=s.get('owner');
    const send=(text,buttons)=>this.tg.send(owner,text,buttons);
    const ref=target && this.target(target.reply);
    const output=withExport(query);
    const cmd=intentOf(output.query,ref?.page);
    if(output.format && !['deep','challenge','science'].includes(cmd?.action)) return false;
    if(!cmd) return false;
    signal?.throwIfAborted();
    const {action}=cmd;
    if(action==='info') await send(cmd.text);
    else if(action==='archive') await send(searchArchive(s,cmd.query));
    else if(action==='history' || action==='watches') await this.history(action);
    else if(action==='stop') {
      const id=s.resolveNumber(cmd.number);
      const job=id && s.job(id);
      if(job && ['ready','running'].includes(job.state)) await this.control(job,'cancel');
      else await send('Такого активного задания нет. Проверьте /watches или /history.');
    } else {
      const bound=ref && ref.id===target.id && ref.version===target.version;
      const prior=bound && s.report(ref.id,ref.version);
      const original=prior && (prior.request || prior.question);
      const photo=prior && s.job(ref.id)?.spec.photo;
      if(action==='watch' && (cmd.topic || prior)) {
        const topic=cmd.topic || original;
        const attachment=cmd.topic?undefined:photo;
        if(this.hasWatch(topic,attachment)) await send('За этой темой уже ведётся наблюдение. См. /watches.');
        else if(cmd.minutes) {
          await this.enqueue(key,{kind:'watch',query:topic,minutes:cmd.minutes,photo:attachment},
            cmd.topic?undefined:prior,voiceJob);
        } else {
          const picker=intervalPicker(cmd.topic?'':':'+link(ref.id,ref.version));
          const message=await send(topic.slice(0,200)+'\n\n'+picker.text,picker.buttons);
          s.set(messageKey(owner,message.message_id),cmd.topic
            ? {watchTopic:cmd.topic,until:s.clock()+900_000}
            : {id:ref.id,version:ref.version,page:0});
        }
      } else if(!prior && action==='next') {
        await send(toolkit(this.collector));
      } else if(!prior) {
        await send(action==='watch'?'За чем следить? Укажите тему или ссылку и интервал, например «Следи за открытием музея каждые 15 минут».':
          'Выберите материал в /history или ответьте на нужную сводку. Можно также прислать новую тему для проверки.');
      } else if(action==='file') await this.sendFile(ref.reply,ref,cmd.file,signal);
      else if(action==='page') {
        if(target.explicit) await this.show(ref.reply,ref,cmd.page);
        else await this.show(undefined,{id:ref.id,version:ref.version},cmd.page);
      } else if(['sources','trace','next'].includes(action)) {
        const message=await send(reportDetails(prior,action,s.number(ref.id)));
        if(s.job(ref.id)) this.remember(message.message_id,{id:ref.id,version:ref.version,page:0});
      } else if(['deep','challenge','science'].includes(action)) {
        await this.enqueue(key,{kind:action==='challenge'?'challenge':'deep',query:original,
          prior:context(prior),photo,scientific:action==='science',format:output.format},undefined,voiceJob);
      }
    }
    return true;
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
        await this.greet(chat.id);
      }
      return;
    }
    const fromChannel = !!update.channel_post && chat.type === 'channel' && chat.id === this.channel;
    if (!(personal && chat.id === owner) && !fromChannel) return;
    const key = sha([chat.id, message.message_id, update.update_id].join('/')).slice(0,20);
    const send = (body, buttons) => this.tg.send(owner, body, buttons);
    if (cb) {
      await this.tg.ack(cb.id).catch(() => {});
      const mid = message.message_id;
      const ref = mid && s.get(messageKey(owner,mid));
      const ask = /^ask:(check|research|search|watch)$/.exec(cb.data);
      if (ask) {
        if (ask[1] !== 'watch') return this.ask(owner,ask[1]);
        const picker = intervalPicker();
        return send(picker.text,picker.buttons);
      }
      if (ref?.list && cb.data === 'back:' + ref.list) return this.history(ref.list,mid);
      const period = /^period:(5|10|15|30)(?::([a-f0-9]{20}):(\d{1,9}))?$/.exec(cb.data);
      if (period && !period[2]) {
        if(!ref?.watchTopic) return this.ask(owner,'watch',Number(period[1]));
        if(ref.until<s.clock()) return send('Выберите тему наблюдения ещё раз.');
        if(this.hasWatch(ref.watchTopic)) return send('За этой темой уже ведётся наблюдение. См. /watches.');
        return this.enqueue(key,{kind:'watch',query:ref.watchTopic,minutes:Number(period[1])});
      }
      const nav = /^read:([a-f0-9]{20}):(\d{1,9}):(\d{1,7})$/.exec(cb.data);
      if (nav) {
        if (ref?.id !== nav[1] || ref.version !== Number(nav[2])) return send('Этот отчёт недоступен. Проверьте /history.');
        return this.show(mid,ref,Number(nav[3]));
      }
      const match = period ?? /^(open|report|txt|pdf|deep|challenge|watch|cancel|retry|redeliver):([a-f0-9]{20}):(\d{1,9})$/.exec(cb.data);
      if (!match) return;
      const [, action, id, revision] = match;
      const version = Number(revision);
      const job = s.job(id);
      if (!job) return send('Задание недоступно.');
      if (['cancel','retry','redeliver'].includes(action)) return this.control(job, action);
      const bound = ref?.id === id && ref.version === version;
      if (action === 'open') {
        if (!ref?.available?.includes(link(id,version))) return;
        return this.show(mid,{id,version,list:ref.list},0);
      }
      // Older reports and history lists used the same callback for downloading TXT.
      if (action === 'report') return this.show(bound ? mid : undefined,{id,version},1);
      if (!bound) return send('Этот отчёт недоступен. Проверьте /history.');
      if (action === 'txt' || action === 'pdf') return this.sendFile(mid,ref,action);
      const prior = s.report(id,version);
      if (!prior) return send('Эта версия отчёта недоступна.');
      const original=prior.request || prior.question;
      if (action === 'watch' || period) {
        if (this.hasWatch(original,job.spec.photo)) return send('За этой темой уже ведётся наблюдение. См. /watches.');
        if (!period) {
          const picker = intervalPicker(':' + link(id,version));
          picker.buttons.push([button('К сводке','read:' + link(id,version) + ':0')]);
          return this.tg.edit(owner,mid,picker.text,picker.buttons);
        }
        await this.enqueue(key,{ kind:'watch', query:original, minutes:Number(period[1]), photo:job.spec.photo },prior);
        return this.show(mid,ref,0);
      }
      return this.enqueue(key, { kind:action, query:original, prior:context(prior), photo:job.spec.photo });
    }
    const attached = photoOf(message);
    if (message.document && !attached) {
      if (personal) return send('Пришлите PDF, JPEG, PNG, GIF или WebP до 20 МБ.');
      return;
    }
    const input = attached ? message.caption?.trim() ?? '' : text;
    const parts = input.match(/^\/([a-z]+)(?:@[\w]+)?(?:\s+([\s\S]*))?$/i);
    const reply = message.reply_to_message?.message_id;
    const prev = personal && reply && s.get(messageKey(owner, reply));
    const cmd = parts?.[1].toLowerCase() ?? prev?.prompt;
    let query = (parts ? parts[2] ?? '' : input).trim();
    if (fromChannel && !['check','research','search'].includes(cmd)) return;
    if (attached && cmd && !['chat','search','research','check','watch'].includes(cmd)) return send(help);
    if (cmd === 'restart') return this.greet(owner);
    if (!parts && prev?.until && s.clock() > prev.until) return send(prev.photo?.pdf
      ? 'Пришлите PDF с вопросом ещё раз.' : prev.photo || prev.photoQuery
        ? 'Пришлите снимок с вопросом ещё раз.' : 'Выберите команду в меню ещё раз.');
    const replied = message.reply_to_message;
    const inChat = personal && replied && replied.chat?.id === owner && replied.from?.id === owner;
    const pending = personal && s.get('reply/pending-photo');
    let photo = attached ?? (inChat ? photoOf(replied) : undefined);
    if (!photo && prev?.photo && s.clock() <= prev.until) photo = prev.photo;
    if (!photo && prev?.id && !parts) photo = s.job(prev.id)?.spec.photo;
    if (!photo && !reply && pending?.until > s.clock() && !pending.photo.pdf && missingPhoto(query)) photo = pending.photo;
    if (photo?.error) return send(photo.error);
    if (attached && !attached.pdf && !query && prev?.photoQuery) query = prev.photoQuery;
    if (photo && !query && !message.voice) {
      if (message.media_group_id || !personal) return;
      const request = await this.tg.prompt(owner,photo.pdf?'Что проверить в этом PDF? Фрагменты документа будут переданы в DeepSeek.':
        'Что проверить на фото? Например, «Найди первоисточник». Снимок будет передан в DeepSeek.');
      const ref = { photo, prompt:cmd, until:s.clock()+5*60_000 };
      s.set(messageKey(owner,request.message_id),ref);
      s.set('reply/pending-photo',ref);
      return;
    }
    if (personal && Object.hasOwn(prompts,cmd) && !query && !message.voice) {
      // Bind the mode to a reply, never to the next unrelated message.
      if (cmd === 'watch') {
        const picker = intervalPicker();
        return send(picker.text,picker.buttons);
      }
      return this.ask(owner,cmd);
    }
    if (cmd === 'start') return this.start();
    if (cmd === 'help') return send(help + (this.guest ? '\n\nДоступ до ' + this.guest.deadline : ''));
    if (cmd === 'archive') return send(searchArchive(s,query));
    if (cmd === 'forget') {
      if (query !== 'ПОДТВЕРЖДАЮ') return send('Удалить задания, подписки и отчёты с VPS? Отправьте /forget ПОДТВЕРЖДАЮ. В Telegram сообщения сохранятся.');
      this.active?.controller.abort();
      s.erase();
      return send('Локальные задания и история удалены.');
    }
    if (cmd === 'history' || cmd === 'watches') return this.history(cmd);
    if (cmd === 'stop') {
      const id = s.resolveNumber(query);
      if (!id) return send('Укажите номер задания из /history.');
      return this.control(s.job(id), 'cancel');
    }
    if (cmd && !['chat','search','research','check','watch'].includes(cmd)) return send(help);
    if (!query && !message.voice) return send('Добавьте вопрос после команды или пришлите голосовое.');
    if (message.voice?.file_size > 20 * 1024 * 1024) return send('Файл больше 20 МБ. Пришлите запись частями.');
    const natural=personal && !cmd && !attached && !prev?.photo && (!photo || prev?.id);
    const current=natural && this.target(reply);
    const reference=current ? {...current,explicit:!!reply} : undefined;
    if(natural && query && !message.voice && await this.command(key,query,reference)) return;
    if (!photo && !message.voice && missingPhoto(query)) {
      if (!personal) return send('Добавьте снимок к команде в канале.');
      const request = await this.tg.prompt(owner,needPhoto);
      s.set(messageKey(owner,request.message_id),{ photoQuery:query, prompt:cmd, until:s.clock()+15*60_000 });
      return;
    }
    const related = prev?.id ? prev : reference && refersToReport(query) ? reference : undefined;
    const prior = related && context(s.report(related.id,related.version));
    const voice = message.voice && { file:message.voice.file_id, seconds:message.voice.duration };
    const watch = parts && cmd === 'watch' && /^(5|10|15|30)\s+(?:мин(?:ут)?\s+)?(.+)$/is.exec(query);
    if (parts && cmd === 'watch' && !watch && /^\d+\s+мин(ут)?\s+/i.test(query)) return send('Выберите 5, 10, 15 или 30 минут через /watch.');
    const minutes = watch ? Number(watch[1]) : !parts ? prev?.minutes : undefined;
    const target = !parts && voice && prev?.id ? { reply, id:prev.id,version:prev.version,explicit:true } : undefined;
    await this.enqueue(key, { kind:cmd === 'research' ? 'deep' : cmd ?? 'auto',
      query:watch ? watch[2] : query || undefined, voice, photo, prior, minutes, target,
      recent:natural && !target ? reference : undefined });
    if (pending) s.set('reply/pending-photo',null);
  }

  async enqueue(id, task, baseline, voiceJob) {
    const existing = !voiceJob && this.state.job(id);
    if (existing) {
      if (!existing.spec.target) this.guest?.record(id,existing.spec,existing.created);
      return;
    }
    if (this.guest && !this.guest.allowed()) return;
    const { minutes = 30, ...input } = task;
    if (input.kind === 'watch' && !periods.includes(minutes)) return;
    const spec = { version:1, profile:'open', ...input, interval:task.kind === 'watch' ? minutes*60_000 : 0 };
    if(voiceJob) {
      if(!this.state.routeVoice(voiceJob,spec,baseline,progress(this.state.number(id),spec))) return;
    } else if (baseline) this.state.follow(id,spec,baseline);
    else this.state.create(id, spec);
    if (spec.target) return;
    this.guest?.record(id,spec,this.state.clock());
    if (!spec.photo && !spec.voice && (spec.kind === 'auto' || spec.kind === 'chat') && asksAboutBot(spec.query)) return;
    if(!voiceJob) await this.acknowledge(id,spec);
  }

  async acknowledge(id,spec) {
    await this.tg.send(this.state.get('owner'), progress(this.state.number(id),spec),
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
      if (spec.version !== 1 || spec.profile !== 'open' || !Object.hasOwn(actions, spec.kind)) {
        throw new ServiceError('Задание', 'профиль недоступен', true);
      }
      const checkpoint = this.state.checkpoint(job, signal);
      const memo = (name,run) => {
        if (this.guest && !this.guest.allowed()) controller.abort();
        return checkpoint(name,run);
      };
      const following = spec.kind === 'watch' && job.result;
      let prior=spec.prior;
      let query = spec.voice && following ? (job.result.request || job.result.question) : spec.query;
      if (spec.voice && !following) {
        const audio = await this.tg.download(spec.voice.file, signal);
        const parts = [];
        for await (const chunk of splitVoice(audio, spec.voice.seconds, signal, this.ffmpeg)) {
          parts.push(await memo('asr/' + parts.length, () => this.ds.asr(chunk, signal)));
        }
        query = parts.join(' ');
        if (this.guest && (query.match(/https?:\/\//ig)?.length ?? 0)>10) throw new ServiceError('Запрос','разделите подборку на сообщения до 10 ссылок',true);
        const reference=spec.target || spec.recent;
        if(spec.kind==='auto' && (!spec.photo || spec.target) && await this.command(job.id,query,reference,job,signal)) {
          // A routed investigation already owns the same number in the ready state.
          if(this.state.owns('jobs',job)) this.state.finishReading(job);
          return;
        }
        if(!prior && reference && refersToReport(query)) prior=context(this.state.report(reference.id,reference.version));
        if (spec.target) {
          this.guest?.record(job.id,spec,job.created);
          // A voice reply can be a file or navigation command. Announce it
          // only once the transcript has identified a new question.
          await memo('ack',async () => {
            await this.acknowledge(job.id,spec);
            return true;
          });
        }
      }
      // Check the final text as well as incoming messages. A voice transcript
      // or a follow-up based on a report may also include arbitrary URLs.
      if (this.guest && (query.match(/https?:\/\//ig)?.length ?? 0) > 10) {
        throw new ServiceError('Запрос', 'разделите подборку на сообщения до 10 ссылок', true);
      }
      if (!spec.photo && missingPhoto(query)) {
        this.state.finishReading(job);
        this.state.notify(job.id,'missing-photo','Пришлите фото с вопросом в подписи или ответьте голосовым на сам снимок.');
        return;
      }
      const watch = spec.kind === 'watch';
      // Reuse a watch's visual leads; never repeatedly send a private photo on a timer.
      const pdf = spec.photo?.pdf && await memo('pdf-document',async ()=>{
        if(!this.collector) throw new ServiceError('PDF','обработчик недоступен',true);
        const bytes=await this.tg.download(spec.photo.file,signal);
        const result=await this.collector.extract(bytes,'pdf',signal).catch(()=>null);
        if(!result?.content) throw new ServiceError('PDF','текст недоступен, проверьте файл',true);
        return {...result,digest:sha(bytes)};
      });
      const visual = spec.photo && !spec.photo.pdf && (following?.visual ?? await memo('visual',async () => {
        const bytes = await this.tg.download(spec.photo.file,signal);
        signal.throwIfAborted();
        const [view,ocr]=await Promise.all([this.ds.inspect(query,bytes,signal,spec.kind !== 'chat'),
          this.collector?.extract(bytes,'image',signal).catch(()=>null)]);
        if(ocr?.content) view.text='OCR (проверить) · '+ocr.content.slice(0,700)+'\n'+view.text;
        return view;
      }));
      const output=watch || spec.kind==='chat' ? {query} : withExport(query);
      const report = await research({ query:output.query, visual, kind:spec.kind, prior,
        hasReport:!!(spec.target || spec.recent),scientific:spec.scientific, previous:job.result, ds:this.ds,
        pdf,collector:this.collector,archive:docs=>{
          if(!signal.aborted && this.state.owns('jobs',job) && this.canCache()) {
            try { storeSources(this.state,docs,this.guest?80:350); }
            catch { console.warn('Архив источников временно недоступен'); }
          }
        },
        signal, memo, day:new Date(this.state.clock()).toISOString().slice(0,10) });
      if (this.guest && !this.guest.allowed()) controller.abort();
      signal.throwIfAborted();
      if(report.read) {
        const ref=spec.target || spec.recent;
        const saved=ref && this.state.report(ref.id,ref.version);
        const text=saved ? reportDetails(saved,report.read,this.state.number(ref.id))
          : 'Выберите нужную сводку в /history и ответьте на неё.';
        return this.state.finishReading(job,pages(text));
      }
      if (report.info) return this.state.finishReading(job,pages(report.info));
      if(output.format || spec.format) report.requestedFile=output.format || spec.format;
      const quiet = watch && job.result && !report.changed;
      const result = quiet ? { ...job.result, signature:report.partial ? job.result.signature : report.signature } : report;
      this.state.finish(job, { result, again:watch,
        reply:quiet ? null : summary(report), note:quiet ? 'Без изменений' : 'Сводка готова' });
    } catch (error) {
      if (signal.aborted) return;
      this.state.failed('jobs', job, error.permanent, error.delay);
      if (this.state.job(job.id)?.state === 'failed') {
        this.state.clearSteps(job.id, job.cursor);
        this.state.notify(job.id, 'error-' + job.token, 'Не удалось завершить запрос № ' + this.state.number(job.id) +
          '. ' + (error instanceof ServiceError ? error.message : 'Внутренняя ошибка.') + ' Проверьте /history.');
      }
    } finally { clearInterval(timer); this.active = null; }
  }

  deliver() {
    return this.state.deliver(async ({ id, job, body }) => {
      const owner = this.state.get('owner');
      const file = /:export-(\d+)-(pdf|txt)$/.exec(id);
      if (file) return this.sendFile(undefined,{id:job,version:Number(file[1])},file[2]);
      const version = Number(id.split(':')[1]);
      if (!Number.isInteger(version)) { await this.tg.send(owner, body); return; }
      const report = this.state.report(job, version);
      if (!report || !owner) throw new ServiceError('Отчёт', 'нет доступа', true);
      const watching = this.state.job(job).spec.kind === 'watch';
      const view = reading(report,{ id:job,version,watching,number:this.state.number(job) });
      const sent = await this.tg.send(owner,view.text,view.buttons);
      if (this.state.job(job)) this.remember(sent.message_id,{ id:job, version,page:0 },watching && version>0);
    });
  }
}
