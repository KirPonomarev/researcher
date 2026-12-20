// OCR is local. Never let a language pack fall back to a public CDN.
import { mkdir,copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const require=createRequire(import.meta.url);
const clean=s=>s.replace(/\s+/gu,' ').trim();

async function recognizer() {
  const { createWorker }=await import('tesseract.js');
  const folder=join(tmpdir(),'langs');
  await mkdir(folder,{recursive:true});
  for(const name of ['rus','eng']) {
    const data=require('@tesseract.js-data/'+name);
    const file=name+'.traineddata.gz';
    await copyFile(join(data.langPath,file),join(folder,file));
  }
  return createWorker(['rus','eng'],1,{langPath:folder,cacheMethod:'none',gzip:true,logger:()=>{}});
}

export async function extract(bytes,format) {
  let worker, parser;
  const pages=[];
  let ocrCount=0, total=1, truncated=false, used=0;
  try {
    async function recognize(data) {
      worker??=await recognizer();
      const {data:result}=await worker.recognize(data);
      return clean(result.text);
    }
    if(format==='image') {
      const content=await recognize(bytes);
      return {content:content.slice(0,12000),via:'OCR',total:1,ocrCount:1,truncated:content.length>12000};
    }
    if(!bytes.subarray(0,1024).includes('%PDF-')) throw Error('PDF');
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    parser=getDocument({data:new Uint8Array(bytes),disableFontFace:true,isEvalSupported:false,
      useSystemFonts:true,verbosity:0,maxImageSize:16000000,stopAtErrors:false});
    const pdf=await parser.promise;
    total=pdf.numPages;
    for(let n=1;n<=Math.min(total,120);n++) {
      if(used>=180000) break;
      const page=await pdf.getPage(n);
      try {
        const text=await page.getTextContent();
        let content=clean(text.items.map(x=>x.str).join(' '));
        let ocr=false;
        if(content.length<40 && ocrCount<6) {
          const {createCanvas}=await import('@napi-rs/canvas');
          const base=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:Math.min(2.4,2050/Math.max(base.width,base.height))});
          const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
          await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
          const scanned=await recognize(canvas.toBuffer('image/png'));
          if(scanned.length>content.length) { content=scanned; ocr=true; }
          ocrCount++;
        } else if(content.length<40) truncated=true;
        if(content.length>180000-used) truncated=true;
        if(content) pages.push({n,ocr,text:content.slice(0,180000-used)});
        used+=content.length;
      } finally { page.cleanup(); }
    }
    return {content:pages.map(p=>'[стр. '+p.n+(p.ocr?' · OCR':'')+'] '+p.text).join('\n'),
      via:ocrCount?'PDF + OCR':'PDF',total,ocrCount,truncated:truncated||total>120||used>=180000};
  } finally { await parser?.destroy(); await worker?.terminate(); }
}
