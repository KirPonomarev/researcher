import { sensitivity } from '../sensitivity.js';
import { stances, verdicts } from '../study.js';

export function publicationDate(source) {
  return source.publicationPrecision === 'year' ? source.published?.slice(0,4) : source.published;
}

// Keep three identities distinct: displayed publication, cited passage and
// underlying data. An erratum can be a second publication on the same data.
export function dossierFor(engine, query, claim) {
  const sources = new Map();
  for (const ref of claim.evidence) {
    const page = engine.citation(ref.sourceId,ref.page);
    if (!page || page.version !== ref.version || (ref.digest && page.digest !== ref.digest)) {
      throw new Error('Фрагмент не совпадает с версией источника. Обновите дело.');
    }
    if (!sources.has(ref.sourceId)) {
      sources.set(ref.sourceId,{
        number:sources.size + 1, id:ref.sourceId, title:page.title, publisher:page.publisher,
        published:publicationDate(page), version:page.version, digest:page.digest, doi:ref.doi,
        coverage:page.coverage, passages:[]
      });
    }
    sources.get(ref.sourceId).passages.push({
      page:ref.page, label:page.label, method:page.method, url:page.url,
      artifactPage:page.artifactPage, text:page.text, stance:ref.stance, note:ref.note,
      status:ref.lineageStatus, roots:[...new Set(ref.lineageRoots || [])]
    });
  }
  const { id, revision, revisionDate, statement, question, reasoning, verdict, horizon } = claim;
  return { schema:'researcher.dossier/1', study:engine.case.title, query,
    assessment:{ id, revision, revisionDate, statement, question, reasoning, verdict, horizon },
    sources:[...sources.values()] };
}

export function evidenceLabel(source) {
  if (/^(поправка|erratum|correction)/iu.test(source.title)) return source.title;
  const author = source.publisher?.split(' · ')[0] || source.title;
  return [author,source.published?.slice(0,4)].filter(Boolean).join(', ');
}

// A counterfactual removes every reference that depends on a chosen root.
// Missing lineage is explicit and never promoted to independent evidence.
export function dependencies({ sources, assessment }) {
  const refs = sources.flatMap(source => source.passages.map(p => ({
    ...p, key:source.id+'/'+p.page, source:source.number
  })));
  const roots = [...new Set(refs.flatMap(p => p.roots))];
  return roots.map(root => {
    const affected = [...new Set(refs.filter(p => p.roots.includes(root)).map(p => p.source))];
    const [impact] = sensitivity([{ id:assessment.id, refs }],root);
    return { root, sourceNumbers:affected, ...impact, total:refs.length };
  });
}

export function textReport({ study, query, assessment:a, sources }) {
  const paragraphs = [
    study, query, a.question !== query && a.question,
    'Редакция ' + a.revision + ' · ' + a.revisionDate,
    a.statement, verdicts[a.verdict], a.reasoning, a.horizon
  ];
  for (const source of sources) {
    paragraphs.push([`[${source.number}] ${source.title}`, source.publisher,
      source.published, 'Версия ' + source.version, source.doi, source.coverage,
      source.digest && 'SHA-256 ' + source.digest].filter(Boolean).join('\n'));
    for (const p of source.passages) {
      paragraphs.push([p.label, stances[p.stance], p.note, p.url].filter(Boolean).join('\n'));
    }
  }
  return paragraphs.filter(Boolean).join('\n\n');
}
