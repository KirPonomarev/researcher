import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha } from '../scripts/workspace-primitives.mjs';
import { Editor } from '../bot/editor.mjs';
import { formatReport } from '../bot/research.mjs';
import { BotState, box } from '../bot/state.mjs';
import { telegram, deepseek, splitVoice, ServiceError } from '../bot/transport.mjs';
import { pollBatch } from '../bot/poll.mjs';

const key = Buffer.alloc(32, 54);
const sample = 'В начале месяца открылся выставочный зал.';
const updated = 'Выставочный зал переехал в другое здание.';
const code = 'a'.repeat(48);

test('Первичная настройка в отдельном HOME · проверка токенов, права и запуск без живой сети', t => {
  const home = mkdtempSync(join(tmpdir(), 'editor-setup-'));
  t.after(() => rmSync(home,{ recursive:true, force:true }));
  const boot = `
    globalThis.fetch = async (input, options) => {
      const path = new URL(input).pathname;
      if (path.endsWith('/getMe')) return Response.json({ ok:true,result:{ is_bot:true,id:123,username:'example_fixture_bot' } });
      if (path.endsWith('/getWebhookInfo')) return Response.json({ ok:true,result:{ url:'' } });
      if (path === '/user/balance') return Response.json({ is_available:true });
      if (path.endsWith('/getUpdates')) {
        process.kill(process.pid,'SIGTERM');
        return new Promise((resolve,reject) => options.signal.addEventListener('abort', reject));
      }
      throw new Error('unexpected network request');
    };
    await import('./bot/main.mjs');
  `;
  const invoke = args => spawnSync(process.execPath, ['--input-type=module','-e',boot,'test',...args], {
    env:{ ...process.env, HOME:home }, encoding:'utf8', timeout:10_000,
    input:'123:' + 'T'.repeat(35) + '\n' + 'K'.repeat(38) + '\n\n'
  });
  const setup = invoke(['setup']);
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(setup.stdout, /https:\/\/t.me\/example_fixture_bot\?start=[a-f0-9]{48}/);
  assert.doesNotMatch(setup.stdout + setup.stderr, /T{12}|K{12}/);
  const credentials = join(home,'.config/researcher-bot/credentials.json');
  assert.equal(statSync(credentials).mode & 0o777, 0o600);
  const started = invoke([]);
  assert.equal(started.status,0,started.stderr);
  assert.match(started.stdout,/обработчик запущен/);
});
const chat = { id:123, type:'private' };
function message(text, id = 1, props = {}) {
  return { update_id:id, message:{ text, message_id:id, from:{ id:123 }, chat, ...props } };
}
function callback(data, id = 99) {
  return { update_id:id, callback_query:{ data, id:String(id), from:{ id:123 }, message:{ chat } } };
}

function fixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'editor-test-'));
  const file = join(directory, 'test.sqlite');
  let now = 1_800_000_000_000;
  const sent = [], calls = [], docs = [];
  let counter = 700;
  const tg = {
    async setCommands(owner, commands) {
      assert.equal(owner,123);
      this.menu = commands;
    },
    async prompt(owner, body) { return this.send(owner, body); },
    async send(owner, body, buttons) {
      assert.equal(owner, 123);
      sent.push({ body, buttons, id:++counter });
      return { message_id:counter };
    },
    async ack() {},
    async download() { return Buffer.from('audio'); },
    async document(owner, report) { assert.equal(owner, 123); docs.push(report); }
  };
  const page = { title:'Сообщение', url:'https://example.org/article?utm_medium=feed', content:sample };
  const ds = {
    async asr(b) { assert.equal(b.toString(),'audio'); return 'Голосовой вопрос'; },
    async search() { return [page, { ...page, url:'https://example.com/copy' }]; },
    async reason(task, input) {
      calls.push({ task, input });
      if (task.includes('план проверки')) return { question:input.query, queries:['проверить'], mode:options.mode };
      if (task.includes('без поиска') || task.includes('веб-проверки')) return { answer:'Диалог' };
      if (task.includes('notes')) return { notes:['Ограничение'] };
      return { summary:'Предварительная оценка', gaps:['Вопрос'], changed:true, delta:'Новое событие',
        claims:[{ id:1, quote:options.forged ? 'Придуманная цитата про выставку' : page.content, claim:'Факт' }] };
    }
  };
  function open() {
    const state = new BotState(file, key, () => now);
    return new Editor({ state, tg, ds, pairingHash:sha(code), channel:-500 });
  }
  let bot = open();
  if (!options.unpaired) bot.state.set('owner',123);
  t.after(() => { bot.state.db.close(); rmSync(directory,{ recursive:true, force:true }); });
  return { bot, sent, calls, page, docs, file, advance(ms) { now += ms; },
    restart() { bot.state.db.close(); return bot = open(); } };
}

test('Привязка владельца только по секрету, чужие личные чаты и группы отсекаются до вызова API', async t => {
  const { bot, sent, calls } = fixture(t, { unpaired:true });
  await bot.accept(message('/start wrong'));
  await bot.accept(message('/start ' + code, 2, { chat:{ id:123, type:'group' } }));
  assert.equal(sent.length,0);
  await bot.accept(message('/start ' + code));
  assert.equal(bot.tg.menu.length,10);
  await bot.accept(message('/search BILL',3,{ chat:{ id:234,type:'private' },from:{ id:234 } }));
  assert.equal(bot.state.get('owner'),123);
  assert.equal(sent.length,1);
  assert.equal(bot.state.recent().length,0);
  assert.equal(calls.length,0);
});

test('Меню относится только к личному чату, запрос требует явного ответа', async () => {
  const requests = [];
  const tg = telegram('dummy',async (url, opts) => {
    requests.push([url.split('/').at(-1), JSON.parse(opts.body)]);
    return Response.json({ ok:true,result:true });
  });
  await tg.setCommands(123,[]);
  await tg.prompt(123,'Вопрос');
  assert.deepEqual(requests,[
    ['setMyCommands',{ scope:{ type:'chat',chat_id:123 },commands:[] }],
    ['sendMessage',{ chat_id:123,text:'Вопрос',reply_markup:{ force_reply:true } }]
  ]);
});

test('Выбор режима сохраняется для ответа голосом после рестарта, посторонний текст не создаёт подписку', async t => {
  const { bot, sent, advance, restart } = fixture(t);
  await bot.accept(message('/watch'));
  const reply_to_message = { message_id:sent.at(-1).id };
  assert.equal(bot.state.recent().length,0);
  const next = restart();
  await next.accept(message('Отдельное сообщение',2));
  assert.equal(next.state.recent()[0].spec.kind,'auto');
  await next.accept(message(undefined,3,{ reply_to_message, voice:{ file_id:'clip',duration:12 } }));
  assert.equal(next.state.recent()[0].spec.kind,'watch');
  assert.equal(next.state.recent()[0].spec.voice.file,'clip');
  await next.accept(message('/search Другая тема',4,{ reply_to_message }));
  assert.equal(next.state.recent()[0].spec.kind,'search');
  advance(16 * 60_000);
  await next.accept(message('Поздний ответ',5,{ reply_to_message }));
  assert.equal(next.state.recent(true).length,1);
  assert.match(sent.at(-1).body,/ещё раз/);
});

test('Список источников связывает два тезиса с одной страницей и убирает параметры сбоя входа', () => {
  const source = { title:'Журнал', url:'https://example.org/issue?year=1869&code=test&error=cookies_not_supported', quote:sample };
  const report = { question:'Вопрос', summary:'Сводка', gaps:[], queries:[], claims:[
    { ...source, claim:'Тезис А' }, { ...source, claim:'Тезис Б', url:'https://example.org/issue?year=1869' },
    { ...source, claim:'Тезис В', url:'https://example.org/index?code=book' }
  ] };
  for (const full of [true,false]) {
    const text = formatReport(report,full);
    assert.equal(text.match(/example.org\/issue/g).length,1);
    assert.match(text,/\[1\] Тезис А/);
    assert.match(text,/\[1\] Тезис Б/);
    assert.match(text,/\[2\] Тезис В/);
    assert.ok(text.includes('?year=1869'));
    assert.ok(text.includes('?code=book'));
    assert.doesNotMatch(text,/cookies_not_supported|code=test/);
  }
});

test('Polling · повтор пакета, голос, продолжение диалога и отчёт с проверенной цитатой', async t => {
  const { bot, sent, docs, calls, restart } = fixture(t);
  const poll = [];
  const voice = message(undefined, 20, { voice:{ file_id:'token', duration:12 } });
  bot.tg.poll = async offset => { poll.push(offset); return [voice]; };
  const signal = new AbortController().signal;
  await pollBatch(bot,signal);
  const next = restart();
  await pollBatch(next,signal);
  assert.deepEqual(poll,[undefined,21]);
  await next.work();
  await next.deliver();
  assert.equal(next.state.recent().length,1);
  assert.equal(calls[0].input.query,'Голосовой вопрос');
  const reply = sent.at(-1);
  assert.match(reply.body,/https:\/\/example.org\/article/);
  assert.doesNotMatch(reply.body,/utm_medium/);
  assert.equal(calls.at(-1).input.documents.length,1);
  await next.accept(callback(reply.buttons[1][0].callback_data));
  assert.ok(docs[0].includes(sample));
  await next.accept(message('А когда?', 21, { reply_to_message:{ message_id:reply.id } }));
  await next.work();
  assert.equal(calls[2].input.prior.question,'Голосовой вопрос');
});

test('Углубить · три независимых читателя и арбитр. Повтор после сбоя продолжает с контрольной точки', async t => {
  const env = fixture(t);
  let bot = env.bot;
  const reason = bot.ds.reason;
  let failed = false;
  bot.ds.reason = async (task, input) => {
    if (task.includes('методику') && !failed) { failed = true; throw new Error('test'); }
    return reason(task, input);
  };
  await bot.accept(message('/research Подготовь отчёт'));
  await bot.work();
  assert.equal(bot.state.recent()[0].state,'ready');
  env.advance(2001);
  bot = env.restart();
  await bot.work();
  assert.equal(bot.state.recent()[0].state,'done');
  assert.equal(env.calls.length,5);
  for (const { input } of env.calls.slice(1,4)) assert.equal(input.reviews, undefined);
  assert.deepEqual(Object.keys(env.calls.at(-1).input.reviews), ['researcher','skeptic','method']);
});

test('Поддельная цитата отклоняется после повторной сверки. Ошибка без содержимого документа', async t => {
  const { bot, sent } = fixture(t, { forged:true });
  await bot.accept(message('/check Выставка'));
  await bot.work();
  await bot.deliver();
  assert.equal(bot.state.recent()[0].state,'failed');
  assert.match(sent.at(-1).body,/проверка цитат/);
  assert.doesNotMatch(sent.at(-1).body,/Придуманная/);
});

test('Слежение хранит версию, не рассылает повторы, учитывает изменение и останавливается по кнопке', async t => {
  const env = fixture(t);
  const { bot, page, sent } = env;
  await bot.accept(message('/watch Выставка'));
  await bot.work();
  await bot.deliver();
  assert.equal(sent.length,2);
  env.advance(1800_000);
  await bot.work();
  await bot.deliver();
  assert.equal(sent.length,2);
  const [job] = bot.state.recent();
  assert.equal(bot.state.latest(job.id),0);
  page.content = updated;
  env.advance(1800_000);
  await bot.work();
  await bot.deliver();
  assert.equal(sent.length,3);
  assert.equal(bot.state.latest(job.id),2);
  assert.equal(bot.state.report(job.id,0).claims[0].quote, sample);
  await bot.accept(callback(sent.at(-1).buttons[1][1].callback_data));
  assert.equal(bot.state.job(job.id).state,'cancelled');
});

test('Необрезанный текст, личный диалог, хранение и удаление истории', async t => {
  const env = fixture(t, { mode:'chat' });
  const secret = 'CANARY_NOT_FOR_DISK_' + 'а'.repeat(3800);
  await env.bot.accept(message(secret));
  await env.bot.work();
  await env.bot.deliver();
  assert.equal(env.calls[0].input.query,secret);
  assert.equal(env.bot.state.recent()[0].result.chat,true);
  const bot = env.restart();
  assert.equal(readFileSync(env.file).includes(Buffer.from('CANARY_NOT_FOR_DISK')),false);
  assert.throws(() => box(key).decode('B',box(key).encode('A','test')));
  await bot.accept(message('/forget ПОДТВЕРЖДАЮ',6));
  assert.equal(bot.state.recent().length,0);
  assert.equal(bot.state.get('owner'),123);
});

test('Канал принимает только явную команду и отдаёт результат в личный чат',async t => {
  const { bot, sent } = fixture(t);
  const channel = (id,text) => ({ update_id:5,channel_post:{ message_id:5,chat:{ id,type:'channel' },text } });
  await bot.accept(channel(-501,'/check Новость'));
  await bot.accept(channel(-500,'Сообщение'));
  await bot.accept(channel(-500,'/watch Подписка'));
  assert.equal(sent.length,0);
  await bot.accept(channel(-500,'/check Новость'));
  assert.equal(sent.length,1);
});

test('Транспорты вызывают только ожидаемые методы и не пишут токен в ошибки',async () => {
  const fetcher = async (url,opt) => {
    assert.equal(opt.redirect,'error');
    if (url.endsWith('getUpdates')) {
      assert.equal(JSON.parse(opt.body).offset,3);
      return Response.json({ ok:true,result:[] });
    }
    if (url.endsWith('chat/completions')) {
      const body = JSON.parse(opt.body);
      assert.equal(body.thinking.type,'enabled');
      assert.equal(body.max_tokens,undefined);
      return Response.json({ choices:[{ finish_reason:'stop', message:{ content:'{"answer":"ok"}' } }] });
    }
    if (url.endsWith('/asr')) {
      assert.equal(opt.body.get('file').type,'audio/ogg');
      return Response.json({ text:'Тест' });
    }
    if (url.endsWith('/search')) {
      assert.equal(JSON.parse(opt.body).need_content,true);
      return Response.json({ results:[] });
    }
    throw new Error(url + ' fake-secret');
  };
  const tg = telegram('fake-secret',fetcher);
  assert.deepEqual(await tg.poll(3),[]);
  await assert.rejects(tg.send(123,'тест'),e => e.permanent && !String(e).includes('fake-secret'));
  const ds = deepseek('fake-secret',fetcher);
  assert.equal((await ds.reason('test',{})).answer,'ok');
  assert.equal(await ds.asr(Buffer.from('ogg')),'Тест');
  assert.deepEqual(await ds.search('тест'),[]);
  await assert.rejects(ds.page('https://example.org'),ServiceError);
});

test('Пустой результат поиска не маскируется под проверенный факт', async t => {
  const { bot, calls, sent } = fixture(t);
  bot.ds.search = async () => [];
  await bot.accept(message('/search Тема'));
  await bot.work();
  await bot.deliver();
  assert.equal(calls.length, 1);
  assert.match(sent.at(-1).body,/Вывод отложен/);
});

test('История удаляется через 30 дней. Активная подписка и привязка сохраняются', async t => {
  const { bot, advance } = fixture(t);
  await bot.accept(message('/check Выставка',22));
  await bot.work();
  await bot.deliver();
  await bot.accept(message('/watch Выставка',23));
  await bot.work();
  advance(31 * 86400_000);
  bot.state.prune();
  assert.deepEqual(bot.state.recent().map(job => job.spec.kind), ['watch']);
  assert.equal(bot.state.get('owner'),123);
});

test('Сетевой сбой отправки оставляет доступную редакцию отчёта, повтор выполняется по команде', async t => {
  const { bot, calls, sent } = fixture(t);
  await bot.accept(message('/check Выставка'));
  await bot.work();
  const send = bot.tg.send;
  bot.tg.send = async () => { throw new ServiceError('Telegram','потеря подтверждения',true); };
  await bot.deliver();
  assert.equal(bot.state.snapshot().deliveries[0].state,'failed');
  bot.tg.send = send;
  await bot.accept(message('/history', 15));
  const retry = sent.at(-1).buttons.flat().find(b => b.text === 'Доставить');
  assert.ok(retry);
  await bot.accept(callback(retry.callback_data));
  await bot.deliver();
  assert.equal(calls.length,2);
  assert.equal(bot.state.snapshot().deliveries.length,0);
});

test('Остановка во время внешнего запроса не выпускает ответ и удаляет промежуточные материалы',async t => {
  const { bot } = fixture(t);
  let release;
  const started = new Promise(resolve => {
    bot.ds.search = async () => new Promise(done => { release = done; resolve(); });
  });
  await bot.accept(message('/check Выставка'));
  const progress = bot.work();
  await started;
  const job = bot.state.recent()[0];
  await bot.accept(message('/stop ' + job.id.slice(0,6),4));
  release([]);
  await progress;
  assert.equal(bot.state.job(job.id).state,'cancelled');
  assert.equal(bot.state.db.selectValue("SELECT count(*) FROM cells WHERE name GLOB 'step/*'"),0);
  assert.equal(bot.state.db.selectValue('SELECT count(*) FROM outbox'),0);
});

test('FFmpeg · реальный Ogg Opus 131 секунду разбивается на две части для ASR',async t => {
  const binary = process.env.RESEARCHER_FFMPEG || 'ffmpeg';
  const audio = spawnSync(binary,['-loglevel','error','-f','lavfi','-i','sine=frequency=300:duration=131',
    '-c:a','libopus','-b:a','16k','-f','ogg','pipe:1'], { maxBuffer:4_000_000 });
  if (audio.error?.code === 'ENOENT' && !process.env.RESEARCHER_FFMPEG) return t.skip('Нет FFmpeg');
  assert.equal(audio.status,0);
  const parts = [];
  for await (const chunk of splitVoice(audio.stdout,131,undefined,binary)) parts.push(chunk);
  assert.equal(parts.length,2);
  for (const part of parts) {
    assert.equal(part.subarray(0,4).toString(),'OggS');
    assert.ok(part.length < 8 * 1024 * 1024);
  }
});
