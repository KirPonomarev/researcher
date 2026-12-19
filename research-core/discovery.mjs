import { sha, text, WorkspaceError } from '../scripts/workspace-primitives.mjs';

const plain = (value, n) => String(value ?? '').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
  .replace(/<\/?[a-z][^>]*>/giu, ' ').replaceAll('&amp;', '&').replace(/\s+/gu, ' ').trim().slice(0, n);
const endpoint = 'https://www.ebi.ac.uk/europepmc/webservices/rest/';
export const routes = ['search','citations','references','archive'];

export function queryFor(route, value) {
  const query = text(value, 256, 'поисковый запрос');
  if (!routes.includes(route) || !query) throw new WorkspaceError('Укажите источник и запрос.');
  if (['citations','references'].includes(route) && !/^[1-9]\d{0,10}$/.test(query)) {
    throw new WorkspaceError('Для обхода цитирований укажите числовой PMID.');
  }
  return query;
}

function safeLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.href.length <= 1600 && !url.username && !url.password) return url.href;
  } catch { /* Bibliographic entries may have no URL. */ }
  return null;
}

export function candidate(item, provider) {
  const title = plain(item.title || item.unstructuredInformation || item.journalAbbreviation, 440);
  const doi = /^10\.\d{4,9}\/\S{1,295}$/iu.test(item.doi ?? '') ? item.doi.toLowerCase() : null;
  const external = provider === 'Europe PMC' && /^[A-Z0-9]+$/i.test(item.source ?? '') &&
    /^[\w.-]+$/.test(item.id ?? '') ? item.source + '/' + item.id : null;
  const url = external ? 'https://europepmc.org/article/' + external :
    doi ? safeLink('https://doi.org/' + doi) : safeLink(item.url);
  const year = String(item.pubYear ?? '').slice(0,4);
  const published = /^\d{4}$/.test(year) ? year : '';
  const summary = plain(item.abstractText, 3200);
  const publisher = plain(item.authorString || item.journalAbbreviation || provider, 160);
  const corrections = (item.commentCorrectionList?.commentCorrection ?? []).slice(0, 6)
    .map(c => plain([c.type, c.reference, c.id].filter(Boolean).join(' '), 280)).filter(Boolean);
  if (!title && !doi && !external) return null;
  const identity = doi || external || url || [title, publisher, published].join(' ');
  return { key: sha(identity), title: title || doi || external, doi, url, external, publisher, published,
    summary, corrections, provider, warning: /retract|withdraw|erratum|corrigendum|поправк/i.test(title) || corrections.length > 0 };
}

// Only a query or a PMID leaves the machine. Neither feed URLs nor article
// links are ever followed by the server.
export async function europePMC(route, value, request = fetch) {
  const query = queryFor(route, value);
  if (route === 'archive') throw new WorkspaceError('Используйте локальный индекс.');
  const url = new URL(route === 'search' ? 'search' : 'MED/' + query + '/' + route, endpoint);
  url.searchParams.set('format', 'json');
  url.searchParams.set('pageSize', '25');
  if (route === 'search') {
    url.searchParams.set('query', query);
    url.searchParams.set('resultType', 'core');
  }
  const response = await request(url, { signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw new WorkspaceError('Europe PMC · HTTP ' + response.status, 502);
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 5000000) throw new WorkspaceError('Ответ каталога слишком велик.', 502);
    parts.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
  const rows = data.resultList?.result ?? data.citationList?.citation ?? data.referenceList?.reference;
  if (!Number.isSafeInteger(data.hitCount) || data.hitCount < 0 || (data.hitCount > 0 && !Array.isArray(rows))) {
    throw new WorkspaceError('Неизвестный формат ответа каталога.', 502);
  }
  return { total: data.hitCount, items: (rows ?? []).slice(0, 25).map(row => candidate(row, 'Europe PMC')).filter(Boolean) };
}
