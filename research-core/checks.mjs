import { text, WorkspaceError } from '../scripts/workspace-primitives.mjs';

const requestOrigin = 'check-api/v1';
const limits = { rounds: 2, calls: 50, budget: 0 };

function requestKey(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(value)) {
    throw new WorkspaceError('Укажите идентификатор запроса.');
  }
  return value;
}

function requireLocal(routes) {
  if (!Object.values(routes).every(choices => choices.every(route => route.provider === 'local'))) {
    throw new WorkspaceError('Для этого API нужен локальный набор исследовательских ролей.', 409);
  }
}

function sourceUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    // У локальных материалов может не быть публичного адреса.
  }
  return null;
}

function findings(run) {
  return run.result.map(result => {
    const branch = run.packet.branches.find(item => item.id === result.id);
    const accepted = run.decisions.find(item => item.claimId === result.id);
    return {
      claimId: result.id, question: branch.question, statement: branch.statement,
      revision: branch.revision, protocolVersion: branch.plan.version,
      acceptedRevision: accepted?.revision ?? null,
      verdict: result.verdict, summary: result.summary, limitations: result.concerns,
      next: result.next, rounds: result.rounds, stop: result.stop,
      citations: result.citations.map(({ key, quote }) => {
        const passage = branch.passages.find(item => item.key === key);
        const reference = branch.refs.find(item => item.key === key);
        return {
          sourceId: passage.sourceId, version: passage.version, title: passage.title,
          page: passage.page, label: passage.label, url: sourceUrl(passage.url), quote,
          material: passage.material, abstract: passage.abstract,
          stance: reference?.stance ?? null, groups: reference?.roots ?? [],
          lineageStatus: reference?.status ?? null
        };
      })
    };
  });
}

function receipt(workspace, run) {
  return {
    version: 1, mode: 'local-corpus', workspaceId: workspace.workspaceId,
    requestId: run.packet.request.id, runId: run.id,
    state: run.state, updatedAt: run.updated, error: run.error,
    corpusDigest: run.packet.version.digest, resultSignature: run.signature,
    findings: run.result ? findings(run) : []
  };
}

function readRun(workspace, id) {
  const run = workspace.lab.store.findRequest(requestKey(id));
  if (!run || run.packet.origin !== requestOrigin) throw new WorkspaceError('Запрос не найден в этом деле.', 404);
  return run;
}

export function submitCheck(workspace, { requestId, claimIds }) {
  const id = requestKey(requestId);
  if (!Array.isArray(claimIds) || !claimIds.length || claimIds.length > 5) {
    throw new WorkspaceError('Выберите от одного до пяти тезисов.');
  }
  const ids = claimIds.map(value => text(value, 120, 'тезис')).sort();
  if (ids.includes('') || new Set(ids).size !== ids.length) {
    throw new WorkspaceError('Выберите разные тезисы текущего дела.');
  }
  requireLocal(workspace.lab.router.routes);
  const runId = workspace.lab.prepare({ ids, limits }, requestOrigin, { id, claimIds: ids });
  return receipt(workspace, workspace.lab.store.read(runId));
}

export function getCheck(workspace, id) {
  return receipt(workspace, readRun(workspace, id));
}

export async function executeCheck(workspace, id) {
  const run = readRun(workspace, id);
  if (['running', 'completed', 'blocked'].includes(run.state)) return receipt(workspace, run);
  requireLocal(run.packet.routes);
  requireLocal(workspace.lab.router.routes);
  return receipt(workspace, await workspace.lab.execute(run.id));
}
