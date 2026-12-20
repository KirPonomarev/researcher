import { sha } from '../research-core/storage/primitives.mjs';
import { ServiceError } from './transport.mjs';

export const clean = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
export const prose = value => clean(value).replace(/(?:https?:\/\/|www\.)\S+/giu, '[ссылка удалена]');

export function canonical(address) {
  try {
    if (typeof address !== 'string' || address.length > 8192) return;
    const url = new URL(address);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !url.hostname.includes('.') || /(?:\.local|\.onion|\.internal|\.localhost|\.\d+)$/i.test(url.hostname)) return;
    url.hash = '';
    // A publisher may return an authentication redirect on the article path.
    // Keep ordinary identifiers (including standalone ?code=...) intact.
    if (url.searchParams.get('error') === 'cookies_not_supported') {
      for (const key of ['code','state','error','error_description']) url.searchParams.delete(key);
    }
    for (const key of [...url.searchParams.keys()]) if (/^utm_|^(fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return; }
}

function leads(rows) {
  const links = new Map();
  for (const row of rows) {
    const url = canonical(row?.url);
    if (url && !links.has(url)) links.set(url, {
      url, title:prose(row.title).slice(0,200) || new URL(url).hostname, date:clean(row.date).slice(0,32)
    });
  }
  return [...links.values()];
}

export function visualLeads(visual) {
  if (!visual) return;
  return {
    text:prose(visual.text).slice(0,2400), searched:visual.searched === true,
    matches:visual.searched ? leads(visual.matches ?? []).slice(0,12) : [],
    pages:leads(visual.pages ?? []).slice(0,6)
  };
}

const words = text => new Set(text.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []);
// Rank windows throughout the original, keeping the opening for context. No
// synthetic sentence may be quoted across a gap between two selected passages.
function excerpts(text, hints, limit) {
  if (text.length <= limit) return text;
  const terms = words(hints);
  const width = Math.floor(limit / 4);
  const spans = [];
  for (let start=0; start<text.length; start+=width-180) {
    const part = text.slice(start,start+width);
    let score = 0;
    for (const token of words(part)) if (terms.has(token)) score++;
    spans.push({ start, score:start === 0 ? Infinity : score });
  }
  const picked = spans.sort((a,b) => b.score-a.score).slice(0,4).sort((a,b) => a.start-b.start);
  let end = 0, output = '';
  for (const {start} of picked) {
    if (end < start) output += '\n[…]\n';
    output += text.slice(Math.max(start,end),start+width);
    end = start+width;
  }
  return output;
}

// Do not checkpoint whole result pages or put them all in model context.
// Digest the complete normalised page, never the snippet or an AI summary.
function candidate(row, hints, limit) {
  const url = canonical(row?.url);
  if (!url) return;
  const content = clean(row.content);
  return { url, title:prose(row.title).slice(0,300), date:clean(row.date).slice(0,32),
    via:prose(row.via).slice(0,64),author:prose(row.author).slice(0,100),from:canonical(row.from),
    truncated:!!row.truncated || content.length>limit,
    ...(content.length >= 12 ? { text:excerpts(content,hints,limit),digest:sha(content) } : {}) };
}

export function pdfDocument(file,query) {
  if(!file?.content) return;
  return {id:1,title:'Присланный документ · '+file.via,upload:true,url:'attachment:'+file.digest,
    digest:file.digest,via:file.via,text:excerpts(clean(file.content),query,9000),truncated:file.truncated||file.content.length>9000};
}

function shingles(content) {
  const tokens=content.toLowerCase().match(/[\p{L}\d]+/gu)??[];
  const result=new Set();
  for(let i=4;i<tokens.length;i+=1) result.add(tokens.slice(i-4,i+1).join(' '));
  return result;
}

export function compareDocuments(docs) {
  const sets=docs.map(d=>shingles(d.text));
  return docs.flatMap((doc,i)=>{
    if(sets[i].size<35) return [];
    for(let j=0;j<i;j++) {
      if(sets[j].size<35) continue;
      let same=0;
      for(const token of sets[i]) if(sets[j].has(token)) same++;
      if(same / Math.max(sets[j].size,sets[i].size)>=0.78) return [[docs[j].id,doc.id]];
    }
    return [];
  });
}

export function collection({ query, question, visual, kind, ds, memo, signal, collector, academic, wayback, attachment, direct }) {
  const documents = [], queries = [];
  const trace={duplicates:0,unavailable:false};
  if(attachment) documents.push(attachment);
  const domains = new Set(), digests = new Set(), urls = new Set();
  const deep = ['deep','challenge'].includes(kind);
  const count = kind === 'watch' ? 8 : 12;
  const limit = 9000;
  let fetches = 0;
  async function gather(phrases, further = false) {
    const links = new Map();
    function add(row) {
      if (!row || urls.has(row.url)) return;
      if (!links.has(row.url) || (row.text && !links.get(row.url).text)) links.set(row.url,row);
    }
    if (!further) {
      for (const match of query.match(/https?:\/\/[^\s<>]+/giu) ?? []) add(candidate({url:match}));
      if (visual) {
        for (const row of visual.matches.slice(0,8)) add(row);
        for (const row of visual.pages.slice(0,3)) add(row);
      }
    }
    const lists = [];
    for (const phrase of phrases) {
      if (queries.some(q => q.toLowerCase() === phrase.toLowerCase())) continue;
      queries.push(phrase);
      const rows = await memo('web-v2/' + sha(phrase), async () =>
        (await ds.search(phrase,signal,count)).slice(0,count)
          .map(row => candidate(row,question + ' ' + phrase,limit)).filter(Boolean));
      lists.push(rows);
    }
    // Interleave branches. Give new publishers a chance before filling the
    // context with multiple articles from a single domain.
    const repeats = [];
    for (let i=0; i<count; i++) {
      for (const rows of lists) {
        const row = rows[i];
        if (!row) continue;
        const domain = new URL(row.url).hostname.replace(/^www\./,'');
        if (domains.has(domain) && !links.has(row.url)) repeats.push(row);
        else add(row);
        domains.add(domain);
      }
    }
    repeats.forEach(add);
    if (collector && !further && (deep || academic || wayback || kind==='watch' || links.size && /https?:\/\//i.test(query))) {
      const urls=[...links.keys()].filter(url=>!urlsWithSecrets(url)).slice(0,4);
      const archive=!!urls[0] && (wayback || /архив|первоисточник|удал[её]н|wayback|original publication/i.test(query));
      const results=await memo('catalogues-v1',async ()=>{
        try {
          const hints=[question,...phrases].join(' ').slice(0,2500);
          const found=await collector.harvest({urls,hints,watch:kind==='watch',academic,archive},signal);
          return found.map(r=>candidate(r,hints,limit)).filter(r=>r?.text);
        } catch { signal.throwIfAborted(); return null; }
      });
      trace.requested=[...(academic?['Crossref','OpenAlex']:[]),...(archive?['Wayback Machine']:[])];
      if(!results) trace.unavailable=true;
      if(results?.length) {
        const search=new Map(links);
        links.clear();
        for(const row of results) add(row);
        for(const row of search.values()) add(row);
      }
    }
    const maxDocs = further ? 32 : deep ? 24 : 18;
    for (const [url, row] of links) {
      signal?.throwIfAborted();
      if (documents.length >= maxDocs) break;
      let page = row;
      if (!page.text) {
        if(direct) continue;
        if (fetches >= (further ? 18 : 14)) continue;
        fetches++;
        page = await memo('page/' + sha(url), async () => {
          try {
            const response = await ds.page(url,signal);
            return candidate({ ...response,url },[question,...phrases].join(' '),limit);
          } catch (error) {
            if (error instanceof ServiceError && / · (400|403|404|422)$/.test(error.message)) return null;
            throw error;
          }
        });
      }
      if (!page?.text) continue;
      if (digests.has(page.digest)) { trace.duplicates++; continue; }
      urls.add(url);
      digests.add(page.digest);
      documents.push({ ...page, id:documents.length + 1,
        title:page.title || row.title || new URL(url).hostname, date:page.date || row.date });
    }
  }
  return { documents, queries, gather, trace };
}

function urlsWithSecrets(url) {
  return [...new URL(url).searchParams.keys()].some(k=>/token|key|auth|password|signature|session/i.test(k));
}
