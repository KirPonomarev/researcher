import { setTimeout as sleep } from 'node:timers/promises';

// Confirm updates only after durable intake. Telegram may redeliver the last
// batch on failure. A repeated message maps to the same SQLite job.
export async function pollBatch(editor, signal) {
  const { state, tg } = editor;
  const last = state.get('offset');
  const offset = last && state.clock() - last.at < 7 * 86400_000 ? last.next : undefined;
  const updates = await tg.poll(offset, signal);
  if (!Array.isArray(updates)) throw new Error('updates');
  for (const update of updates) {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(update.update_id)) continue;
    try { await editor.accept(update); }
    catch (error) {
      if (!error.permanent) throw error;
      console.warn('Telegram · не удалось подтвердить команду. Проверьте /history.');
    }
    state.set('offset', { next:update.update_id + 1, at:state.clock() });
  }
}

export async function run(portfolio, signal) {
  const { editor } = portfolio;
  async function loop(name, step, interval) {
    let delay = 1000;
    while (!signal.aborted) {
      let wait = interval;
      try {
        await step();
        delay = 1000;
      } catch (error) {
        if (signal.aborted) return;
        console.warn(name + ' · временная ошибка');
        wait = Math.max(error.delay ?? 0, delay);
        delay = Math.min(delay * 2, 60000);
      }
      if (wait) await sleep(wait, undefined, { signal }).catch(() => {});
    }
  }
  await Promise.all([
    loop('Telegram', () => pollBatch(portfolio, signal), 0),
    loop('Меню', () => portfolio.syncMenu(), 60_000),
    loop('Гостевая проверка', () => portfolio.next('work',signal), 500),
    loop('Гостевая доставка', () => portfolio.next('delivery',signal), 900),
    loop('Срок доступа', () => portfolio.maintain(), 10_000),
    loop('Баланс', () => portfolio.visitors.enabled && portfolio.expenses.sample(), 30_000),
    loop('Проверка', () => editor.work(signal), 500),
    loop('Доставка', () => editor.deliver(), 1100),
    loop('Хранилище', () => editor.state.prune(), 3600_000)
  ]);
}
