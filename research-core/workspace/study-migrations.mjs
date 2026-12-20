import { WorkspaceError } from '../storage/primitives.mjs';

// A binding belongs to the local file, not to an exported dossier. Restores
// start with a fresh ID. Legacy databases acquire their binding on first open.
export function bindWorkspace(db, workspaceId) {
  if (db.selectValue('PRAGMA user_version') > 3) {
    throw new WorkspaceError('Эта папка требует более новой версии приложения.', 409);
  }
  db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS workspace_identity (slot INTEGER PRIMARY KEY CHECK(slot=1), studyId TEXT NOT NULL)');
    db.exec({ sql:'INSERT OR IGNORE INTO workspace_identity VALUES (1,?)', bind:[workspaceId] });
    if (db.selectValue('SELECT studyId FROM workspace_identity WHERE slot=1') !== workspaceId) {
      throw new WorkspaceError('Файл данных принадлежит другому исследованию.', 409);
    }
  });
}

export function migrateBibliography(workspace) {
  // Correct only the two known seed records. Released reports and frozen
  // evidence retain their original bytes and historical group names.
  workspace.index.db.transaction(() => {
    for (const [sourceId, doi] of [['joly-2004','10.1007/s00442-004-1633-0'],['joly-erratum-2005','10.1007/s00442-004-1802-1']]) {
      const old = 'joly-messier-saskatchewan-moose';
      const row = workspace.index.db.selectObject('SELECT * FROM study_bibliography WHERE sourceId=? AND doi=? AND datasetKey=?', [sourceId,doi,old]);
      if (!row) continue;
      workspace.index.write('UPDATE study_bibliography SET datasetKey=? WHERE sourceId=?', ['joly-messier-quebec-moose', sourceId]);
      workspace.study.logAction({ kind: 'cataloged', actor: 'Миграция 3', sourceId,
        note: 'Исправлена метка ' + old + '. В таблице 1 указан Квебек. Саскачеван относится к университету авторов. DOI 10.1007/s00442-004-1802-1.' });
    }
  });
}
