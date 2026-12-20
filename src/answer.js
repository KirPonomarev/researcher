// The search index is local. A matching page is never itself a verdict.
const filler = new Set(`а в во из и или к ко на о об от по с со у для за при же ли что кто
  как когда где почему зачем правда это есть был была было были может могут какой какая какое какие
  каких какую чем том нужно мне пожалуйста найди проверь проверить покажи расскажи известно
  действительно является являются можно назвать такое такая такой такие про этот этом этой
  исследуй исследовать изучи объясни дай ответ
  the a an of in to for by with about and or is are was were do does did have has can
  when how what which why who where find show me please`.split(/\s+/));

function words(value) {
  return String(value ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

// SQLite already supports prefixes. Only shorten words after a literal search
// misses, retaining at least three letters and leaving identifiers alone.
function prefix(word) {
  if (/^[a-z]{5,}$/.test(word)) return word.replace(/^([a-z]{3,}?)(ing|ed|s)$/, '$1');
  if (!/^[а-яё]{4,}$/.test(word)) return word;
  const base = word.replace(/(?:[её]нн(?:ого|ые|ый|ая)|ени(?:ем|е|я|ю|и)|[яа][ею]т|ать|али|ого|ому|ыми|ами|ями|ой|ей|ых|их|ым|им|ый|ий|ая|ое|ые|ие|ов|ам|ом|ем|ах|ях|ую|[аяоуыиьею])$/, '');
  return base.length >= 3 ? base : word;
}

const stem = word => prefix(word.replaceAll('ё', 'е'));
function terms(value) {
  return new Set(words(value).filter(w => !filler.has(w)).map(stem));
}

// Monitoring uses a strict AND query. Select an editable phrase that actually
// occurs in the case rather than subscribing to an entire question verbatim.
export function watchKeywords(engine, query) {
  const tokens = [...new Set(words(query).filter(w => !filler.has(w)))].slice(0,10);
  if (!tokens.length || query.includes('"')) return query;
  const search = text => engine.search({query:text,limit:1}).length;
  if (tokens.length <= 2 && search(tokens.join(' '))) return tokens.join(' ');
  const ranked = tokens.map(word => ({ word, count:engine.search({query:word,limit:32}).length }))
    .filter(item => item.count).sort((a,b) => a.count-b.count);
  if (!ranked.length) return tokens.slice(0,2).join(' ');
  const [first, ...others] = ranked;
  const second = others.find(other => search(first.word+' '+other.word));
  return second ? first.word+' '+second.word : first.word;
}

export function relatedQuestions(engine, query) {
  const keys = [...terms(query)];
  if (keys.length < 2) return [];
  return (engine.claims?.() || []).map(row => {
    const match = terms(row.question+' '+row.statement);
    return { question:row.question, score:keys.filter(k => match.has(k)).length };
  }).filter(item => item.score >= Math.max(2,keys.length/2) && item.question.length <= 256)
    .sort((a,b) => b.score - a.score).slice(0,2).map(item => item.question);
}

function matchClaim(engine, query) {
  const rows = engine.claims?.() ?? [];
  const literal = words(query).join(' ');
  const titleOf = c => engine.study?.hypotheses?.[c.id]?.title;
  // Editorial aliases are exact entry points. Never use them as extra terms
  // for approximate matching: qualifiers and ambiguous hits must still abstain.
  const exact = rows.filter(c => {
    const aliases = engine.study?.hypotheses?.[c.id]?.aliases;
    const fields = [c.question, c.statement, titleOf(c), ...(Array.isArray(aliases) ? aliases : [])];
    return fields.some(v => typeof v === 'string' && words(v).join(' ') === literal);
  });
  if (exact.length) {
    if (exact.length !== 1) return null;
    // Two records can contain the same underlying question but only one
    // of their IDs may have aliases in the protocol. That is still a tie.
    const [candidate] = exact;
    const question = words(candidate.question).join(' ');
    const duplicate = rows.some(row => row !== candidate && words(row.question).join(' ') === question);
    return duplicate ? null : candidate;
  }

  const keys = [...terms(query)];
  if (keys.length < 2) return null;
  const matches = [];
  for (const claim of rows) {
    const plan = engine.study?.hypotheses?.[claim.id];
    const title = terms([claim.question, titleOf(claim)].join(' '));
    const statement = terms(claim.statement);
    const context = terms(claim.reasoning);
    const excluded = terms(plan?.exclusions?.join(' '));
    if (keys.some(k => excluded.has(k))) continue;
    // Two generic nouns in different parts of a sentence are too ambiguous.
    if (keys.length === 2 && ![claim.question, claim.statement, titleOf(claim)].some(field => {
      const parts = words(field).map(stem);
      return parts.some((k,i) => k === keys[0] && parts[i+1] === keys[1]);
    })) continue;
    const primary = keys.filter(k => title.has(k) || statement.has(k));
    // At least two terms from the claim itself. The commentary can clarify a
    // qualifier, but must never trigger the selection on its own.
    if (primary.length < 2 || !keys.every(k => primary.includes(k) || context.has(k))) continue;
    const inTitle = keys.filter(k => title.has(k)).length;
    if (keys.length > 2 && inTitle < 2 && primary.length < statement.size / 2) continue;
    if (keys.length > 2 && primary.length < keys.length && inTitle < 2) continue;
    matches.push({ claim, score: primary.length * 2 + inTitle });
  }
  matches.sort((a,b) => b.score - a.score);
  return matches[0]?.score > (matches[1]?.score ?? 0) ? matches[0].claim : null;
}

function findPages(engine, query) {
  const search = text => engine.search({ query:text, limit:32 });
  const phrases = query.match(/"[^"]+"/g);
  const tokens = [...new Set(words(query.replace(/"[^"]+"/g, ' ')).filter(w => !filler.has(w)))].slice(0, 10);
  if (phrases) return search([...phrases, ...tokens].join(' '));
  if (!tokens.length) return [];
  const literal = search(tokens.join(' '));
  if (literal.length) return literal;
  const prefixes = [...new Set(tokens.map(prefix))];
  if (prefixes.join(' ') !== tokens.join(' ')) {
    const hits = search(prefixes.join(' '));
    if (hits.length) return hits;
  }
  // Long questions rarely occur verbatim on one page. Require at least half
  // of distinct terms on that page, and keep the original FTS snippet.
  if (prefixes.length < 3) return [];
  const pages = new Map();
  for (const token of prefixes) {
    for (const hit of search(token)) {
      const key = hit.id + ':' + hit.page;
      if (!pages.has(key)) pages.set(key, { hit, count:0 });
      const entry = pages.get(key);
      entry.count++;
      if (hit.score < entry.hit.score) entry.hit = hit;
    }
  }
  return [...pages.values()].filter(item => item.count >= prefixes.length / 2)
    .sort((a,b) => b.count - a.count || a.hit.score - b.hit.score)
    .slice(0, 32).map(item => item.hit);
}

export function answerQuestion(engine, query) {
  const text = String(query ?? '').trim().replace(/^проведи\s+(?:исследование|проверку)(?:\s+по теме)?[\s,:]+/iu,'');
  if (!words(text).length) return { claim:null, hits:[] };
  return { claim:matchClaim(engine, text), hits:findPages(engine, text) };
}
