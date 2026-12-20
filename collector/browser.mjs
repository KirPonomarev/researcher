// This entry point runs only inside the offline Linux reader. JavaScript
// gets a fresh context. The broker supplies a few public same-origin assets.
export async function render(data,read) {
  if (process.env.READER_ISOLATED!=='1') throw Error('isolation required');
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({executablePath:process.env.READER_BROWSER,timeout:8500,
    args:['--no-zygote','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking']});
  try {
    const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
    const base=new URL(data.url);
    let remaining=8;
    await context.route('**/*',async route=>{
      try {
        const req=route.request(), url=new URL(req.url());
        if(url.origin!==base.origin || req.method()!=='GET') return route.abort();
        if(url.href===data.url && req.isNavigationRequest()) {
          return route.fulfill({contentType:'text/html',body:Buffer.from(data.body,'base64')});
        }
        if(--remaining<0||!['script','xhr','fetch'].includes(req.resourceType())) return route.abort();
        const page=await read(url.href,true);
        if(!page) return route.abort();
        return route.fulfill({contentType:page.type,body:Buffer.from(page.body,'base64')});
      } catch { await route.abort().catch(()=>{}); }
    });
    const page=await context.newPage();
    await page.goto(data.url,{timeout:10000,waitUntil:'domcontentloaded'});
    await page.waitForLoadState('networkidle',{timeout:3500}).catch(()=>{});
    return await page.content();
  } finally { await browser.close(); }
}
