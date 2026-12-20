import { DatabaseSync } from 'node:sqlite';
import { sha } from '../research-core/storage/primitives.mjs';
import { randomBytes } from 'node:crypto';
import { readdirSync,statSync,statfsSync } from 'node:fs';
import { join } from 'node:path';

// Count the entire state tree conservatively, including guest histories and
// WALs. The cache yields space first. Reports and queues must never be evicted.
export function roomForCache(path) {
  function used(folder) {
    return readdirSync(folder,{withFileTypes:true}).reduce((total,entry)=>{
      const name=join(folder,entry.name);
      return total+(entry.isDirectory()?used(name):entry.isFile()?statSync(name).size:0);
    },0);
  }
  try {
    const fs=statfsSync(path);
    return fs.bavail*fs.bsize>2_000_000_000 && used(path)<1_990_000_000;
  } catch { return false; }
}

export function storeSources(state,docs,capacity=350) {
  if(!docs.length) return;
  let salt=state.get('library-salt');
  if(!salt) {
    salt=randomBytes(24).toString('hex');
    state.set('library-salt',salt);
  }
  const time=state.clock();
  state.db.transaction(()=>{
    for(const doc of docs) {
      if(!doc.url || doc.upload) continue;
      const key=sha(salt+doc.url+' '+doc.digest);
      const data=state.codec.encode('library/'+key,JSON.stringify(doc));
      state.write('INSERT OR REPLACE INTO library VALUES(?,?,?)',key,time,data);
    }
    state.write('DELETE FROM library WHERE k IN (SELECT k FROM library ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET ?)',capacity);
  });
}

// Never persist an unencrypted FTS index. Rebuild a bounded, per-chat index
// on demand and drop it before returning the selected passages.
export function searchArchive(state,question) {
  const tokens=question.toLowerCase().match(/[\p{L}\d]{2,}/gu)?.slice(0,10);
  if(!tokens?.length) return 'Введите слова для поиска. Например, /archive климат';
  const db=new DatabaseSync(':memory:');
  try {
    db.exec("PRAGMA temp_store=MEMORY; CREATE VIRTUAL TABLE docs USING fts5(title, body, url UNINDEXED, stamp UNINDEXED)");
    const add=db.prepare('INSERT INTO docs VALUES(?,?,?,?)');
    for(const r of state.db.selectObjects('SELECT * FROM library ORDER BY at DESC LIMIT 350')) {
      const d=JSON.parse(state.codec.decode('library/'+r.k,r.payload));
      add.run(d.title,d.text,d.url,new Date(r.at).toISOString().slice(0,10));
    }
    const rows=db.prepare("SELECT title,url,stamp,snippet(docs,1,'','','…',24) AS part FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT 5")
      .all(tokens.map(w=>'"'+w+'"*').join(' AND '));
    if(!rows.length) return 'В сохранённых источниках совпадений нет. Попробуйте меньше слов.';
    return ['Архив источников · дата сохранения',...rows.map(r=>
      r.stamp+' · '+r.title.slice(0,100)+'\n'+r.part.slice(0,220)+'\n'+(r.url.length<=360?r.url:new URL(r.url).origin))].join('\n\n');
  } finally { db.close(); }
}
