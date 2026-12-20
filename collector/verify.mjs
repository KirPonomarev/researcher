import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {broker,publicIP,webURL} from './net.mjs';
import {science,archived} from './providers.mjs';
import {collect} from './crawl.mjs';
import {collector,execute} from './client.mjs';

const encode=s=>Buffer.from(s).toString('base64');
const page=(url,text,type='text/html')=>({url,type,body:encode(text)});
const origin='https://example.org';
const seed=origin+'/feed';
const sample='Редакция сопоставляет материалы публикации с независимым источником. ';
test('Запросы к публичным сайтам проверяют адрес, редиректы и robots.txt',async()=>{
  for(const ip of ['127.0.0.1','169.254.169.254','10.2.3.4','::1','::ffff:127.0.0.1','fc00::1']) {
    assert.equal(publicIP(ip),false);
  }
  assert.ok(publicIP('1.1.1.1'));
  for(const url of ['file:///tmp/x','http://foo.local/','http://me@example.org','https://example.org:8080']) {
    assert.equal(webURL(url),undefined);
  }
  const seen=[];
  const read=broker(AbortSignal.timeout(3000),async url=>{
    seen.push(url);
    if(url.endsWith('/robots.txt')) return {status:200,body:encode('User-agent: *\nDisallow: /skip')};
    return {status:302,location:'http://127.0.0.1/'};
  });
  assert.equal(await read(origin+'/skip'),undefined);
  assert.equal(await read(seed),undefined);
  assert.deepEqual(seen,[origin+'/robots.txt',seed]);
});

test('RSS ведёт к статье и документу, повторные ссылки и третий переход отбрасываются',async()=>{
  const read=async url=>{
    if(url===seed) return page(url,'<rss version="2.0"><channel><title>Пресса</title><item><title>'+
      sample+'</title><link>'+origin+'/article</link></item></channel></rss>','application/rss+xml');
    const next=url.endsWith('article')?'/original':'/third';
    return page(url,'<html><head><meta charset="utf-8"></head><body><article><p>'+sample.repeat(3)+
      '<a href="'+next+'">Первоисточник</a><a href="'+next+'?utm_source=x">Report</a></p></article></body></html>');
  };
  const rows=await collect({seeds:[{url:seed}],hints:'Пресса'},read);
  assert.deepEqual(rows.map(r=>[r.url,r.level,r.from]),[
    [seed,0,undefined],[origin+'/article',1,seed],[origin+'/original',2,origin+'/article']]);
  assert.equal(rows[0].via,'RSS / Atom');
  assert.match(rows[1].content,/Редакция/);
});

test('Каталоги подсказывают ссылки в обе стороны, метаданные не становятся цитатами',async()=>{
  const rows=await science('study private@example.org',async url=>{
    assert.doesNotMatch(decodeURIComponent(url),/private/);
    if(url.includes('crossref')) return {message:{items:[{DOI:'10.1234/1',reference:[{DOI:'10.1234/2'}]}]}};
    if(url.includes('cites:W1')) return {results:[{doi:origin+'/citing'}]};
    return {results:[{id:'https://openalex.org/W1',doi:origin+'/paper'}]};
  });
  assert.equal(rows.find(r=>r.via==='Библиография').from,'https://doi.org/10.1234/1');
  assert.equal(rows.find(r=>r.via==='Цитирует работу').from,origin+'/paper');
  assert.ok(rows.every(r=>!r.content));
  assert.equal(await archived(seed+'?key=x',()=>assert.fail()),undefined);
  const copy=await archived(seed,async()=>({archived_snapshots:{closest:{
    url:'http://web.archive.org/web/20200101/'+seed,status:200,available:true}}}));
  assert.equal(copy.from,seed);
  assert.match(copy.url,/^https:/);
});

if(existsSync(new URL('./guard',import.meta.url))) {
  test('Изолированный Linux-процесс читает PDF, распознаёт картинку и выполняет JavaScript',async()=>{
    const signal=AbortSignal.timeout(65000);
    const {reportPdf}=await import('../bot/pdf.mjs');
    const pdf=await reportPdf({question:'Test',summary:sample,claims:[],gaps:[]});
    const result=await collector.extract(pdf,'pdf',signal);
    assert.match(result.content,/Редакция/);
    const {createCanvas}=await import('@napi-rs/canvas');
    const image=createCanvas(850,150),ctx=image.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,850,150);ctx.fillStyle='black';ctx.font='52px Arial';
    ctx.fillText('TEST DOCUMENT 2026',45,92);
    assert.match((await collector.extract(image.toBuffer('image/png'),'image',signal)).content,/DOCUMENT 2026/);
    const html='<html><body><main>Reader</main><script>document.querySelector("main").textContent='+
      '"Public article loaded by browser. Independent check is complete. ".repeat(7)</script></body></html>';
    const rows=await execute({op:'crawl',seeds:[{url:seed}],hints:'public'},signal,async url=>page(url,html));
    assert.equal(rows[0]?.via,'Браузер');
    assert.match(rows[0].content,/loaded by browser/);
  });
}
