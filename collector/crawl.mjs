import { BasicCrawler, Configuration, log } from '@crawlee/cheerio';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import Parser from 'rss-parser';
import { extract } from './documents.mjs';
log.setLevel(log.LEVELS.OFF);
const clean=s=>(s??'').replace(/\s+/gu,' ').trim();
const terms=value=>new Set(clean(value).toLowerCase().match(/[\p{L}\d]{4,}/gu)??[]);
const relevant=/\.pdf\b|doi\.org|источник|исследован|оригинал|архив|доклад|отч[её]т|статистик|заявлен|данны|source|original|archive|report|journal|paper|research|study|data\b/iu;
function address(href,base) {
  try {
    const url=new URL(href,base);
    if(!/^https?:$/.test(url.protocol)||url.username||url.password||url.port||url.href.length>2048) return;
    url.hash='';
    for(const k of [...url.searchParams.keys()]) if(/^utm_|^(gclid|fbclid)$/i.test(k)) url.searchParams.delete(k);
    return url.href;
  } catch { return; }
}

function article(body,url,keys) {
  const dom=new JSDOM(body,{url});
  try {
    const doc=dom.window.document;
    const target=doc.querySelector('article,main,[role=main]')||doc.body;
    const refs=[];
    for(const anchor of Array.from(target.querySelectorAll('a[href]')).slice(0,350)) {
      if(anchor.closest('nav,aside,footer,header')||anchor.relList.contains('nofollow')) continue;
      const link=address(anchor.href,url);
      if(!link||link===url) continue;
      const title=clean(anchor.textContent).slice(0,180);
      let score=relevant.test(title+' '+link)?4:0;
      for(const token of terms(title)) if(keys.has(token)) score++;
      if(score||anchor.closest('p,blockquote,cite,figcaption')) refs.push({url:link,score,via:'Ссылка в публикации',from:url});
    }
    const feed=doc.querySelector('link[rel="alternate"][type*="rss"],link[rel="alternate"][type*="atom"]');
    if(feed) refs.push({url:address(feed.href,url),score:2,via:'Лента',from:url});
    const needsJS=!!doc.querySelector('script');
    for(const node of doc.querySelectorAll('script,style,noscript,nav,footer,aside')) node.remove();
    const fallback=clean(target.textContent), heading=doc.title;
    const parsed=new Readability(doc,{charThreshold:100,maxElemsToParse:40000}).parse();
    const content=clean(parsed?.textContent)||fallback;
    return {title:clean(parsed?.title||heading),author:clean(parsed?.byline),date:clean(parsed?.publishedTime),
      content,needsJS:needsJS && content.length<200,refs:refs.sort((a,b)=>b.score-a.score)};
  } finally { dom.window.close(); }
}

async function feedData(body,url) {
  if(/<!DOCTYPE|<!ENTITY/i.test(body)) throw Error('xml');
  const feed=await new Parser().parseString(body);
  const items=feed.items.slice(0,15);
  return {title:feed.title,content:items.map(item=>clean(item.title)+' '+clean(item.contentSnippet).slice(0,450)).join('\n'),
    refs:items.filter(i=>i.link).map(i=>({url:address(i.link,url),from:url,via:'Запись ленты'})),via:'RSS / Atom'};
}

export async function collect(input,read,render) {
  const {seeds,hints,watch}=input;
  const keys=terms(hints);
  const output=[], visited=new Set(), scheduled=new Set();
  const max=watch?7:12, until=Date.now()+49000;
  let rendered=0,pdfs=0,chars=0;
  const tasks=(items,level)=>items.flatMap(item=>{
    const url=address(item.url);
    if(!url||scheduled.has(url)||scheduled.size>=max) return [];
    scheduled.add(url);
    return [{url,userData:{level,via:item.via,from:item.from}}];
  });
  const first=tasks(seeds,0);
  if(!first.length) return [];
  const crawler=new BasicCrawler({
    configuration:new Configuration({persistStorage:false}),
    maxConcurrency:2,maxRequestsPerCrawl:max,maxRequestRetries:0,requestHandlerTimeoutSecs:70,
    async requestHandler({request,addRequests}) {
      if(Date.now()>until || chars>260000) return;
      const data=await read(request.url);
      if(!data || visited.has(data.url)) return;
      const {url,type}=data;
      visited.add(url);
      const {level,via,from}=request.userData;
      const bytes=Buffer.from(data.body,'base64');
      let page;
      if(bytes.subarray(0,5).toString()==='%PDF-') {
        if(++pdfs>2) return;
        page=await extract(bytes,'pdf');
      } else {
        if(bytes.length>2500000) return;
        const body=bytes.toString('utf8');
        if(/<(?:rss|feed|rdf:RDF)(?:\s|>)/i.test(body.slice(0,1700))) page=await feedData(body,url);
        else if(/html/i.test(type)||/<(?:html|article|body)\b/i.test(body)) {
          page=article(bytes,url,keys);
          if(page.needsJS && render && ++rendered<=2) {
            const html=await render(data,read).catch(e=>{
              if(process.env.COLLECTOR_TEST) console.error(e.message.slice(0,200));
              return null;
            });
            if(html && html.length<2600000) {
              const next=article(html,url,keys);
              if(next.content.length>page.content.length) page={...next,via:'Браузер'};
            }
          }
        } else if(/^text\/plain/i.test(type)) page={content:body};
        else return;
      }
      if(level<2 && page.refs?.length) {
        const next=tasks(page.refs.slice(0,page.via==='RSS / Atom'?4:level?1:2),level+1);
        if(next.length) await addRequests(next);
      }
      const content=clean(page.content).slice(0,50000);
      if(content.length<40||/^(?:enable javascript|just a moment|access denied|включите javascript)/i.test(content)) return;
      chars+=content.length;
      output.push({url,title:clean(page.title).slice(0,220)||new URL(url).hostname,date:clean(page.date).slice(0,40),
        author:clean(page.author).slice(0,130),content,via:page.via||via||'Сайт',from,level,
        truncated:!!page.truncated||page.content.length>50000});
    }
  });
  await crawler.run(first);
  return output.sort((a,b)=>a.level-b.level || a.url.localeCompare(b.url));
}
