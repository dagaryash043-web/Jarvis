import {findBrowser} from '../server/browser.js';
import {sample} from './sample.js';
import {fileURLToPath} from 'node:url';

const origin='http://127.0.0.1:7531';
const vendors={
  '/vendor/marked.js':'../node_modules/marked/lib/marked.esm.js',
  '/vendor/dompurify.js':'../node_modules/dompurify/dist/purify.es.mjs'
};

// All requests are fulfilled inside Playwright. There is no listening server,
// shared browser profile, Electron bridge, provider credentials or filesystem API.
export async function openDemo({visible=false,width=1440,height=900,scale=1}={}) {
  const {chromium,executablePath}=await findBrowser();
  if(!executablePath)throw Error('Install Chrome, Edge or run npx playwright install chromium.');
  const browser=await chromium.launch({executablePath,headless:!visible,chromiumSandbox:true,
    args:['--disable-gpu','--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const context=await browser.newContext({viewport:visible?null:{width,height},...(!visible&&{deviceScaleFactor:scale}),serviceWorkers:'block',
      acceptDownloads:false,locale:'en-US',timezoneId:'UTC',permissions:[]});
    const errors=[], blocked=[];
    await context.addInitScript(()=>{
      // Show the actual desktop browser controls without creating a native web view.
      if(location.search==='?browser')window.jarvisDesktop={
        onPageState(){},
        async page(op){return ['bounds','close'].includes(op)?{}:{error:'Offline tour. Browsing is disabled.'}}
      };
    });
    await context.routeWebSocket('**/*',ws=>ws.close());
    await context.route('**/*',async route=>{
      const request=route.request(), {origin:site,pathname}=new URL(request.url());
      const send=async options=>route.fulfill(options).catch(error=>{if(!browser.isConnected())return;throw error});
      if(site!==origin){blocked.push('external');return route.abort()}
      if(request.method()==='GET'){
        if(Object.hasOwn(sample,pathname))return send({json:sample[pathname]});
        if(/^\/api\/providers\/[a-z-]+\/logo$/.test(pathname))return send({path:fileURLToPath(new URL('../public/app-icons/plugin.svg',import.meta.url))});
        const name=pathname==='/'?'/index.html':pathname;
        if(Object.hasOwn(vendors,name)||(/^\/[\w./-]+\.(html|css|js|svg|png|woff2?|webmanifest)$/.test(name)&&!name.includes('..')&&!name.startsWith('//'))){
          const path=fileURLToPath(new URL(vendors[name]||'../public'+name,import.meta.url));
          return send({path,headers:{
            'Permissions-Policy':'microphone=(), camera=(), display-capture=(), geolocation=(), clipboard-read=(), clipboard-write=()',
            'Content-Security-Policy':"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; media-src 'none'"
          }});
        }
      }
      blocked.push(request.method()+' '+pathname);
      return send({status:403,json:{error:'Sample session. This action is unavailable in the tour.'}});
    });
    const page=await context.newPage();
    context.on('page',popup=>void popup.close());
    page.on('dialog',d=>void d.dismiss());
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(5000);
    const home=async (query='')=>{
      await page.goto(origin+'/'+query);
      await page.locator('[data-action="open-chat"][data-id="audit"]').waitFor({state:'attached'});
    };
    return {page,browser,home,blocked,errors};
  }catch(error){await browser.close();throw error}
}
