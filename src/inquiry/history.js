// Persistent metadata only. Never persist fragments, generated HTML, drafts,
// API responses or the workspace itself in the question log.
export const historyLimit = 60;
export const queryKey = query => query.trim().replace(/\s+/gu,' ').normalize('NFC').toLowerCase();
const text = value => typeof value === 'string' ? value.trim().slice(0,256) : '';
const integer = n => Number.isSafeInteger(n) && n > 0 ? n : 0;

export function describeResult({ claim, hits }) {
  return { claimId:claim?.id ?? '', revision:claim?.revision ?? 0, count:claim ? claim.evidence.length : hits.length };
}

export function changeNote(previous, result) {
  if (!previous) return '';
  const next = describeResult(result);
  if (next.claimId !== previous.claimId) {
    return next.claimId ? 'Теперь для этого вопроса есть другая редакционная оценка.'
      : 'Прежняя оценка больше не соответствует этому запросу.';
  }
  if (next.revision !== previous.revision) {
    return `Редакция изменилась с ${previous.revision} на ${next.revision}. Ниже текущая оценка.`;
  }
  if (!next.claimId && next.count !== previous.count) {
    return `Число найденных фрагментов изменилось с ${previous.count} до ${next.count}.`;
  }
  return '';
}

function clean(item) {
  const query = text(item?.query);
  const at = integer(item?.at);
  if (!query || !at || at > 8640000000000000) return null;
  return { query, at, claimId:text(item.claimId), revision:integer(item.revision), count:integer(item.count) };
}

export function reduceHistory(state, action = {}) {
  const paused = state?.paused === true;
  const rows = new Map();
  if (Array.isArray(state?.rows)) {
    for (const raw of state.rows) {
      const row = clean(raw);
      if (row && !rows.has(queryKey(row.query))) rows.set(queryKey(row.query),row);
      if (rows.size >= historyLimit) break;
    }
  }
  if (action.type === 'clear') return { paused, rows:[] };
  if (action.type === 'pause') return { paused:Boolean(action.value), rows:[...rows.values()] };
  if (action.type === 'forget') rows.delete(queryKey(action.query));
  if (action.type === 'record' && !paused) {
    const row = clean(action.row);
    if (row) {
      rows.delete(queryKey(row.query));
      return { paused, rows:[row,...rows.values()].slice(0,historyLimit) };
    }
  }
  return { paused, rows:[...rows.values()] };
}

// Optimistic UI, serialized read/modify/write in IndexedDB. A stale tab cannot
// resurrect cleared rows on its next search, or overwrite another tab's work.
export async function connectHistory(storage, scope, warn) {
  const key = ['inquiry.v1',scope];
  let state = reduceHistory();
  let sequence = 0;
  let durable = Boolean(storage);
  if (durable) {
    try { state = reduceHistory(await storage.get('workspace',key)); }
    catch { durable = false; }
  }
  return {
    get value() { return state; },
    get durable() { return durable; },
    async apply(action) {
      state = reduceHistory(state, action);
      if (!durable) return;
      const ticket = ++sequence;
      try {
        const saved = await storage.update('workspace',key, latest => reduceHistory(latest,action));
        if (sequence === ticket) state = saved;
      } catch {
        durable = false;
        warn('Не удалось сохранить изменение истории. Старая история может остаться на устройстве.');
      }
    }
  };
}
