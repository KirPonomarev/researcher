import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Newsroom } from '../research-core/desk/runtime.mjs';
import { TelegramDesk } from '../research-core/desk/telegram.mjs';

const directory = mkdtempSync(join(tmpdir(), 'researcher-newsroom-'));
const desk = new Newsroom(directory);
try {
  const { examples, issueCount } = desk.status();
  async function run(id, kind, input, profile = 'open') {
    const command = { id, kind, profile, ...input };
    const plan = await desk.command({ ...command, action:'plan' });
    await desk.command({ ...command, action:'submit', confirmation:plan.confirmation });
    await desk.tick();
    return desk.status().jobs.find(j => j.id === id);
  }
  const bot = new TelegramDesk(desk, 1);
  const chat = { type:'private', id:1 };
  const from = { id:1 };
  const preview = await bot.handle({ update_id:1, message:{ chat, from, voice:{ file_id:'check' } } });
  const data = preview.reply_markup.inline_keyboard[0][0].callback_data;
  await bot.handle({ update_id:2, callback_query:{ message:{ chat }, from, data } });
  await desk.tick();
  const [science] = desk.status().jobs;
  assert.equal(science.result.replayed, true);
  assert.equal(science.result.findings.length, 5);
  const search = await run('search', 'search', { text:'эскроу' });
  assert.ok(search.result.hits.length);
  const watch = await run('watch', 'watch', { text:examples.watch });
  const control = async (id, action, cursor) => {
    await desk.command({ id, action, cursor });
    await desk.tick();
  };
  for (let cursor = 1; cursor < issueCount; cursor++) await control(watch.id, 'next', cursor);
  const notices = desk.status().messages.filter(m => m.job === watch.id);
  assert.equal(notices.length, 6);
  const review = await run('review', 'check', { text:examples.isolated }, 'isolated');
  assert.equal(review.state, 'review');
  assert.ok(!desk.status().messages.some(m => m.job === review.id));
  await control(review.id, 'approve', review.cursor);
  const released = desk.status().messages.filter(m => m.job === review.id);
  assert.equal(released.length, 1);
  console.log(JSON.stringify({ mode:'local-demo', science:science.result.findings.map(f => ({
    question:f.question, verdict:f.verdict, citations:f.citations.length })), replay:science.result.replayed,
    search:search.result.hits.length, updates:notices.reverse().map(m => m.body.split('\n')[1]),
    approved:released[0].body }, null, 2));
} finally {
  await desk.close();
  rmSync(directory, { recursive:true, force:true });
}
