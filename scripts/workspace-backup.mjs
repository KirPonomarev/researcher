import { WorkspaceError, digestPattern, now, putOriginal, sha } from './workspace-primitives.mjs';
import { labTables } from '../research-core/ledger.mjs';
import { monitorTables } from '../research-core/monitor.mjs';

export const backupLimit = 64 * 1024 * 1024;
const format = 'researcher-workspace';
const legacyOrder = [
  'sources', 'pages', 'entities', 'relations', 'events', 'evidence',
  'claims', 'claim_revisions', 'study_bibliography', 'study_source_links', 'claim_evidence', 'study_actions',
  'intake', 'intake_pages', 'intake_attempts', 'search_runs', 'study_reports', 'port_previews'
];
const order = [...legacyOrder, ...labTables, ...monitorTables];

function blobIds(tables) {
  return [...new Set([
    ...tables.sources.map(row => row.digest).filter(Boolean),
    ...tables.intake.map(row => row.id)
  ])].sort();
}

export function exportBackup(workspace) {
  const { db } = workspace.index;
  const tables = db.transaction(() => Object.fromEntries(order.map(name =>
    [name, db.selectObjects('SELECT * FROM ' + name + ' ORDER BY rowid')]
  )));
  let bytes = 0;
  const originals = blobIds(tables).map(digest => {
    const original = workspace.original(digest);
    bytes += original.length;
    if (bytes > backupLimit * 0.72) throw new WorkspaceError('Архив слишком большой для одного JSON-пакета.', 413);
    return { digest, bytes: original.toString('base64') };
  });
  const payload = {
    format, version: 2, createdAt: now(), workspaceId: workspace.workspaceId,
    case: workspace.corpus.case, study: workspace.corpus.study, tables, originals
  };
  const canonical = JSON.stringify(payload);
  if (Buffer.byteLength(canonical) > backupLimit - 1024) {
    throw new WorkspaceError('Архив слишком большой для одного JSON-пакета.', 413);
  }
  return { payload, sha256: sha(canonical) };
}

export function validateBackup(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WorkspaceError('Недопустимый архив.');
  const { payload, sha256 } = input;
  if (payload?.format !== format || ![1,2].includes(payload.version) || !digestPattern.test(sha256 ?? '')
    || !payload.study || !payload.case || !payload.tables || !Array.isArray(payload.originals)) {
    throw new WorkspaceError('Формат архивной копии не поддерживается.');
  }
  const canonical = JSON.stringify(payload);
  if (Buffer.byteLength(canonical) > backupLimit) throw new WorkspaceError('Архив превышает лимит.', 413);
  if (sha(canonical) !== sha256) throw new WorkspaceError('Контрольная сумма пакета не совпадает.');
  const expectedTables = payload.version === 1 ? legacyOrder : order;
  if (Object.keys(payload.tables).length !== expectedTables.length || !expectedTables.every(table => Array.isArray(payload.tables[table]))) {
    throw new WorkspaceError('Архив не содержит полного набора таблиц.');
  }
  for (const table of expectedTables) {
    if (payload.tables[table].some(row => !row || Array.isArray(row) || typeof row !== 'object')) {
      throw new WorkspaceError('Архив содержит некорректные записи.');
    }
  }
  const expected = new Set(blobIds(payload.tables));
  const originals = new Map();
  for (const entry of payload.originals) {
    if (!expected.has(entry?.digest) || !digestPattern.test(entry.digest) || typeof entry.bytes !== 'string'
      || originals.has(entry.digest)) throw new WorkspaceError('Состав оригиналов не совпадает с описью.');
    const bytes = Buffer.from(entry.bytes, 'base64');
    if (bytes.toString('base64') !== entry.bytes || sha(bytes) !== entry.digest) {
      throw new WorkspaceError('Повреждён оригинал в архивной копии.');
    }
    originals.set(entry.digest, bytes);
  }
  if (expected.size !== originals.size) throw new WorkspaceError('В архивной копии отсутствует оригинал.');
  if (payload.tables.study_reports.some(row => typeof row.snapshot !== 'string' || sha(row.snapshot) !== row.digest)) {
    throw new WorkspaceError('В архивной копии повреждён снимок досье.');
  }
  return { payload, originals, sha256 };
}

function loadTable(db, name, rows) {
  const columns = db.selectObjects('PRAGMA table_info(' + name + ')').map(info => info.name);
  if (!columns.length) throw new Error('В текущей версии отсутствует ожидаемая таблица.');
  if (rows.some(row => Object.keys(row).length !== columns.length || columns.some(column =>
    !Object.hasOwn(row, column) || (row[column] != null && typeof row[column] !== 'string' && !Number.isSafeInteger(row[column]))
  ))) throw new WorkspaceError('Структура записей не совпадает с форматом.');
  const sql = 'INSERT INTO ' + name + '(' + columns.join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')';
  for (const row of rows) db.exec({ sql, bind: columns.map(column => row[column]) });
}

export function restoreBackup(workspace, validated) {
  const { payload, originals } = validated;
  const { db } = workspace.index;
  if (db.selectValue('SELECT count(*) FROM sources') || db.selectValue('SELECT count(*) FROM claims')) {
    throw new WorkspaceError('Копия восстанавливается в отдельное, пустое дело.', 409);
  }
  for (const [digest, bytes] of originals) putOriginal(workspace.blobs, digest, bytes);
  db.transaction(() => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const name of order) loadTable(db, name, payload.tables[name] ?? []);
    db.exec(`
      UPDATE intake_attempts SET state = 'expired', expires = 0 WHERE state = 'running';
      UPDATE lab_runs SET token=NULL, expires=0, state='waiting' WHERE state IN ('running','pending');
      UPDATE watch_queries SET enabled=0;
      INSERT INTO search_index(rowid, title, text)
      SELECT p.id, s.title, p.text FROM pages p JOIN sources s ON s.id = p.sourceId;
    `);
    if (db.selectObjects('PRAGMA foreign_key_check').length) {
      throw new WorkspaceError('В архивной копии есть ссылки на отсутствующие записи.');
    }
  });
  return { originals: originals.size, sources: payload.tables.sources.length, reports: payload.tables.study_reports.length };
}
