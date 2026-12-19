import { offlinePorts } from '../scripts/research-ports.mjs';
import { now, text, WorkspaceError } from '../scripts/workspace-primitives.mjs';
import { candidate } from './discovery.mjs';
import { hash } from './protocol.mjs';

// Future channel and worker adapters can only submit material for screening.
// The cursor advances in the same transaction as the queue; racing deliveries
// cannot overwrite a newer checkpoint.
export class ProposalBridge {
  constructor(workspace, ports = offlinePorts) {
    this.workspace = workspace;
    this.ports = ports;
    workspace.index.db.exec(`CREATE TABLE IF NOT EXISTS port_batches(
      requestId TEXT PRIMARY KEY, stream TEXT NOT NULL, port TEXT NOT NULL, created TEXT NOT NULL,
      cursor TEXT, response TEXT NOT NULL, digest TEXT NOT NULL
    )`);
  }

  async poll(id, { consent, question, sourceIds = [], maxItems = 10 }) {
    const { index, monitor, workspaceId } = this.workspace;
    if (!this.ports.status().find(p => p.id === id)?.enabled) throw new WorkspaceError('Адаптер выключен.',409);
    if (consent !== true) throw new WorkspaceError('Нужно явно разрешить передачу задания.',403);
    if (!Array.isArray(sourceIds) || sourceIds.length > 30 || sourceIds.some(key =>
      typeof key !== 'string' || !index.db.selectValue('SELECT 1 FROM sources WHERE id=?',[key]))) {
      throw new WorkspaceError('Проверьте выбранные источники.');
    }
    const query = text(question, 256, 'вопрос');
    const stream = hash([workspaceId, id, query, sourceIds, maxItems]);
    const latest = () => index.db.selectObject('SELECT requestId,cursor FROM port_batches WHERE stream=? ORDER BY rowid DESC LIMIT 1',[stream]);
    const before = latest();
    if (before && !before.cursor) return {state:'complete',added:0};
    const reply = await this.ports.run(id,{ workspaceId,question:query,sourceIds,maxItems,cursor:before?.cursor });
    const records = reply.items.map(item => ({
      ...candidate({ title:item.title, url:item.url, abstractText:item.summary },id),
      external:item.externalId, key:hash([id,item.externalId]),kind:item.kind
    }));
    return index.db.transaction(() => {
      if (latest()?.requestId !== before?.requestId) throw new WorkspaceError('Позиция опроса уже изменилась.',409);
      if (before && before.cursor === reply.cursor) throw new WorkspaceError('Адаптер повторил позицию выдачи.',409);
      const event = monitor.ingest(id,query,{items:records,total:records.length});
      index.write('INSERT INTO port_batches VALUES(?,?,?,?,?,?,?)',
        [reply.requestId,stream,id,now(),reply.cursor,JSON.stringify(reply),hash(reply)]);
      return {state:'review-required',requestId:reply.requestId,added:event.added};
    });
  }
}
