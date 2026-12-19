import { sha, WorkspaceError } from '../../scripts/workspace-primitives.mjs';

// Offline boundary. No path supplied by a collector is ever opened on the host.
// A digest is an integrity check only. No raw fields or model-generated copy
// may cross into the bot, even after the editor approves this exercise.
const exercise = 'terminal-date';
const approvedText = 'Анонимное сообщение о дате сделки не подтверждено. Запросите подписанный акт и сверьте дату с реестром.';
const invalid = () => { throw new WorkspaceError('Изолированное задание заблокировано.', 409); };

export const fixtureWorker = {
  collect({ topic }) {
    if (topic !== exercise) invalid();
    const bytes = Buffer.from('Учебное анонимное сообщение. Утверждается, что доля перешла 4 марта. Подтверждающих документов нет.');
    return { manifest: [{ path: 'report.txt', size: bytes.length, sha256: sha(bytes) }], bytes };
  },
  classify({ text }) {
    return { tag: /4 марта/u.test(text) ? 'date-claim' : 'unknown' };
  }
};

export function inspectEnvelope({ manifest, bytes }) {
  if (!Array.isArray(manifest) || manifest.length !== 1 || !Buffer.isBuffer(bytes)) invalid();
  const entry = manifest[0];
  if (entry?.path !== 'report.txt' || bytes.length < 1 || bytes.length > 16_384 ||
      bytes.length !== entry.size || sha(bytes) !== entry.sha256) invalid();
  const text = bytes.toString('utf8');
  if (text.includes('\uFFFD') || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)) invalid();
  return { text, digest: entry.sha256 };
}

export async function inspect(worker) {
  if (!worker?.collect || !worker?.classify) invalid();
  const { text, digest } = inspectEnvelope(await worker.collect({ topic: exercise }));
  const answer = await worker.classify({ text });
  if (answer?.tag !== 'date-claim' || Object.keys(answer).length !== 1) invalid();
  return { review: true, note: 'Целостность проверена · требуется решение редактора',
    result: { tag: answer.tag, digest, summary: approvedText } };
}

export function release(result) {
  if (result?.tag !== 'date-claim' || result.summary !== approvedText) invalid();
  return approvedText;
}
