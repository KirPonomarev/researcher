import { createInterface } from 'node:readline';
import { extract } from './documents.mjs';
import { render } from './browser.mjs';
const emit=value=>process.stdout.write(JSON.stringify(value)+'\n');
const pending=new Map();
let serial=0,running=false;
const read=(url,asset=false)=>new Promise(resolve=>{
  pending.set(++serial,resolve);
  emit({get:serial,url,asset});
});
const input=createInterface({input:process.stdin});
async function run(job) {
  if(job.op==='crawl') {
    const {collect}=await import('./crawl.mjs');
    return collect(job,read,render);
  }
  if(job.op==='pdf'||job.op==='image') return extract(Buffer.from(job.body,'base64'),job.op);
  throw Error('unknown');
}
input.on('line',line=>{
  const msg=JSON.parse(line);
  if(!running) {
    running=true;
    run(msg).then(value=>emit({value}),()=>emit({error:true})).finally(()=>input.close());
  } else {
    pending.get(msg.id)?.(msg.page);
    pending.delete(msg.id);
  }
});
input.on('close',()=>process.stdout.write('',()=>process.exit(0)));
