import { WorkspaceError } from '../storage/primitives.mjs';

// Run the real laboratory. An automated recommendation is never accepted
// on behalf of the editor. Editorial revisions and proposals stay separate.
export async function runStudy(workspace, { issue = false } = {}) {
  const { lab, study } = workspace;
  const before = workspace.verify();
  if (!before.ok) throw new WorkspaceError(before.problems.join('\n'));
  const claims = study.claims();
  const id = lab.prepare({ limits:{ rounds:3 } });
  const run = await lab.execute(id);
  if (run.state !== 'completed') throw new WorkspaceError(run.error || 'Проверка не завершена.');
  const replay = await lab.replay(id);
  if (!replay.matched) throw new WorkspaceError('Повтор проверки дал другой результат.');
  const targets = claims.map(claim => {
    const branch = run.packet.branches.find(item => item.id === claim.id);
    const result = run.result.find(item => item.id === claim.id);
    return {
      id:claim.id, question:claim.question, design:branch.plan.design,
      editorial:claim.verdict, recommendation:result.verdict,
      references:branch.refs.length, roots:[...new Set(branch.refs.flatMap(ref => ref.roots))],
      searches:branch.searches.map(search => ({ query:search.query, hits:search.hits.length })),
      action:result.action, next:result.next
    };
  });
  const summary = {
    study:workspace.workspaceId, run:id, corpus:run.packet.version.digest,
    signature:replay.signature, steps:run.receipts.length, replayed:replay.matched,
    sources:before.sources, targets
  };
  if (!issue) return { summary, run };

  // Keep the search history and the published dossier consistent with the
  // queries reviewers actually ran. Do not copy automatic votes into claims.
  const queries = new Set(targets.flatMap(target => target.searches.map(search => search.query)));
  for (const query of queries) workspace.recordSearch({ query });
  const report = workspace.publish();
  const after = workspace.verify();
  if (!after.ok) throw new WorkspaceError(after.problems.join('\n'));
  return { summary:{...summary, report:report.id, digest:report.digest}, run, report };
}
