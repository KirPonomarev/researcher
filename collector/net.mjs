// Outbound broker. Crawlers, parsers and pages never own a network socket.
import https from 'node:https';
import http from 'node:http';
import { lookup } from 'node:dns/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import ipaddr from 'ipaddr.js';
import robotsParser from 'robots-parser';

export function webURL(address) {
  try {
    if (typeof address !== 'string' || address.length>2048) return;
    const u = new URL(address);
    if (!['http:','https:'].includes(u.protocol) || u.username || u.password || u.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) ||
        /\.(local|localhost|test|internal|onion|lan|home|invalid|arpa)$/i.test(u.hostname)) return;
    u.hash='';
    return u.href;
  } catch { return; }
}

export function publicIP(address) {
  const ip=ipaddr.parse(address);
  return ip.range()==='unicast' && (ip.kind()==='ipv4' || ip.match(ipaddr.parse('2000::'),3));
}

const agent = 'EditorialResearcher';
async function pinned(url, limit, signal) {
  const u=new URL(url);
  const addresses=await lookup(u.hostname,{all:true});
  if (!addresses.length || !addresses.every(item=>publicIP(item.address))) throw Error('address');
  const ip=addresses.find(i=>i.family===4) ?? addresses[0];
  const client=u.protocol==='https:' ? https : http;
  return new Promise((resolve,reject)=>{
    const req=client.get(u,{
      signal,agent:false,family:ip.family,autoSelectFamily:false,
      lookup:(_host,_opts,cb)=>cb(null,ip.address,ip.family),
      headers:{'User-Agent':agent+'/1.0','Accept-Encoding':'identity',Accept:'*/*'}
    },async res=>{
      try {
        const {statusCode:status,headers}=res;
        const type=headers['content-type'] ?? '';
        if (status!==200) {
          res.destroy();
          return resolve({status,location:headers.location});
        }
        let total=0;
        const chunks=[];
        for await(const buf of res) {
          total+=buf.length;
          if(total>limit) throw Error('size');
          chunks.push(buf);
        }
        resolve({status,type,body:Buffer.concat(chunks).toString('base64')});
      } catch(error) { res.destroy(); reject(error); }
    });
    req.on('error',reject);
  });
}

export function broker(signal,transport=pinned) {
  const policies=new Map(), slots=new Map();
  let requests=0, remaining=28*1024*1024;
  async function rules(origin) {
    const url=origin+'/robots.txt';
    const page=await transport(url,512*1024,AbortSignal.any([signal,AbortSignal.timeout(4500)]));
    if (![200,404,410].includes(page.status)) throw Error('robots');
    return robotsParser(url,Buffer.from(page.body??'','base64').toString('utf8'));
  }
  return async function read(address,asset=false) {
    try {
      let url=webURL(address);
      const initial=new URL(url).origin;
      for(let hop=0;url && hop<5;hop++) {
        signal.throwIfAborted();
        if (++requests>45 || remaining<=0) return;
        const {origin}=new URL(url);
        if(asset && origin!==initial) return;
        if(!policies.has(origin)) policies.set(origin,rules(origin));
        const policy=await policies.get(origin);
        if(policy.isAllowed(url,agent)===false) return;
        const delay=Math.max(350,(policy.getCrawlDelay(agent) || 0)*1000);
        const at=Math.max(Date.now(),slots.get(origin)??0);
        slots.set(origin,at+delay);
        if(at-Date.now()>5500) return;
        await sleep(Math.max(0,at-Date.now()),undefined,{signal});
        const data=await transport(url,Math.min(remaining,(asset?1:6)*1024*1024),
          AbortSignal.any([signal,AbortSignal.timeout(7500)]));
        if([301,302,303,307,308].includes(data.status) && data.location) {
          url=webURL(new URL(data.location,url).href);
          continue;
        }
        if(data.status!==200) return;
        remaining-=data.body.length*0.75;
        return remaining>=0 ? {url,type:data.type,body:data.body} : undefined;
      }
    } catch { signal.throwIfAborted(); }
  };
}

// These are fixed public catalogue API routes, never arbitrary user paths.
export async function catalogue(url,signal) {
  try {
    const u=new URL(url);
    if (!['https://api.crossref.org/works','https://api.openalex.org/works',
      'https://archive.org/wayback/available'].includes(u.origin+u.pathname)) return;
    const r=await pinned(u.href,2*1024*1024,AbortSignal.any([signal,AbortSignal.timeout(6000)]));
    if(r.status===200) return JSON.parse(Buffer.from(r.body,'base64').toString('utf8'));
  } catch { signal.throwIfAborted(); }
}
