// Public, unauthenticated catalogue lookups only. No account, key registration,
// automatic purchase or paid fallback. Metadata supplies leads, not quotations.
export function topic(value) {
  return String(value??'').replace(/https?:\/\/\S+|\S+@\S+|\d{7,}|[A-Za-z0-9_-]{32,}/gi,' ')
    .replace(/[^\p{L}\d -]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,160);
}

export async function science(search, json) {
  const q=encodeURIComponent(topic(search));
  if (!q) return [];
  const cross='https://api.crossref.org/works?rows=4&query.bibliographic='+q;
  const alex='https://api.openalex.org/works?per_page=4&search='+q;
  const [a,b]=await Promise.all([json(cross),json(alex)]);
  const rows=[];
  const doi=id=>/^10\.\d{4,9}\/\S+$/i.test(id) ? 'https://doi.org/'+id : undefined;
  for (const work of (a?.message?.items??[]).slice(0,4)) {
    const url=doi(work.DOI);
    if(!url) continue;
    rows.push({url,via:'Crossref'});
    const ref=work.reference?.find(r=>doi(r.DOI));
    if(ref) rows.push({url:doi(ref.DOI),from:url,via:'Библиография'});
  }
  const open=[];
  for(const w of (b?.results??[]).slice(0,4)) {
    const url=w.open_access?.oa_url || w.primary_location?.landing_page_url || w.doi;
    if(url) open.push({url,via:'OpenAlex'});
  }
  const work=b?.results?.[0], parent=open[0]?.url;
  const id=work?.id?.match(/\/(W[0-9]+)$/)?.[1];
  if(id && parent) {
    const results=await json('https://api.openalex.org/works?per_page=2&filter=cites:'+id);
    for(const citing of results?.results??[]) {
      const url=citing.open_access?.oa_url || citing.primary_location?.landing_page_url || citing.doi;
      if(url) open.push({url,from:parent,via:'Цитирует работу'});
    }
  }
  return [...open,...rows];
}

export async function archived(url,json) {
  const u=new URL(url);
  if(u.search || u.username || u.password) return;
  const record=await json('https://archive.org/wayback/available?url='+encodeURIComponent(url));
  const copy=record?.archived_snapshots?.closest;
  if (!copy?.available || String(copy.status)!=='200') return;
  const target=new URL(copy.url);
  if(target.hostname==='web.archive.org' && target.pathname.startsWith('/web/')) {
    target.protocol='https:';
    return {url:target.href,from:url,via:'Wayback Machine'};
  }
}
