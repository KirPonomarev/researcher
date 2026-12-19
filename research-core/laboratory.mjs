import { day, now, text, WorkspaceError } from '../scripts/workspace-primitives.mjs';
import { branches, capture, corpusVersion, decompose, hash, planFor, protocol } from './protocol.mjs';
import { ModelRouter, limitsFor } from './model-router.mjs';
import { contextFor, panel, validateResponse } from './review.mjs';
import { RunLedger } from './ledger.mjs';
import { influentialRoots } from '../src/sensitivity.js';

async function deliberate(packet, branch, router, ledger) {
  let prior = [];
  let previous;
  let stop = 'limit';
  let decision;
  let rounds = 0;
  for (let round = 1; round <= packet.limits.rounds; round++) {
    const ask = (role, responses) => router.call(contextFor(packet, branch, role, round, responses), ledger);
    // A barrier includes failures. Never send a partial panel to the arbiter.
    const reviews = await Promise.allSettled(panel.map(role => ask(role, prior)));
    const failure = reviews.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
    const readings = reviews.map((r, i) => ({ ...r.value, role: panel[i] }));
    const synthesis = await ask('synthesis', readings);
    decision = await ask('arbiter', [...readings, { ...synthesis, role: 'synthesis' }]);
    rounds = round;
    const signature = hash([decision.verdict, decision.action, decision.next, [...decision.concerns].sort(),
      decision.citations.map(ref => ref.key).sort()]);
    if (!decision.concerns.length) { stop = 'clear'; break; }
    if (previous === signature) { stop = 'stable'; break; }
    previous = signature;
    prior = [...readings, { ...synthesis, role: 'synthesis' }, { ...decision, role: 'arbiter' }];
  }
  return { id: branch.id, revision: branch.revision, ...decision, rounds, stop };
}

export class Laboratory {
  constructor(workspace, { router = new ModelRouter(), clock } = {}) {
    this.workspace = workspace;
    this.router = router;
    this.store = new RunLedger(workspace.index, clock);
  }

  summary() {
    const items = branches(this.workspace);
    const facts = this.workspace.corpus.study.sourceFacts ?? {};
    const version = corpusVersion(this.workspace);
    const flags = [];
    for (const source of version.manifest) {
      const fact = facts[source.id];
      if (fact?.datasetKey && source.group !== 'dataset:' + fact.datasetKey) {
        flags.push({ sourceId: source.id, message: 'Географическая метка набора расходится с местом наблюдения.' });
      }
    }
    return { branches: items, roots: influentialRoots(items), runs: this.store.list(), facts, flags,
      corpus: version.digest, drafts: decompose(this.workspace.corpus.study.question), routes: this.router.routes };
  }

  savePlan(claimId, input) {
    const { index } = this.workspace;
    return index.db.transaction(() => {
      const all = branches(this.workspace);
      const claim = all.find(c => c.id === claimId);
      if (!claim || input.version !== claim.plan.version) throw new WorkspaceError('Протокол изменился. Обновите дело.', 409);
      const plan = planFor(claim, input);
      const visited = new Set([claimId]);
      let id = plan.parentId;
      while (id) {
        const parent = all.find(item => item.id === id);
        if (!parent || visited.has(id)) throw new WorkspaceError('Неверный родитель или цикл гипотез.');
        visited.add(id);
        id = parent.plan.parentId;
      }
      index.write('INSERT INTO lab_protocols VALUES(?,?,?,?)', [claimId, input.version + 1, JSON.stringify(plan), now()]);
      return protocol(this.workspace, claim);
    });
  }

  derive(parentId, input) {
    const { index, study } = this.workspace;
    return study.createClaim(input, { onCreate: claim => {
      if (parentId === claim.id || !index.db.selectValue('SELECT 1 FROM claims WHERE id=?', [parentId])) {
        throw new WorkspaceError('Проверьте исходный тезис.');
      }
      const plan = planFor(claim, { parentId });
      index.write('INSERT INTO lab_protocols VALUES(?,?,?,?)', [claim.id, 1, JSON.stringify(plan), now()]);
    } });
  }

  prepare({ ids, limits } = {}, origin = 'editor', request = null) {
    if (ids != null && !Array.isArray(ids)) throw new WorkspaceError('Нужен список тезисов.');
    return this.workspace.index.db.transaction(() => {
      if (request) {
        const previous = this.store.findRequest(request.id);
        if (previous) {
          if (hash(previous.packet.request) !== hash(request)) {
            throw new WorkspaceError('Идентификатор уже связан с другим запросом.', 409);
          }
          return previous.id;
        }
      }
      const packet = capture(this.workspace, ids, limitsFor(limits), origin);
      packet.routes = structuredClone(this.router.routes);
      if (request) packet.request = request;
      return this.store.create(packet);
    });
  }

  async execute(id) {
    const run = this.store.acquire(id);
    try {
      if (hash(run.packet.routes) !== hash(this.router.routes) || run.packet.engine !== 'review-rules/1') {
        throw new WorkspaceError('Версия правил или маршруты изменились. Начните новый запуск.');
      }
      const result = [];
      for (const item of run.packet.branches) {
        result.push(await deliberate(run.packet, item, this.router, this.store.forBranch(run, item.id)));
      }
      this.store.settle(run, result);
    } catch (error) {
      this.store.settle(run, null, error);
    }
    return this.store.read(id);
  }

  async recoverLocal() {
    const row = this.store.db.selectObject(`SELECT id FROM lab_runs WHERE state='pending'
      OR (state='running' AND expires<=?) ORDER BY rowid LIMIT 1`, [this.store.clock()]);
    if (!row) return;
    const run = this.store.read(row.id);
    if (!Object.values(run.packet.routes).every(routes => routes.every(r => r.provider === 'local'))) return;
    return this.execute(row.id);
  }

  async replay(id) {
    const run = this.store.read(id);
    if (!run.result) throw new WorkspaceError('Дождитесь завершения запуска.');
    const results = [];
    for (const branch of run.packet.branches) {
      const replay = {
        async call(input) {
          const receipt = run.receipts.find(r => r.claimId === branch.id && r.key === input.role + '/' + input.round && r.state === 'done');
          if (!receipt || receipt.prompt !== hash(input)) throw new WorkspaceError('Контекст сохранённого шага изменился.', 409);
          return validateResponse(input, receipt.output);
        }
      };
      results.push(await deliberate(run.packet, branch, replay));
    }
    return { matched: hash(results) === hash(run.result), results, signature: run.signature };
  }

  accept(id, { claimId, actor, note }) {
    const { index, study } = this.workspace;
    const who = text(actor, 120, 'редактор');
    const why = text(note, 1500, 'решение');
    if (!who || !why) throw new WorkspaceError('Укажите редактора и основание принятия.');
    return index.db.transaction(() => {
      const run = this.store.read(id);
      const packet = run.packet;
      const decision = run.result?.find(item => item.id === claimId);
      const branch = packet.branches.find(item => item.id === claimId);
      const current = branches(this.workspace).find(c => c.id === claimId);
      if (!decision || !branch || !current || run.state !== 'completed' ||
        run.receipts.some(step => !['rules','external'].includes(step.mode))) {
        throw new WorkspaceError('Нужен завершённый рабочий запуск.', 409);
      }
      if (hash(current.plan) !== hash(branch.plan) || branch.revision !== current.revision ||
        corpusVersion(this.workspace).digest !== packet.version.digest) {
        throw new WorkspaceError('Изменились дело, версия тезиса или протокол. Повторите проверку.', 409);
      }
      for (const ref of current.refs) {
        const source = index.source(ref.sourceId);
        if (source.digest) this.workspace.original(source.digest);
      }
      const revision = current.revision + 1;
      study.insertRevision(claimId, revision, { actor: who, verdict: decision.verdict,
        revisionDate: day(), evidence: current.refs, reasoning: why + ' ' + decision.summary + ' ' + decision.next });
      index.write('INSERT INTO lab_decisions VALUES (?,?,?,?)', [id, claimId, revision, now()]);
      study.logAction({ actor: who, kind: 'reviewed', claimId, note: 'Лаборатория · ' + id + ' · ' + why });
      return study.claims().find(item => item.id === claimId);
    });
  }

  forReport(claims) {
    const accepted = [];
    for (const claim of claims) {
      const ref = this.workspace.index.db.selectObject('SELECT * FROM lab_decisions WHERE claimId=? AND revision=?',
        [claim.id, claim.revision]);
      if (!ref) continue;
      const run = this.store.read(ref.runId);
      const branch = run.packet.branches.find(item => item.id === claim.id);
      accepted.push({ ...ref, signature: run.signature, input: run.digest, engine: run.packet.engine,
        plan: branch.plan, searches: branch.searches, followup: branch.followup, result: run.result.find(item => item.id === claim.id),
        routes: run.receipts.filter(r => r.claimId === claim.id).map(({ model, provider, mode, state, key }) =>
          ({ model, provider, mode, state, key })) });
    }
    return accepted;
  }
}
