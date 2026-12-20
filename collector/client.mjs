import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { broker,catalogue } from './net.mjs';
import { science,archived } from './providers.mjs';

export async function execute(job,signal,read=broker(signal)) {
  const dir=import.meta.dirname;
  const modules=await realpath(join(dir,'node_modules'));
  const browser=join(homedir(),'researcher-bot/tools/chrome-161.0.8219.4');
  const scratch=await mkdtemp(join(tmpdir(),'editorial-'));
  const unit='researcher-reader-'+randomUUID();
  const options=['--user','--pipe','--collect','--wait','--quiet','--unit='+unit,
    '-p','MemoryMax=1152M','-p','RuntimeMaxSec=95','-p','TasksMax=180','-p','CPUQuota=150%',
    '-p','NoNewPrivileges=yes','-p','RestrictAddressFamilies=AF_UNIX','-p','LimitCORE=0',
    '-p','SystemCallErrorNumber=EPERM','-p','SystemCallFilter=~@privileged @mount @debug @reboot @swap @raw-io connect',
    '--setenv=HOME='+scratch,'--setenv=TMPDIR='+scratch,'--setenv=READER_ISOLATED=1',
    ...(process.env.COLLECTOR_TEST ? ['--setenv=COLLECTOR_TEST=1'] : []),
    '--setenv=READER_BROWSER='+browser+'/chrome-headless-shell-linux64/chrome-headless-shell',
    '--setenv=LD_LIBRARY_PATH='+browser+'/usr/lib/x86_64-linux-gnu',
    join(dir,'guard'),scratch,process.execPath,dir,modules,browser];
  try {
    signal.throwIfAborted();
    return await new Promise((resolve,reject)=>{
      const child=spawn('systemd-run',options,{stdio:['pipe','pipe','pipe']});
      let log='',buffer='',value,count=0;
      const stop=()=>{
        child.stdin.end();
        spawn('systemctl',['--user','stop',unit],{stdio:'ignore'}).on('error',()=>{});
      };
      signal.addEventListener('abort',stop,{once:true});
      const write=data=>{ if(!child.stdin.writableEnded) child.stdin.write(JSON.stringify(data)+'\n'); };
      child.stdin.on('error',()=>{});
      child.stderr.on('data',data=>{ if(process.env.COLLECTOR_TEST) log=(log+String(data)).slice(-4800); });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',chunk=>{
        buffer+=chunk;
        if(buffer.length>4000000) {stop(); return;}
        const lines=buffer.split('\n');
        buffer=lines.pop();
        for(const line of lines) {
          if(!line.startsWith('{')) continue;
          let msg;
          try { msg=JSON.parse(line); } catch { continue; }
          if(msg.get && ++count<=48 && job.op==='crawl') {
            read(msg.url,!!msg.asset).then(page=>write({id:msg.get,page}),()=>write({id:msg.get}));
          } else if(msg.value) value=msg.value;
          else if(msg.get) write({id:msg.get});
        }
      });
      child.on('error',reject);
      child.on('close',code=>{
        signal.removeEventListener('abort',stop);
        if(signal.aborted) reject(signal.reason);
        else if(code!==0||!value) reject(Error('reader '+code+' '+log));
        else { if(log) console.warn(log.slice(-1580)); resolve(value); }
      });
      write(job);
    });
  } finally { await rm(scratch,{recursive:true,force:true}); }
}

export const collector={
  async harvest({urls,hints,watch,academic,archive},signal) {
    const json=url=>catalogue(url,signal);
    const seeds=urls.slice(0,watch?2:4).map(url=>({url}));
    if(academic) {
      const studies=await science(academic,json).catch(()=>[]);
      for(const source of ['OpenAlex','Crossref','Библиография','Цитирует работу']) {
        const row=studies.find(r=>r.via===source && !seeds.some(s=>s.url===r.url));
        if(row) seeds.push(row);
      }
    }
    if(archive && urls[0]) {
      const copy=await archived(urls[0],json).catch(()=>null);
      if(copy) seeds.push(copy);
    }
    if(!seeds.length) return [];
    return execute({op:'crawl',seeds,hints,watch},signal);
  },
  extract:(bytes,op,signal)=>execute({op,body:bytes.toString('base64')},signal)
};
