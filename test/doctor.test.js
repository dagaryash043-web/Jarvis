import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createDoctor} from '../server/doctor.js';
import {runtimeMissing} from '../server/runtime-files.js';
import {startServer} from '../server/index.js';
import {openAgentDB} from '../server/agent-db.js';
import {launchBrowser} from '../server/browser.js';

const GB=1024**3, gguf={type:'gguf',id:'d'.repeat(16)};

async function fixture(t,options={}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-private-name-'));
  const db=openAgentDB(dataDir);
  db.close();
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true,maxRetries:6}));
  const f={dataDir,settings:{activeModel:gguf,baseUrl:'http://127.0.0.1:9/v1',model:'',toolPolicy:'ask',cloudModels:[]},tools:{'web-search':true},file:db.file,
    local:{runtime:{gpu:'cuda',getGpuDeviceNames:async()=>['Test GPU 9000']},loadState:{id:gguf.id,phase:'ready'},loaded:new Map([[gguf.id,{}]]),resolve:async id=>({id,name:'secret-model.gguf'})},
    voice:{listen:true,engine:true},phone:{enabled:true,tailscale:{state:'ready',address:'https://my-pc.tail1234.ts.net'}},
    free:{disk:100*GB,memory:8*GB},asked:[]};
  const doctor=createDoctor({store:{dataDir,getSettings:async()=>f.settings,getRawSettings:async()=>f.settings,getEnabledToolMap:async()=>f.tools},
    localModels:f.local,accounts:{list:async()=>[{provider:'claude',connected:false,account:{email:'me@example.com'}}]},
    voice:{status:async()=>({...f.voice,folder:dataDir})},phone:{state:async()=>f.phone},databases:()=>[f.file],env:{PATH:''},
    browser:async()=>({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'}),git:()=>process.execPath,
    disk:async()=>({bavail:f.free.disk/4096,bsize:4096}),memory:()=>({free:f.free.memory,total:16*GB}),
    fetchImpl:async url=>{f.asked.push(url);return new Response('ok')},...options});
  f.run=async(context={port:1,onThisPc:true})=>{
    const result=await doctor.check(context);
    return Object.assign(id=>result.checks.find(check=>check.id===id),{result});
  };
  return f;
}

test('a healthy Jarvis passes every check, and no text holds private data',async t=>{
  const f=await fixture(t), get=await f.run();
  assert.deepEqual(get.result.checks.map(check=>[check.id,check.state]),['engine','model','disk','memory','browser','git','phone','voice','search','database','data'].map(id=>[id,'ok']));
  assert.match(get('engine').text,/Test GPU 9000/);
  assert.match(get('data').text,/^\d+ MB in [1-9]\d* files?\.$/);
  const text=JSON.stringify(get.result);
  for(const secret of [f.dataDir,'private-name','secret-model','ts.net','me@example.com',os.userInfo().username,os.hostname()])assert.ok(!text.toLowerCase().includes(JSON.stringify(secret).slice(1,-1).toLowerCase()),'Leaked '+secret);
  assert.ok(f.asked.every(url=>!new URL(url).search),'It never sends a search');
});

test('each problem says what to do, and things the owner left off are optional',async t=>{
  const f=await fixture(t,{browser:async()=>({}),git:()=>undefined});
  f.local.runtime.gpu=false;
  f.local.resolve=async()=>{throw Error('gone')};
  f.free={disk:GB,memory:GB/2};
  f.voice={listen:false,engine:false};
  f.phone={enabled:false};
  f.settings.toolPolicy='off';
  f.file=path.join(f.dataDir,'broken.sqlite');
  await fs.writeFile(f.file,'This is no database. '.repeat(300));
  const get=await f.run();
  for(const id of ['engine','model','disk','memory','browser','database'])assert.equal(get(id).state,'fix',id);
  for(const id of ['git','phone','voice','search'])assert.equal(get(id).state,'optional',id);
  for(const check of get.result.checks)if(check.state!=='ok')assert.ok(check.todo,check.id+' says what to do');
  assert.deepEqual(f.asked,[],'Web search is off, so nothing goes online');
});

test('model checks follow the selection and never contact a remote service',async t=>{
  const asked=[];
  const f=await fixture(t,{listModelsImpl:async({baseUrl})=>{asked.push(baseUrl);if(/:9\//.test(baseUrl))throw Error('down');return [{id:'fast'}]}});
  const model=async(settings,local={})=>{Object.assign(f.settings,settings);Object.assign(f.local,local);return (await f.run())('model')};
  assert.match((await model({},{loaded:new Map(),loadState:{phase:'idle'}})).text,/loads with the next message/);
  assert.equal((await model({},{loadState:{id:gguf.id,phase:'error',error:'C:/Users/me'}})).state,'fix');
  assert.equal((await model({activeModel:{type:'local'}})).state,'fix');
  assert.equal((await model({baseUrl:'http://127.0.0.1:8/v1',model:'fast'})).state,'ok');
  assert.equal((await model({model:'other'})).state,'fix');
  assert.equal(asked.length,3);
  assert.equal((await model({baseUrl:'https://models.example.com/v1'})).state,'ok');
  assert.equal((await model({activeModel:{type:'account',provider:'claude'}})).state,'fix');
  assert.equal((await model({activeModel:{type:'cloud',id:'x'}})).state,'fix');
  assert.equal((await model({activeModel:{type:'cloud',id:'p:openrouter/x/y'}})).state,'ok');
  assert.equal(asked.length,3);
});

test('checks run side by side, a stuck one ends alone and a paired device cannot ask Tailscale',async t=>{
  let started=0;
  const f=await fixture(t,{limitMs:300,fetchImpl:async(url,{signal})=>{started++;await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))}});
  f.local.runtime.getGpuDeviceNames=()=>new Promise(()=>{});
  const begin=performance.now();
  const [get,same]=await Promise.all([f.run(),f.run()]);
  assert.ok(performance.now()-begin<2500);
  assert.equal(get.result,same.result,'Two clicks share one run');
  assert.equal(started,2);
  for(const id of ['engine','search'])assert.match(get(id).text,/No answer within|No search service/);
  assert.equal(get('model').state,'ok');
  f.phone={get enabled(){assert.fail('Tailscale was asked')}};
  assert.equal((await f.run({port:1,onThisPc:false}))('phone').state,'ok');
});

test('the check list shows what to do first and copies a report without the technical details',{timeout:90000},async t=>{
  const seen=[];
  const web=http.createServer((req,res)=>{seen.push(req.url);res.writeHead(404).end()});
  await new Promise(resolve=>web.listen(0,'127.0.0.1',resolve));
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-doctor-ui-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,
    doctorOptions:{env:{PATH:'',JARVIS_SEARCH_URL:'http://127.0.0.1:'+web.address().port+'/find?q={query}'}}});
  const before=await fs.readFile(path.join(dataDir,'settings.json'),'utf8');
  t.after(async()=>{web.close();await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:6})});
  await server.store.updateSettings({baseUrl:'http://127.0.0.1:9/v1',model:'my-private-model',toolPolicy:'ask'});
  const saved=await fs.readFile(path.join(dataDir,'settings.json'),'utf8');
  assert.notEqual(before,saved);
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:760}}), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{window.jarvisDesktop={onSchedule(){},copyText:async text=>{window.copied=text}}});
  await page.goto(server.url);
  await page.fill('#prompt','/doctor');
  await page.press('#prompt','Enter');
  const rows=page.locator('.doctor-check');
  await rows.nth(10).waitFor();
  assert.match(await rows.first().innerText(),/Needs attention/);
  assert.match(await page.locator('.doctor-check',{hasText:'Model server'}).or(page.locator('.doctor-check',{hasText:'local model server does not answer'})).first().innerText(),/Start it or choose another model/);
  assert.match(await page.locator('.doctor-check',{hasText:'Web search'}).innerText(),/OK[\s\S]*answers/);
  assert.match(await page.locator('.doctor-check',{hasText:'Databases'}).innerText(),/OK/);
  assert.deepEqual(seen,['/']);
  assert.ok(await page.evaluate(()=>{const d=document.querySelector('#debug-dialog');return d.scrollWidth<=d.clientWidth+1}));
  assert.equal(await page.locator('#debug-body').isVisible(),false);
  await page.getByText('Technical details').click();
  assert.match(await page.locator('#debug-body').innerText(),/my-private-model/);
  await page.locator('[data-action="copy-debug"]').click();
  await page.waitForFunction(()=>window.copied);
  const report=await page.evaluate(()=>window.copied);
  assert.match(report,/\[Needs attention\] Model: /);
  assert.doesNotMatch(report,/my-private-model|jarvis-doctor-ui/);
  assert.equal(await fs.readFile(path.join(dataDir,'settings.json'),'utf8'),saved,'Checking changes nothing');
  await delay(20);
  assert.deepEqual(errors,[]);
});

test('a missing Microsoft runtime is named before the first local model starts',async t=>{
  const windows={platform:'win32',root:'W:'};
  assert.equal(runtimeMissing({...windows,exists:()=>true}),false);
  assert.equal(runtimeMissing({...windows,exists:file=>!file.endsWith('vcruntime140_1.dll')}),true);
  assert.equal(runtimeMissing({platform:'linux',exists:()=>false}),false);
  for(const [missing,state] of [[true,'fix'],[false,'ok']]){
    const f=await fixture(t,{noRuntime:()=>missing});
    f.local.runtime=null;
    const engine=(await f.run())('engine');
    assert.equal(engine.state,state);
    assert.equal(/aka\.ms\/vs\/17/.test(engine.todo||''),missing);
  }
});
