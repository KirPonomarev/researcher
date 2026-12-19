import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Expenses } from '../bot/expenses.mjs';
import { BotState } from '../bot/state.mjs';

const balance = (usd, cny) => ({
  is_available:true,
  balance_infos:[{ currency:'USD',total_balance:usd },{ currency:'CNY',total_balance:cny }]
});

function fixture(t) {
  let now = 0;
  const state = new BotState(':memory:',Buffer.alloc(32,19),() => now);
  t.after(() => state.db.close());
  const sent = [];
  const ds = { calls:0, async balance() { this.calls++; return this.data; } };
  const tg = { async send(to, text) { assert.equal(to,123); sent.push(text); } };
  const restart = () => new Expenses({ state, ds, tg });
  return { state, ds, tg, sent, monitor:restart(), restart, advance(minutes) { now += minutes * 60_000; } };
}

test('Баланс · только владельцу, не чаще раза в 5 минут, предупреждение о снижении сохраняется после перезапуска',async t => {
  const { state, ds, monitor, advance, sent, restart } = fixture(t);
  ds.data = balance('11.13','100');
  await monitor.sample();
  assert.equal(ds.calls,0);
  state.set('owner',123);
  await Promise.all([monitor.sample(),monitor.sample(true)]);
  advance(4);
  await restart().sample();
  assert.equal(ds.calls,1);
  advance(1);
  ds.data = balance('10.13','93');
  await monitor.sample();
  assert.match(sent[0],/1,00 USD, 7,00 CNY/);
  assert.match(monitor.summary(),/10,13 USD/);
  assert.match(monitor.summary(),/пополнения/);
  advance(5);
  ds.data = balance('9.13','90');
  await restart().sample();
  assert.equal(sent.length,1);
});

test('Баланс · пополнение, часовой интервал и отдельная сигнализация о нехватке средств',async t => {
  const { state, ds, monitor, advance, sent, restart } = fixture(t);
  state.set('owner',123);
  ds.data = balance('20');
  await monitor.sample();
  advance(61);
  ds.data = balance('4');
  await monitor.sample();
  advance(5);
  ds.data = balance('19');
  await monitor.sample();
  assert.equal(sent.length,0);
  advance(5);
  ds.data = balance('18');
  await monitor.sample();
  assert.equal(sent.length,1);
  ds.data = { is_available:false };
  await monitor.sample(true);
  assert.match(sent[1],/недостаточно/);
  assert.match(monitor.summary(),/Недостаточно/);
  advance(61);
  await restart().sample();
  assert.equal(sent.length,2);
  ds.data = balance('1');
  await monitor.sample(true);
  ds.data = { is_available:false };
  await monitor.sample(true);
  assert.equal(sent.length,3);
});

test('Баланс · сбой провайдера и повреждённые данные не превращаются в нулевой баланс',async t => {
  const { state, ds, monitor, advance, sent } = fixture(t);
  state.set('owner',123);
  ds.data = balance('100');
  await monitor.sample();
  advance(5);
  ds.data = balance('', 'not-a-balance');
  await monitor.sample();
  assert.match(monitor.summary(),/100,00 USD/);
  advance(6);
  ds.balance = async () => { throw new Error('confidential'); };
  await monitor.sample();
  assert.match(monitor.summary(),/нет свежих данных/);
  assert.equal(sent.length,0);
});

test('Баланс · потеря подтверждения Telegram не дублирует уведомление, история ограничена',async t => {
  const { state, ds, tg, monitor, restart, sent } = fixture(t);
  state.set('owner',123);
  ds.data = balance('1');
  await monitor.sample();
  ds.data = balance('0');
  const send = tg.send;
  tg.send = async () => { throw new Error('timeout'); };
  await assert.rejects(monitor.sample(true), /timeout/);
  tg.send = send;
  const next = restart();
  for (let i=0; i<70; i++) await next.sample(true);
  assert.equal(sent.length,0);
  assert.ok(state.get('portfolio/expenses').history.length <= 61);
});
