import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ResearchIndex } from '../../src/engine.js';
import { database, LocalWorkspace, WorkspaceError } from '../../scripts/local-workspace.mjs';
import { submitCheck, executeCheck } from '../checks.mjs';
import { DeskQueue } from './queue.mjs';
import { planCommand, examples } from './intake.mjs';
import { bulletin, channels, issueCount, updateWatch } from './bulletin.mjs';
import { fixtureWorker, inspect, release } from './isolation.mjs';

const verdicts = { supported: 'Поддерживается', limited: 'Есть ограничения', unproven: 'Не доказано',
  undefined: 'Нужна точная формулировка', refuted: 'Опровергается' };

async function check(workspace, job) {
  const requestId = 'desk-' + job.id;
  submitCheck(workspace, { requestId, claimIds: job.spec.claimIds });
  const result = await executeCheck(workspace, requestId);
  if (result.state === 'blocked') throw new WorkspaceError('Проверка заблокирована.', 409);
  if (result.state !== 'completed') throw new Error('Проверка прервана');
  const run = workspace.lab.store.read(result.runId);
  const audit = await workspace.lab.replay(result.runId);
  if (!audit.matched) throw new WorkspaceError('Проверка воспроизводимости не пройдена.', 409);
  result.calls = run.receipts.filter(r => r.state === 'done').length;
  result.replayed = audit.matched;
  result.summary = result.findings.map(f => {
    const source = f.citations[0];
    return [f.question, verdicts[f.verdict], source && source.title + ' · с. ' + source.page].filter(Boolean).join('\n');
  }).join('\n\n');
  return { result, reply: result.summary + '\n\nПредварительная оценка по локальному корпусу.',
    note: 'Результат воспроизведён по журналу · ' + result.calls + ' шагов' };
}

function search(query, indexes) {
  const hits = indexes.flatMap(index => index.search({ query, limit: 6 }).map(row => ({
    sourceId: row.id, title: row.title, page: row.page, version: row.version,
    quote: index.source(row.id).pages.find(p => p.page === row.page).text.slice(0, 2500),
    snippet: row.snippet.replace(/[\u0001\u0002]/gu, '')
  })));
  const summary = hits.length ? 'Показано фрагментов — ' + hits.length + '. До шести из каждого дела.'
    : 'В локальном корпусе совпадений нет. Попробуйте более короткую фразу.';
  return { result: { summary, hits }, note: 'Поиск по двум индексам',
    reply: [summary, ...hits.slice(0, 3).map(h => h.title + ' · с. ' + h.page + '\n' + h.snippet)].join('\n\n') };
}

// Single-user, local demonstration. Its only inputs are two public, immutable
// training corpora and the explicit fixture ports. Never open the editor's cases.
export class Newsroom {
  constructor(directory, { worker = fixtureWorker, speech, send, clock } = {}) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const data = fileURLToPath(new URL('../../data/', import.meta.url));
    const read = name => JSON.parse(readFileSync(join(data, name), 'utf8'));
    this.science = new LocalWorkspace({ directory: join(directory, 'science'), corpus: read('wolves.json'),
      artifacts: join(data, 'artifacts') });
    this.archive = new ResearchIndex(null, read('demo.json'), { db: database(':memory:') });
    this.queue = new DeskQueue(database(join(directory, 'desk.sqlite')), clock);
    this.worker = worker;
    this.speech = speech;
    this.send = send;
  }

  status() {
    return { version: 1, mode: 'local-demo', examples, verdicts, channels, issueCount,
      isolated: !!this.worker, ...this.queue.snapshot() };
  }

  async command(input) {
    if (input.action === 'plan' || input.action === 'submit') {
      const plan = await planCommand(input, this.science.study.claims(), this.speech);
      if (input.action === 'plan') return plan;
      if (plan.confirmation !== input.confirmation) throw new WorkspaceError('Подтвердите текущий план.', 409);
      const id = this.queue.create(input.id, plan.spec);
      return { id };
    }
    this.queue.control(input.id, input.action, input.cursor, release);
    return { id: input.id };
  }

  async execute(job) {
    const { spec, cursor } = job;
    if (spec.version !== 1) throw new WorkspaceError('Неизвестная версия задания.');
    if (spec.profile === 'isolated' && spec.kind === 'check') return inspect(this.worker);
    if (spec.profile !== 'open') throw new WorkspaceError('Профиль недоступен.');
    if (spec.kind === 'check') return check(this.science, job);
    if (spec.kind === 'search') return search(spec.query, [this.science.index, this.archive]);
    if (spec.kind === 'watch' && cursor < issueCount) {
      return { ...updateWatch(job.result, bulletin(this.archive, cursor)), again: cursor + 1 < issueCount };
    }
    throw new WorkspaceError('Неизвестная задача.');
  }

  async step() {
    const job = this.queue.claim('jobs');
    if (job) {
      try { this.queue.finish(job, await this.execute(job)); }
      catch (error) { this.queue.failed('jobs', job, error instanceof WorkspaceError); }
    }
    await this.queue.deliver(this.send);
  }

  tick() {
    this.running ??= this.step().finally(() => { this.running = null; });
    return this.running;
  }

  async close() {
    await this.running;
    this.queue.db.close();
    this.archive.db.close();
    this.science.close();
  }
}
