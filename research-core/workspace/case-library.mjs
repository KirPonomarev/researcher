import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planFor } from '../protocol.mjs';

export const dataRoot = fileURLToPath(new URL('../../data/', import.meta.url));
const slug = /^[a-z0-9][a-z0-9-]{0,71}$/;
const read = file => JSON.parse(readFileSync(file, 'utf8'));

function requireField(condition, message) {
  if (!condition) throw new Error('Каталог исследований · ' + message);
}

export function validateCatalog(catalog) {
  requireField(catalog?.version === 1 && Array.isArray(catalog.cases), 'неизвестный формат.');
  const keys = new Set(), files = new Set(['catalog.json']), studies = new Set();
  for (const entry of catalog.cases) {
    const { key, label, file, studyId, artifacts } = entry;
    requireField(typeof key === 'string' && slug.test(key) && !keys.has(key), 'проверьте ключ ' + key);
    requireField(typeof label === 'string' && label.trim(), 'нет подписи у ' + key);
    requireField(typeof file === 'string' && /^[a-z0-9-]+\.json$/.test(file) && !files.has(file), 'проверьте файл ' + file);
    if (studyId !== null) {
      requireField(typeof studyId === 'string' && slug.test(studyId) && !studies.has(studyId),
        'проверьте идентификатор дела ' + studyId);
      studies.add(studyId);
    }
    requireField(Array.isArray(artifacts) && artifacts.every(name => typeof name === 'string' && /^[a-z0-9-]+\.pdf$/.test(name)) &&
      new Set(artifacts).size === artifacts.length, 'некорректный список оригиналов ' + key);
    keys.add(key);
    files.add(file);
  }
  requireField(keys.has(catalog.defaultCase) && keys.has(catalog.legacyCase), 'нет стартового дела или архива.');
  return catalog;
}

export function validateCase(entry, corpus) {
  const check = (condition, message) => requireField(condition, entry.key + ' · ' + message);
  check(corpus?.case?.title && ['sources','entities','relations','events'].every(k => Array.isArray(corpus[k])),
    'отсутствуют обязательные разделы.');
  const assets = corpus.sources.map(s => s.artifact).filter(Boolean);
  check(assets.length === entry.artifacts.length && entry.artifacts.every(name => assets.includes(name)),
    'список оригиналов расходится с каталогом.');
  const ids = new Set();
  for (const s of corpus.sources) {
    check(s.id && !ids.has(s.id) && Array.isArray(s.pages) && s.pages.length && s.pages.every(p => p.text?.trim() && p.label),
      'источник без текста или с повторным идентификатором ' + s.id);
    ids.add(s.id);
  }
  if (entry.studyId === null) {
    check(!corpus.study, 'для научного дела нужен studyId.');
    return;
  }
  const { study, claims } = corpus;
  check(study?.id === entry.studyId && study.question && study.title && Array.isArray(claims),
    'дело не совпадает с описью.');
  const plans = study.hypotheses ?? {};
  const declared = new Set(claims.map(c => c.id));
  check(declared.size === claims.length && Object.keys(plans).every(id => declared.has(id)), 'проверьте список тезисов.');
  const aliases = new Map();
  for (const claim of claims) {
    const plan = plans[claim.id] ?? {};
    check(claim.revisions?.length && claim.revisions.every(row => row.reasoning?.trim() && Array.isArray(row.evidence)),
      'проверьте редакции тезиса ' + claim.id);
    planFor(claim, plan);
    const parents = new Set([claim.id]);
    for (let id = plan.parentId; id; id = plans[id]?.parentId) {
      check(declared.has(id) && !parents.has(id), 'нет родителя или замкнутый путь у ' + claim.id);
      parents.add(id);
    }
    check(Array.isArray(plan.aliases ?? []), 'нужен список вопросов у ' + claim.id);
    for (const question of [claim.question, claim.statement, plan.title ?? claim.category, ...(plan.aliases ?? [])]) {
      const phrase = typeof question === 'string' && question.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ');
      check(phrase && (!aliases.has(phrase) || aliases.get(phrase) === claim.id), 'неоднозначный вопрос ' + question);
      aliases.set(phrase, claim.id);
    }
  }
}

export function readLibrary(directory = dataRoot) {
  const catalog = validateCatalog(read(join(directory, 'catalog.json')));
  const entries = catalog.cases.map(entry => {
    const corpus = read(join(directory, entry.file));
    validateCase(entry, corpus);
    return { ...entry, corpus };
  });
  const primary = entries.find(e => e.key === catalog.defaultCase);
  const seeds = [primary, ...entries.filter(e => e !== primary)].filter(e => e.studyId).map(e => e.corpus);
  return { directory, catalog, entries, seeds, artifacts: join(directory, 'artifacts') };
}
