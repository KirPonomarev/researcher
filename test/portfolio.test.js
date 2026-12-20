import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BotState } from '../bot/state.mjs';
import { Editor } from '../bot/editor.mjs';
import { Portfolio } from '../bot/portfolio.mjs';
import { guestDuration } from '../bot/visitors.mjs';
import { pollBatch } from '../bot/poll.mjs';
import { ServiceError } from '../bot/transport.mjs';

const invite = '/start portfolio';
const owner = 77;
const guest = 101;
const other = 102;
const signal = new AbortController().signal;
const quote = 'В этом году музей откроется первого июля.';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'researcher-guests-'));
  const directory = join(root,'guests');
  const sent = [], documents = [], calls = [], menus = [], edits = [];
  let id = 1000, now = Date.parse('2026-01-02T09:05:00Z'), p;
  const tg = {
    async setCommands(to,commands) { menus.push({to,commands}); },
    async send(to,body,buttons) { sent.push({to,body,buttons,id:++id}); return {message_id:id}; },
    async edit(to,id,body,buttons) { edits.push({to,id,body,buttons}); },
    async prompt(to,body) { return this.send(to,body); },
    async ack() {},
    async download() { return Buffer.from('voice'); },
    async document(to,body,format = 'txt') { documents.push({to,body,format}); }
  };
  const ds = {
    async asr() { return 'Озвученный вопрос'; },
    async search() { return [{url:'https://example.org/',title:'Сайт',content:quote}]; },
    async reason(task,input) {
      calls.push(input);
      if (task.includes('план проверки')) return { question:input.query, queries:['открытие'] };
      if (task.includes('веб-проверки')) return { answer:input.query };
      if (task.includes('notes')) return { notes:['Проверено'] };
      return { summary:input.question, claims:[{id:1,quote,claim:'Дата'}],gaps:[] };
    }
  };
  function restart() {
    p?.state.db.close();
    const state = new BotState(join(root,'owner.sqlite'),Buffer.alloc(32,44),() => now);
    if (!state.get('owner')) state.set('owner',owner);
    const editor = new Editor({state,tg,ds});
    p = new Portfolio({editor,directory,username:'TestBot',guestTelegram:() => tg});
    return p;
  }
  restart();
  t.after(() => { p.state.db.close(); rmSync(root,{recursive:true,force:true}); });
  const from = id => ({id, first_name:'Guest ' + id});
  const message = (who,text,extra={}) => ({update_id:++id, message:{
    from:from(who), chat:{id:who,type:'private'}, message_id:id,text,...extra
  }});
  const command = (...args) => p.accept(message(...args));
  const click = (who,data,mid) => p.accept({update_id:++id,callback_query:{data,id:String(id),
    from:from(who), message:{message_id:mid ?? id, chat:{id:who,type:'private'}}}});
  const work = () => p.next('work',signal);
  const deliver = () => p.next('delivery',signal);
  return { p,tg,ds,sent,documents,edits,calls,menus,restart,command,click,work,deliver,message,
    join:async who => { p.setEnabled(true); await command(who,invite); },
    advance:ms => { now += ms; } };
}

test('Меню обновляется у владельца и действующего гостя один раз без рассылки',async t=>{
  const {p,join,menus,sent,restart}=fixture(t);
  await join(guest);
  await join(other);
  p.visitors.revoke(p.visitors.byChat(other).id);
  p.state.set('portfolio-menu',owner);
  p.state.set('menu-reading',2);
  const before=sent.length;
  menus.length=0;
  const updated=restart();
  await updated.syncMenu();
  await updated.syncMenu();
  await restart().syncMenu();
  assert.deepEqual(menus.map(m=>m.to),[owner,guest]);
  for (const {to,commands} of menus) {
    assert.deepEqual(commands[0],{command:'restart',description:'Перезапустить бота'});
    assert.equal(commands.some(c=>c.command==='stats'),to===owner);
  }
  assert.equal(sent.length,before);
});

test('Гостевой /restart показывает прежнее приветствие и не продлевает приглашение',async t=>{
  const {p,command,join,advance,sent,calls,menus}=fixture(t);
  await command(other,'/restart');
  assert.equal(sent.length,0);
  await join(guest);
  const first=sent.at(-1);
  const until=p.visitors.byChat(guest).until_ms;
  assert.equal(menus.at(-1).commands[0].command,'restart');
  advance(86400_000);
  await command(guest,'/restart');
  assert.equal(sent.at(-1).body,first.body);
  assert.equal(sent.at(-1).to,guest);
  assert.equal(p.visitors.byChat(guest).until_ms,until);
  assert.equal(p.visitors.list(0)[0].total,0);
  assert.equal(calls.length,0);
  advance(guestDuration);
  await command(guest,'/restart');
  assert.match(sent.at(-1).body,/Срок гостевого доступа истёк/);
});

test('Обычный старт из поиска открывает личный чат после привязки и открытия доступа',async t => {
  const {p,command,click,menus,sent} = fixture(t);
  await command(guest,'/start');
  assert.equal(p.visitors.byChat(guest),undefined);
  await command(owner,'/open');
  await p.syncMenu();
  await command(guest,'/start portfolio extra');
  await command(guest,'/start@ElsewhereBot');
  await command(guest,'/start '+'a'.repeat(48));
  await command(guest,'/open');
  await command(guest,'/stats');
  await command(guest,'/start',{from:{id:guest,is_bot:true}});
  await command(guest,'/start',{chat:{id:guest,type:'group'}});
  await command(guest,'/start',{from:{id:other}});
  await command(guest,invite,{from:{id:guest,is_bot:true}});
  await command(guest,invite,{chat:{id:guest,type:'group'}});
  await command(guest,invite,{from:{id:other}});
  await click(guest,'admin:open');
  assert.equal(p.visitors.byChat(guest),undefined);
  assert.equal(p.url,'https://t.me/TestBot');
  const before=sent.length;
  await command(guest,'/start');
  assert.equal(sent.length,before+1);
  assert.equal(p.visitors.list(0)[0].total,0);
  assert.ok(menus[0].commands.some(c => c.command === 'stats'));
  assert.ok(menus[1].commands.every(c => c.command !== 'stats'));
  assert.match(sent.at(-1).body,/2026-02-01 09:05 UTC/);
  assert.equal(sent.at(-1).buttons,undefined);
  assert.match(sent.at(-1).body,/5, 10, 15 или 30/);
  const guestIntro = sent.at(-1).body;
  assert.match(guestIntro,/Исследовательская архитектура\n— Web Intelligence/);
  assert.match(guestIntro,/DeepSeek.*Не присылайте конфиденциальные данные\.\n\nДоступ до /);
  assert.match(sent.at(-1).body,/Владелец видит имя и статистику.*\/forget/);
  await click(guest,'admin:close');
  await command(guest,'/close');
  assert.equal(p.visitors.enabled,true);
  await command(owner,invite);
  assert.equal(sent.at(-1).buttons,undefined);
  assert.equal(guestIntro.split('\n\nДоступ до ')[0],sent.at(-1).body);
  await command(owner,'/portfolio');
  assert.match(sent.at(-1).body,/Доступ на 30 дней с первого входа/);
  assert.match(sent.at(-1).body,/@TestBot\nhttps:\/\/t.me\/TestBot\n/);
  assert.doesNotMatch(sent.at(-1).body,/\?start=/);
  assert.equal(p.visitors.byChat(owner),undefined);
  p.state.set('owner',null);
  await command(other,'/start');
  assert.equal(p.visitors.byChat(other),undefined);
});

test('Старые приглашения и вход по имени открывают тот же профиль без продления срока',async t=>{
  const f=fixture(t);
  await f.join(guest);
  const first=f.sent.at(-1).body;
  f.advance(60_000);
  for(const start of ['/start','/start@testbot',invite]){
    await f.command(guest,start);
    assert.equal(f.sent.at(-1).body,first);
  }
  assert.equal(f.p.visitors.list(0).length,1);
  assert.equal(f.calls.length,0);
  await f.command(other,'/start@TestBot');
  assert.equal(f.p.visitors.status(f.p.visitors.byChat(other)),'active');
  await f.command(owner,'/revoke 1');
  await f.command(guest,'/start');
  assert.match(f.sent.at(-1).body,/отозван/);
});

test('Первый вопрос в уже открытом чате получает приветствие и выполняется без повторного ввода',async t=>{
  for(const [text,extra,question] of [
    ['Когда открытие?',{},'Когда открытие?'],
    [undefined,{voice:{file_id:'a',duration:1}},'Озвученный вопрос'],
    ['/check Дата открытия',{},'Дата открытия']
  ]) {
    const f=fixture(t);
    f.p.setEnabled(true);
    const update=f.message(guest,text,extra);
    await f.p.accept(update);
    await f.p.accept(update);
    assert.equal(f.menus.length,1);
    assert.equal(f.menus[0].to,guest);
    assert.equal(f.sent.filter(m=>m.body.includes('Исследовательская архитектура')).length,1);
    assert.equal(f.p.visitors.list(0)[0].total,1);
    await f.work(); await f.deliver();
    assert.equal(f.calls[0].query,question);
    assert.ok(f.sent.at(-1).body.includes(question));
    assert.ok(f.sent.every(m=>m.to===guest));
  }
});

test('Пауза, группы и служебные обновления не создают гостевую сессию',async t=>{
  const f=fixture(t);
  await f.command(guest,'Вопрос');
  assert.equal(f.p.visitors.byChat(guest),undefined);
  f.p.setEnabled(true);
  await f.command(guest,'Вопрос',{chat:{type:'group',id:guest}});
  await f.command(guest,'Вопрос',{from:{id:guest,is_bot:true}});
  await f.command(guest,undefined,{sticker:{file_id:'unused'}});
  await f.command(guest,'/research@OtherBot вопрос');
  await f.click(guest,'admin:open');
  assert.equal(f.p.visitors.byChat(guest),undefined);
  assert.equal(f.calls.length,0);
});

test('Переход с 7 на 30 дней продлевает только действующий стандартный доступ и сохраняет профиль',async t => {
  const f = fixture(t);
  const day = 86_400_000;
  const v = f.p.visitors;
  const expired = 103, retired = 104, custom = 105;
  await f.join(expired);
  f.advance(5 * day);
  for (const id of [guest,other,retired,custom]) await f.join(id);
  const row = v.byChat(guest);
  const profile = v.identity(row);
  f.p.state.write('UPDATE visitors SET until_ms=since+?',7 * day);
  f.p.state.write('UPDATE visitors SET retired=1 WHERE id=?',v.byChat(retired).id);
  f.p.state.write('UPDATE visitors SET until_ms=since+? WHERE id=?',14 * day,v.byChat(custom).id);
  v.revoke(v.byChat(other).id);
  f.advance(2 * day);
  for (let i=0; i<2; i++) {
    const updated = f.restart().visitors;
    const current = updated.byChat(guest);
    assert.equal(current.since,row.since);
    assert.equal(current.until_ms,row.since + 30 * day);
    assert.deepEqual(updated.identity(current),profile);
    for (const id of [other,retired,expired,custom]) {
      const unchanged = updated.byChat(id);
      assert.equal(unchanged.until_ms-unchanged.since,(id===custom ? 14 : 7) * day);
    }
    assert.equal(updated.status(updated.byChat(other)),'revoked');
    assert.equal(updated.status(updated.byChat(expired)),'expired');
    f.advance(day);
  }
});

test('Таймер активной сессии прерывает работу только в конце 30-го дня',async t => {
  const f = fixture(t);
  await f.join(guest);
  const row = f.p.visitors.byChat(guest);
  t.mock.timers.enable({apis:['setTimeout']});
  const interrupted = [];
  const maxDelay = 2_147_483_647;
  await f.p.session(row,async (editor,abort) => {
    for (const ms of [1,maxDelay-1,guestDuration-maxDelay-1,1]) {
      f.advance(ms);
      t.mock.timers.tick(ms);
      interrupted.push(abort.aborted);
    }
  });
  assert.deepEqual(interrupted,[false,false,false,true]);
});

test('Однократные 30 дней независимо от повторного старта, очистки истории и перезапуска',async t => {
  const f = fixture(t);
  await f.join(guest);
  const row = f.p.visitors.byChat(guest);
  f.advance(86400_000);
  await f.join(other);
  await f.command(guest,'/forget ПОДТВЕРЖДАЮ');
  const p = f.restart();
  await f.command(guest,invite);
  assert.equal(p.visitors.byChat(guest).until_ms,row.until_ms);
  f.advance(guestDuration - 86400_000 - 1);
  await f.command(guest,'/watch Архив');
  await f.work();
  assert.ok(existsSync(p.filename(row)));
  f.advance(1);
  const n = f.sent.length;
  await f.deliver();
  await f.work();
  assert.equal(f.sent.length,n);
  p.maintain();
  assert.ok(!existsSync(p.filename(row)));
  await f.command(guest,invite);
  assert.match(f.sent.at(-1).body,/Срок гостевого доступа истёк/);
  assert.equal(p.visitors.status(p.visitors.byChat(other)),'active');
  assert.equal(p.visitors.byChat(guest).until_ms,row.until_ms);
  assert.equal(p.visitors.identity(row).key,undefined);
});

test('Два гостя и владелец видят только свои задания, ответы, кнопки и файлы',async t => {
  const f = fixture(t);
  await f.join(guest);
  await f.join(other);
  await f.command(owner,'/chat Автор');
  assert.match(f.sent.at(-1).body,/Запрос № 9001\nГотовлю ответ без веб-поиска/);
  await f.command(guest,'/research Архив первого');
  assert.match(f.sent.at(-1).body,/Запрос № 9001\nИсследую тему/);
  const a = f.sent.at(-1).buttons[0][0].callback_data;
  await f.click(other,a);
  assert.match(f.sent.at(-1).body,/недоступно/);
  await f.command(other,'/stop ' + a.split(':')[1].slice(0,6));
  assert.match(f.sent.at(-1).body,/номер/);
  await f.command(other,'/stop 9001');
  assert.match(f.sent.at(-1).body,/номер/);
  f.advance(11_000);
  await f.command(other,'/chat Вопрос второго');
  await f.work(); await f.work(); await f.deliver(); await f.deliver();
  const report = f.sent.find(m => m.to === guest && m.body.includes('Архив первого'));
  assert.ok(report);
  const read = report.buttons[1][0].callback_data;
  await f.click(other,read,report.id);
  assert.equal(f.edits.length,0);
  await f.click(guest,read,report.id);
  assert.equal(f.edits.at(-1).to,guest);
  assert.equal(f.edits.at(-1).id,report.id);
  assert.equal(f.documents.length,0);
  const file = f.edits.at(-1).buttons.flat().find(b=>b.text === 'Скачать TXT').callback_data;
  for (const id of [owner,other]) {
    await f.click(id,file);
    assert.match(f.sent.at(-1).body,/недоступно/);
  }
  await f.click(guest,file,report.id);
  assert.equal(f.documents.length,1);
  assert.equal(f.documents[0].to,guest);
  assert.ok(f.documents[0].body.includes(quote));
  assert.equal(f.sent.filter(m => m.to !== guest).some(m=>m.body.includes('Архив первого')),false);
  assert.equal(f.sent.filter(m => m.to !== other).some(m=>m.body.includes('Вопрос второго')),false);
  await f.command(guest,'/forget ПОДТВЕРЖДАЮ');
  await f.command(other,'/history');
  assert.match(f.sent.at(-1).body,/Вопрос второго/);
  assert.equal(f.p.state.recent().length,1);
  await f.command(owner,'/forget ПОДТВЕРЖДАЮ');
  assert.equal(f.p.state.recent().length,0);
  assert.ok(f.p.visitors.enabled);
  await f.command(other,'/history');
  assert.match(f.sent.at(-1).body,/Вопрос второго/);
});

test('PDF гостя получает только его чат, повторно искать и учитывать запрос не нужно',async t => {
  const f = fixture(t);
  await f.join(guest);
  await f.join(other);
  await f.command(guest,'/research Архив первого');
  await f.work();
  await f.deliver();
  const report = f.sent.at(-1);
  const requests = f.calls.length;
  await f.click(guest,report.buttons[1][0].callback_data,report.id);
  const pdf = f.edits.at(-1).buttons.flat().find(b=>b.text === 'Скачать PDF').callback_data;
  for (const id of [owner,other]) await f.click(id,pdf,report.id);
  assert.equal(f.documents.length,0);
  await f.click(guest,pdf,report.id);
  assert.equal(f.documents.length,1);
  const [file] = f.documents;
  assert.equal(file.to,guest);
  assert.equal(file.format,'pdf');
  assert.equal(file.body.subarray(0,5).toString(),'%PDF-');
  assert.ok(file.body.subarray(-32).includes('%%EOF'));
  assert.equal(f.calls.length,requests);
  await f.command(owner,'/stats');
  assert.match(f.sent.at(-1).body,/Запросов · 1/);
});

test('Учёт запросов устойчив к повторам Telegram, голосу и тикам наблюдения. В статистике нет содержания',async t => {
  const f = fixture(t);
  await f.join(guest);
  await f.command(guest,'/watch');
  await f.click(guest,'period:30');
  const update = f.message(guest,undefined,{voice:{file_id:'audio',duration:2},reply_to_message:{message_id:f.sent.at(-1).id}});
  f.tg.poll = async () => [update];
  await pollBatch(f.p,signal);
  const p = f.restart();
  await pollBatch(p,signal);
  await f.work(); await f.deliver();
  assert.equal(f.calls[0].query,'Озвученный вопрос');
  f.advance(1800_000);
  await f.work(); await f.deliver();
  await f.command(owner,'/stats');
  const summary = f.sent.at(-1);
  assert.equal(summary.to,owner);
  assert.match(summary.body,/Всего гостей · 1/);
  assert.match(summary.body,/Запросов · 1/);
  assert.match(summary.body,/Мониторинг · 1/);
  assert.match(summary.body,/голосовых за всё время · 1/);
  assert.doesNotMatch(summary.body,/Озвученный вопрос/);
  await f.command(owner,'/guests');
  await f.click(owner,f.sent.at(-1).buttons[0][0].callback_data);
  assert.match(f.sent.at(-1).body,/Мониторинг · 1/);
  await f.click(owner,f.sent.at(-1).buttons[0][0].callback_data);
  await f.command(guest,invite);
  assert.match(f.sent.at(-1).body,/отозван/);
  f.advance(1800_000);
  const n = f.calls.length;
  await f.work();
  assert.equal(f.calls.length,n);
});

test('Отзыв или истечение срока во время ASR не выпускает ответ и не вызывает поиск',async t => {
  for (const revoke of [true,false]) {
    const f = fixture(t);
    await f.join(guest);
    let release;
    const pending = new Promise(resolve => {
      f.ds.asr = async () => new Promise(done => { release = done; resolve(); });
    });
    await f.command(guest,undefined,{voice:{file_id:'audio',duration:2}});
    const run = f.work();
    await pending;
    if (revoke) await f.command(owner,'/revoke 1');
    else f.advance(guestDuration);
    release('Вопрос');
    await run;
    await f.deliver();
    f.p.maintain();
    assert.equal(f.calls.length,0);
    assert.ok(!existsSync(f.p.filename(f.p.visitors.byChat(guest))));
  }
});

test('Пауза закрывает вход и останавливает доставку, снятие паузы не продлевает срок',async t => {
  const f = fixture(t);
  await f.join(guest);
  const until = f.p.visitors.byChat(guest).until_ms;
  await f.command(guest,'/chat Стоит в очереди');
  await f.work();
  await f.command(owner,'/close');
  const p = f.restart();
  await f.command(other,invite);
  assert.equal(p.visitors.byChat(other),undefined);
  const n = f.sent.length;
  await f.deliver();
  assert.equal(f.sent.length,n);
  f.advance(60_000);
  await f.command(owner,'/open');
  await f.deliver();
  assert.equal(f.sent.at(-1).to,guest);
  assert.match(f.sent.at(-1).body,/Стоит в очереди/);
  assert.equal(p.visitors.byChat(guest).until_ms,until);
});

test('Антиспам ограничивает только частоту гостя, новый интервал доступен сразу',async t => {
  const f = fixture(t);
  await f.join(guest);
  for (let i=0;i<12;i++) await f.command(guest,'/chat Проверка');
  assert.equal(f.p.visitors.list(0)[0].total,7);
  assert.match(f.sent.at(-1).body,/10 секунд/);
  await f.command(owner,'/stats');
  assert.equal(f.sent.at(-1).to,owner);
  f.advance(10_000);
  await f.command(guest,'/chat Проверка');
  assert.equal(f.p.visitors.list(0)[0].total,8);
});

test('Отказ Telegram у гостя не блокирует команду владельца в той же пачке',async t => {
  const f = fixture(t);
  await f.join(guest);
  const send = f.tg.send;
  f.tg.send = (id,...args) => {
    if (id === guest) throw new ServiceError('Telegram',429,false,60_000);
    return send(id,...args);
  };
  const batch = [f.message(guest,'/chat Запрос'), f.message(owner,'/close')];
  f.tg.poll = async () => batch;
  await pollBatch(f.p,signal);
  assert.equal(f.p.visitors.enabled,false);
  assert.equal(f.p.visitors.list(0)[0].total,1);
  assert.equal(f.p.state.get('offset').next,batch[1].update_id + 1);
});

test('Проверка ссылок работает и для голоса, ошибки не попадают в личный чат владельца',async t => {
  const f = fixture(t);
  await f.join(guest);
  f.ds.asr = async () => 'https://example.org/ '.repeat(11);
  await f.command(guest,undefined,{voice:{file_id:'audio',duration:5}});
  await f.work(); await f.deliver();
  assert.equal(f.calls.length,0);
  assert.match(f.sent.at(-1).body,/10 ссылок/);
  assert.equal(f.sent.at(-1).to,guest);
});

test('Пауза прерывает гостевую работу, не затрагивая запросы владельца',async t => {
  const f = fixture(t);
  await f.join(guest);
  let release;
  const active = new Promise(resolve => {
    f.ds.search = async () => new Promise(done => { release = done; resolve(); });
  });
  await f.command(guest,'/check Проверить');
  const running = f.work();
  await active;
  await f.command(owner,'/close');
  release([]);
  await running;
  await f.command(owner,'/chat Вопрос владельца');
  await f.p.editor.work(signal);
  await f.p.editor.deliver();
  assert.equal(f.sent.at(-1).to,owner);
  assert.match(f.sent.at(-1).body,/Вопрос владельца/);
  assert.equal(f.p.live.size,0);
  assert.equal(f.p.state.recent().length,1);
});

test('Фото и подпись гостя остаются в его чате, ограничения доступа работают и для вложений',async t => {
  const f = fixture(t);
  await f.join(guest); await f.join(other);
  const photo = [{file_id:'guestFile',width:200,height:300}];
  const caption = 'Где опубликован снимок?';
  let inspections = 0;
  f.ds.inspect = async query => {
    assert.equal(query,caption);
    inspections++;
    return {text:'Здание музея',searched:false};
  };
  await f.command(guest,undefined,{photo,caption:'https://example.org/ '.repeat(11)});
  assert.match(f.sent.at(-1).body,/10 ссылок/);
  await f.command(guest,undefined,{photo});
  await f.command(other,'найди первоисточник фото');
  assert.match(f.sent.at(-1).body,/Пришлите сам/);
  assert.equal(f.p.visitors.list(0).find(row => row.id === f.p.visitors.byChat(other).id).total,0);
  await f.command(guest,undefined,{photo,caption});
  await f.work(); await f.deliver();
  assert.equal(inspections,1);
  assert.equal(f.sent.at(-1).to,guest);
  assert.ok(f.sent.at(-1).body.includes(caption));
  assert.equal(f.sent.some(m => m.to !== guest && m.body.includes(caption)),false);
  await f.command(owner,'/close');
  await f.command(guest,undefined,{photo,caption});
  await f.work();
  assert.equal(inspections,1);
});

test('Сохранённые источники одного гостя недоступны второму гостю и владельцу',async t=>{
  const f=fixture(t);
  await f.join(guest);
  await f.join(other);
  await f.command(guest,'Когда открытие?');
  await f.work();
  await f.deliver();
  await f.command(guest,'/archive музей');
  assert.match(f.sent.at(-1).body,/откроется первого июля/);
  for(const id of [owner,other]) {
    await f.command(id,'/archive музей');
    assert.match(f.sent.at(-1).body,/совпадений нет/);
  }
});

test('На паузе нет вызова модели, после открытия первый вопрос о возможностях доходит до гостя',async t=>{
  const f=fixture(t);
  let count=0;
  f.ds.reason=async()=>{ count++; return {answer:'Проверю цитату и помогу найти её автора.'}; };
  await f.command(guest,'Что ты умеешь?');
  assert.match(f.sent.at(-1).body,/приостановлен/);
  assert.equal(f.p.visitors.byChat(guest),undefined);
  assert.equal(count,0);
  f.p.setEnabled(true);
  await f.command(guest,'Что ты умеешь?');
  assert.match(f.sent.at(-1).body,/Исследовательская архитектура/);
  await f.work();
  await f.deliver();
  assert.equal(f.sent.at(-1).body,'Проверю цитату и помогу найти её автора.');
  assert.equal(f.sent.at(-1).to,guest);
  assert.equal(f.sent.at(-1).buttons,undefined);
  assert.equal(count,1);
});

test('Короткие команды привязаны к чату, до первого отчёта и после удаления export не выполняется',async t=>{
  const f=fixture(t);
  await f.join(guest);
  await f.join(other);
  await f.command(guest,'Тема одного гостя');
  await f.work();
  await f.deliver();
  for(const id of [owner,other]) {
    await f.command(id,'Пришли TXT');
    assert.match(f.sent.at(-1).body,/history/);
  }
  assert.equal(f.documents.length,0);
  await f.command(guest,'Пришли TXT');
  assert.equal(f.documents.length,1);
  assert.equal(f.documents[0].to,guest);
  await f.command(guest,'/forget ПОДТВЕРЖДАЮ');
  await f.command(guest,'Сделай PDF');
  assert.equal(f.documents.length,1);
});
