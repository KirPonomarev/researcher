import { sha, text, WorkspaceError } from '../scripts/workspace-primitives.mjs';

export const hash = value => sha(JSON.stringify(value));
export const designs = ['observation', 'definition', 'proxy', 'mechanism'];
const stop = /^(котор|может|влияет|каки|изменя|почему|среди|более|этот|после|когда|можно|гипот|есть|эта|what|with|does|this|from|that)/iu;

function terms(str) {
  return [...new Set((str.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [])
    .filter(word => !stop.test(word)).map(word => /[а-яё]/u.test(word) ? word.slice(0, 5) : word))];
}

// Draft questions only. Splitting on syntactic boundaries is not semantic inference.
export function decompose(question) {
  return question.split(/(?:[?;\n]+|\s+(?:и|или)\s+(?=(?:как|что|где|почему|сколько|влия|меня|повыша|есть ли)))/iu)
    .map(part => part.trim().replace(/,$/, '')).filter(Boolean).slice(0, 12)
    .map(part => part.slice(0, 498) + '?');
}

export function planFor(claim, input = {}) {
  const keys = terms(claim.question + ' ' + claim.statement);
  const design = input.design || (/управля|вызыва|приводит к|causes?/i.test(claim.statement) ? 'mechanism' : 'observation');
  const label = (name, fallback, size) => text(input[name] ?? fallback, size, name);
  const alternative = label('alternative', 'Наблюдение может объясняться отбором случаев или другим фактором.', 900);
  const test = label('test', 'Сравнить сопоставимые группы и найти независимую проверку в границах тезиса.', 900);
  const queries = input.queries ?? [keys.slice(0, 2).join(' ') || claim.question.slice(0, 120),
    [keys[0], 'огранич'].filter(Boolean).join(' '), keys.slice(-1).join(' ') || 'сравнен'];
  if (!designs.includes(design) || !test || !alternative || !Array.isArray(queries) || queries.length !== 3 ||
    queries.some(q => !/[\p{L}\d]/u.test(text(q, 180, 'запрос')))) throw new WorkspaceError('Нужно задать альтернативу, тест и три поисковых запроса.');
  const exclusions = input.exclusions ?? [];
  if (!Array.isArray(exclusions) || exclusions.length > 12) throw new WorkspaceError('Допустимо до 12 исключений.');
  return { title: label('title', claim.category, 120) || claim.category, design, alternative, test,
    exclusions: exclusions.map(word => text(word, 100, 'ограничение переноса')).filter(Boolean),
    parentId: input.parentId ? text(input.parentId, 81, 'родительский тезис') : null, queries: queries.map(q => q.trim()) };
}

export function protocol(workspace, claim) {
  const row = workspace.index.db.selectObject('SELECT version, plan FROM lab_protocols WHERE claimId=? ORDER BY version DESC LIMIT 1', [claim.id]);
  return { version: row?.version ?? 0, ...planFor(claim, row ? JSON.parse(row.plan) :
    workspace.corpus.study.hypotheses?.[claim.id]) };
}

export function branches(workspace) {
  const { study } = workspace;
  const lineage = study.lineage();
  const sources = new Map(lineage.sources.map(row => [row.sourceId, row]));
  return study.claims().map(claim => ({
    id: claim.id, question: claim.question, statement: claim.statement, horizon: claim.horizon,
    revision: claim.revision, plan: protocol(workspace, claim),
    refs: claim.evidence.map(({ sourceId, page, stance, note, title, label }) => {
      const current = sources.get(sourceId);
      return { key: sourceId + '/' + page, sourceId, page, stance, note, title, label,
        roots: current.lineageRoots, status: current.lineageStatus };
    })
  }));
}

export function corpusVersion(workspace) {
  const { sources, links } = workspace.study.lineage();
  const manifest = sources.map(source => {
    const { pages, ...record } = workspace.index.source(source.sourceId);
    return { id: record.id, version: record.version, sha: record.digest,
      projection: hash([record, pages]), group: source.lineageGroup, status: source.lineageStatus, doi: source.doi };
  });
  return { manifest, links, digest: hash([manifest, links]) };
}

function excerpt(index, id, page, query = '') {
  const row = index.db.selectObject(`SELECT s.title,s.version,s.digest,s.local,s.kind,s.coverage,
    coalesce(nullif(p.url,''),s.url) AS citationUrl,p.* FROM sources s
    JOIN pages p ON p.sourceId=s.id WHERE s.id=? AND p.page=?`, [id, page]);
  if (!row?.text.trim()) throw new WorkspaceError('Не найден текст свидетельства.', 409);
  const material = row.method === 'ocr' ? 'ocr' : row.method === 'native' || row.local ? 'original' :
    row.method === 'metadata' ? 'metadata' : 'note';
  const lower = row.text.toLowerCase();
  const at = terms(query).map(term => lower.indexOf(term)).find(i => i >= 0);
  const start = Math.max(0, (at ?? 0) - 65);
  const quote = row.text.slice(start, start + 700).trim() || row.text.trim().slice(0, 700);
  return { key: id + '/' + page, sourceId: id, page, label: row.label, title: row.title, material,
    version: row.version, digest: row.digest, hash: sha(row.text), quote, offset: row.text.indexOf(quote),
    artifactPage: row.artifactPage, url: row.citationUrl, abstract: /аннотаци|abstract/i.test(row.label) };
}

export function collect(workspace, branch, version, rounds) {
  const { index } = workspace;
  const paths = ['primary', 'adverse', 'alternative'];
  const searches = branch.plan.queries.map((query, i) => {
    const matches = index.search({ query, limit: 41 });
    return { query, route: paths[i], truncated: matches.length > 40,
      hits: matches.slice(0, 40).map(({ id, page, score }) => ({ key: id + '/' + page, id, page, score })) };
  });
  const selected = new Map();
  for (const ref of branch.refs) selected.set(ref.key, excerpt(index, ref.sourceId, ref.page));
  // Store every address, but bound the passages that go into the review context.
  for (const search of searches) {
    for (const hit of search.hits.slice(0, 4)) {
      if (!selected.has(hit.key)) selected.set(hit.key, excerpt(index, hit.id, hit.page, search.query));
    }
  }
  const ids = new Set([...selected.values()].map(item => item.sourceId));
  const links = version.links.filter(link => ids.has(link.sourceId) || ids.has(link.targetId));
  const neighbors = [...new Set(links.flatMap(link => [link.sourceId, link.targetId]))].filter(id => !ids.has(id));
  for (const id of neighbors.slice(0, 6)) selected.set(id + '/1', excerpt(index, id, 1));
  // Pin a separate, bounded pool for follow-up. Later rounds can only access
  // these passages, even if the live FTS index changes in the meantime.
  const followup = [];
  if (rounds > 1) {
    const planned = terms(branch.plan.test + ' ' + branch.plan.alternative);
    const original = new Set(terms(branch.plan.queries.join(' ')));
    const probes = planned.filter(word => word.length >= 4 && !original.has(word));
    const ranked = new Map();
    for (const word of probes.slice(0, 12)) {
      const hits = index.search({ query: word, limit: 12 });
      followup.push({ query: word, hits: hits.map(hit => hit.id + '/' + hit.page) });
      hits.forEach(({ id, page }, i) => {
        const key = id + '/' + page;
        if (selected.has(key)) return;
        const candidate = ranked.get(key) ?? { id, page, key, score: 0, terms: [] };
        candidate.terms.push(word);
        candidate.score += 1 / (10 + i);
        ranked.set(key, candidate);
      });
    }
    for (const hit of [...ranked.values()].sort((a,b) => b.score - a.score).slice(0, 4)) {
      selected.set(hit.key, { ...excerpt(index, hit.id, hit.page, hit.terms.join(' ')), followup: hit.terms });
    }
  }
  const passages = [...selected.values()];
  const linked = new Set(branch.refs.map(ref => ref.key));
  return { ...branch, passages, searches, followup, links, candidates: passages.filter(p => !linked.has(p.key)).map(p => p.key) };
}

export function capture(workspace, ids, limits, origin) {
  const all = branches(workspace);
  const selected = ids == null ? all : all.filter(branch => ids.includes(branch.id));
  if (!selected.length || selected.length > 24 || (ids && selected.length !== ids.length)) {
    throw new WorkspaceError('Выберите от 1 до 24 разных тезисов текущего дела.');
  }
  const version = corpusVersion(workspace);
  const study = workspace.corpus.study;
  const packet = {
    format: 1, engine: 'review-rules/1', question: study.question, scope: study.scope, protocol: study.protocol,
    version, limits, origin, branches: selected.map(branch => collect(workspace, branch, version, limits.rounds))
  };
  if (Buffer.byteLength(JSON.stringify(packet)) > 6_000_000) throw new WorkspaceError('Слишком большой пакет. Сузьте выбор тезисов.');
  return packet;
}
