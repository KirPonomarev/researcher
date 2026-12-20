import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { LocalWorkspace } from '../research-core/workspace/local-workspace.mjs';
import { contextFor, localReviewer, validateResponse } from '../research-core/review.mjs';
import { sensitivity } from '../src/sensitivity.js';

const corpus = JSON.parse(readFileSync(new URL('../data/wolves.json',import.meta.url)));
const directory = mkdtempSync(join(tmpdir(),'researcher-eval-'));
const w = new LocalWorkspace({ directory, corpus, artifacts: fileURLToPath(new URL('../data/artifacts/',import.meta.url)) });
try {
  const run = await w.lab.execute(w.lab.prepare({ limits:{ rounds:3 } }));
  assert.equal(run.state,'completed',run.error);
  const claims = w.study.claims();
  const results = [];
  const check = (name, value) => results.push({ name, passed:Boolean(value) });
  const targets = claims.map(claim => ({id:claim.id, expected:claim.verdict,
    actual:run.result.find(item => item.id === claim.id).verdict }));
  check('Согласованность с текущими редакциями на подготовленном корпусе',targets.every(t=>t.expected===t.actual));
  check('Повтор из сохранённых ответов', (await w.lab.replay(run.id)).matched);
  check('Результаты остались предложениями', w.reports().length===0 && run.decisions.length===0);
  const packet = run.packet;
  const branch = id => structuredClone(packet.branches.find(item=>item.id===id));
  const select = branch('wolf-selection');
  const blind = contextFor(packet,select,'researcher',1);
  check('Первый рецензент не получает редакторский вердикт или разметку',blind.annotations.length===0 &&
    !Object.hasOwn(blind,'verdict') && !Object.hasOwn(blind,'reasoning'));
  const forged = await localReviewer(blind);
  forged.citations = [{ key:blind.passages[0].key, quote:'Цитата, которой в работе нет.' }];
  function rejected(fn) {
    try { fn(); return false; } catch { return true; }
  }
  check('Вымышленная цитата отклонена', rejected(()=>validateResponse(blind, forged)));
  const mechanism = branch('wolf-manipulation');
  const arbiter = contextFor(packet,mechanism,'arbiter',1);
  const wrong = { ...await localReviewer(arbiter), verdict:'supported' };
  const echo = contextFor(packet,mechanism,'arbiter',1,[wrong,wrong,wrong]);
  check('Три одинаковые ошибки не подтверждают механизм',rejected(()=>validateResponse(echo,wrong)));
  const transfer = mechanism.refs.find(ref=>ref.sourceId==='meyer-2022');
  transfer.stance='supports';
  const after = await localReviewer(contextFor(packet,mechanism,'arbiter',1));
  check('Перенос между паразитами ограничен протоколом',after.verdict==='unproven');
  const group = branch('lung-parasite').refs.find(ref=>ref.sourceId==='joly-2004').roots[0];
  const impact = sensitivity(packet.branches,group);
  check('Оригинал и поправка исключаются вместе',impact.find(i=>i.id==='lung-parasite').removed.includes('joly-erratum-2005/1'));
  check('Выводы по неподвижной части корпуса сохранены',!impact.find(i=>i.id==='wolf-selection').affected);
  select.refs.push({...select.refs.pop(),stance:'refutes'});
  const conflict = await localReviewer(contextFor(packet,select,'arbiter',1));
  check('При противоречии нужен отдельный разбор',conflict.action==='reconcile');
  const report = { scope:'Регрессия локальных правил на размеченных данных. Не измеряет качество языковых моделей.',
    corpus:packet.version.digest, steps:run.receipts.length, targets, checks:results,
    passed:results.filter(r=>r.passed).length, total:results.length };
  if (process.argv[2]==='--report') writeFileSync(process.argv[3],JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  assert.equal(report.passed,report.total);
} finally {
  w.close();
  rmSync(directory,{recursive:true,force:true});
}
