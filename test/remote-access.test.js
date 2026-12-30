import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {readServe,tailscaleState} from '../server/phone-access.js';

const activeModel={type:'gguf',id:'e'.repeat(16)};
const PHONE='my-pc.example.ts.net';
const running={BackendState:'Running',Self:{DNSName:PHONE+'.'}};
const serving=port=>({TCP:{443:{HTTPS:true}},Web:{[PHONE+':443']:{Handlers:{'/':{Proxy:'http://127.0.0.1:'+port}}}}});

async function fixture(t,options={}){
  const dataDir=options.dataDir||await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-remote-test-'));
  const calls=[], tailscale={status:{BackendState:'Stopped'},serve:{}};
  const run=async args=>{calls.push(args.join(' '));const answer=tailscale[args[0]];if(answer instanceof Error)throw answer;return typeof answer==='function'?answer():answer};
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,agent:async()=>assert.fail('No cloud calls'),phoneAccessOptions:{run},...options.start});
  let closed;
  const close=()=>closed??=server.close();
  t.after(async()=>{await close();if(!options.dataDir)await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  await server.store.updateSettings({activeModel,toolPolicy:'ask'});
  server.localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  // fetch cannot send a chosen Host, which is what these tests are about.
  const call=(route,{method='GET',body,headers={},onResponse}={})=>new Promise((resolve,reject)=>{
    const data=body===undefined?undefined:JSON.stringify(body);
    const req=http.request({host:'127.0.0.1',port:server.port,path:route,method,agent:false,headers:{...(data&&{'content-type':'application/json','content-length':Buffer.byteLength(data)}),...headers}},res=>{
      if(onResponse)return onResponse(res,resolve);
      let text='';
      res.on('data',part=>text+=part).on('end',()=>{let json;try{json=JSON.parse(text)}catch{}resolve({status:res.statusCode,json,headers:res.headers})}).on('error',reject);
    });
    req.on('error',reject);
    req.end(data);
  });
  const access=(enabled,headers)=>call('/api/agent/phone-access',{method:'PUT',body:{enabled},headers});
  const pair=async headers=>{
    const {json:{code}}=await call('/api/agent/devices/pairing',{method:'POST',body:{}});
    return call('/api/web/pair',{method:'POST',body:{code,deviceName:'Phone'},headers});
  };
  return {...server,dataDir,calls,tailscale,call,access,pair,close};
}
const remote={host:PHONE};
const cookieOf=answer=>String(answer.headers['set-cookie']).split(';')[0];

test('Phone access is off by default, switches at once in both directions and survives a restart',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-remote-test-'));
  const one=await fixture(t,{dataDir});
  const refused=await one.call('/api/web/session',{headers:remote});
  assert.equal(refused.status,403);
  assert.match(refused.json.error,/type \/devices/);
  assert.doesNotMatch(refused.json.error,/JARVIS_/);
  assert.equal((await one.call('/api/agent/phone-access')).json.enabled,false);
  for(const enabled of ['true',1,null,undefined])assert.equal((await one.access(enabled)).status,400);
  assert.equal((await one.access(true)).json.enabled,true);
  assert.equal((await one.call('/api/web/session',{headers:remote})).json.paired,false);
  assert.equal((await one.call('/api/chats',{headers:remote})).status,401);
  const cookie=cookieOf(await one.pair(remote));
  assert.equal((await one.call('/api/chats',{headers:{...remote,cookie}})).status,200);
  // The server itself never leaves this PC.
  assert.equal(one.server.address().address,'127.0.0.1');
  await one.access(false);
  for(const route of ['/api/chats','/api/web/session','/','/app.js'])assert.equal((await one.call(route,{headers:{...remote,cookie}})).status,403,route);
  await one.access(true);
  assert.equal((await one.call('/api/chats',{headers:{...remote,cookie}})).status,200);
  const kinds=(await one.call('/api/agent/devices')).json.audit.map(entry=>entry.kind);
  assert.deepEqual(kinds.filter(kind=>kind.startsWith('access-')),['access-on','access-off','access-on']);
  await one.close();
  const two=await fixture(t,{dataDir});
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true,maxRetries:4}));
  assert.equal((await two.call('/api/chats',{headers:{...remote,cookie}})).status,200);
});

test('Phone access ends a running reply on a paired device when it is turned off',{timeout:20000},async t=>{
  const {call,access,pair,store,localModels}=await fixture(t);
  await access(true);
  const cookie=cookieOf(await pair(remote)), chat=await store.createChat();
  let stopped;
  localModels.streamChat=opts=>new Promise((resolve,reject)=>{opts.onDelta('First words');opts.signal.addEventListener('abort',()=>{stopped=true;reject(opts.signal.reason)},{once:true})});
  const ended=await call('/api/chat/'+chat.id+'/stream',{method:'POST',body:{message:'Tell me a story',expectedModel:activeModel},headers:{...remote,cookie},onResponse:(res,resolve)=>{
    let off=false;
    res.on('data',part=>{if(!off&&String(part).includes('First words')){off=true;void access(false)}}).on('error',()=>{}).on('close',()=>resolve(res.complete?'complete':'cut off'));
  }});
  assert.equal(ended,'cut off');
  for(let i=0;!stopped&&i<100;i++)await delay(20);
  assert.ok(stopped);
});

test('Phone access can only be changed on this PC',async t=>{
  const {call,access,pair,calls}=await fixture(t);
  await access(true);
  const cookie=cookieOf(await pair(remote));
  const {token}=(await call('/api/agent/devices/token',{method:'POST',body:{name:'CLI'}})).json;
  calls.length=0;
  for(const headers of [{...remote,cookie},{...remote,authorization:'Bearer '+token}]){
    assert.equal((await access(false,headers)).status,403);
    assert.equal((await call('/api/agent/phone-access',{headers})).status,403);
    const devices=await call('/api/agent/devices',{headers});
    assert.equal(devices.status,200);
    assert.equal(devices.json.onThisPc,false);
  }
  assert.deepEqual(calls,[],'A remote request must not start programs on this PC');
  // Web pages elsewhere, including another program's page on this PC.
  for(const headers of [{origin:'https://evil.example'},{origin:'http://localhost:9999'},{origin:'null'},{'sec-fetch-site':'cross-site'}])
    assert.equal((await access(false,headers)).status,403,JSON.stringify(headers));
  assert.equal((await call('/api/web/session',{headers:remote})).status,200);
});

test('Requests passed on by a proxy never count as this PC, whatever Host they name',async t=>{
  const {port,call,access,pair}=await fixture(t);
  const local='127.0.0.1:'+port;
  const marks=[{'x-forwarded-for':'127.0.0.1'},{'x-forwarded-host':local},{'x-forwarded-proto':'http'},{forwarded:'for=127.0.0.1;host=localhost'},{via:'1.1 proxy'},{'x-real-ip':'127.0.0.1'},{'tailscale-user-login':'me@example.com'}];
  for(const mark of marks)assert.equal((await call('/api/chats',{headers:{host:'localhost:'+port,...mark}})).status,403,JSON.stringify(mark));
  await access(true);
  for(const mark of marks){
    const headers={host:'localhost:'+port,...mark};
    assert.equal((await call('/api/chats',{headers})).status,401,JSON.stringify(mark));
    assert.equal((await access(false,headers)).status,401);
    assert.equal((await call('/api/agent/devices/pairing',{method:'POST',body:{},headers})).status,401);
  }
  for(const host of [PHONE,'localhost.evil.example','127.0.0.1.evil.example','localhost@evil.example','evil.example:'+port,'0.0.0.0:'+port])
    assert.notEqual((await call('/api/chats',{headers:{host}})).status,200,host);
  // Like Tailscale: keep the Host of the visitor and add the forwarding headers.
  const proxy=http.createServer((req,res)=>{
    const headers={...req.headers,'x-forwarded-host':req.headers.host,'x-forwarded-proto':'https','x-forwarded-for':'100.64.0.7'};
    req.pipe(http.request({host:'127.0.0.1',port,path:req.url,method:req.method,headers},answer=>{res.writeHead(answer.statusCode,answer.headers);answer.pipe(res)}));
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  t.after(()=>{proxy.closeAllConnections();proxy.close()});
  const visit=(route,headers)=>new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port:proxy.address().port,path:route,headers,agent:false},res=>{res.resume();resolve(res.statusCode)}).on('error',reject));
  assert.equal(await visit('/api/chats',{host:'localhost:'+port}),401);
  assert.equal(await visit('/api/agent/phone-access',{host:local}),401);
  assert.equal(await visit('/api/chats',{host:PHONE}),401);
  const paired=await pair({...remote,'x-forwarded-proto':'https','x-forwarded-host':PHONE,origin:'https://'+PHONE});
  assert.match(String(paired.headers['set-cookie']),/HttpOnly; SameSite=Strict;.*; Secure/);
  assert.equal(await visit('/api/chats',{host:PHONE,cookie:cookieOf(paired)}),200);
});

test('Phone access through the environment variable keeps working and says so',async t=>{
  process.env.JARVIS_ALLOW_REMOTE='1';
  t.after(()=>{delete process.env.JARVIS_ALLOW_REMOTE});
  const env=await fixture(t);
  delete process.env.JARVIS_ALLOW_REMOTE;
  const state=(await env.call('/api/agent/phone-access')).json;
  assert.deepEqual([state.enabled,state.forced],[true,'environment']);
  assert.equal((await env.access(false)).json.enabled,true);
  assert.equal((await env.call('/api/web/session',{headers:remote})).status,200);
  const start=await fixture(t,{start:{allowRemote:true}});
  assert.equal((await start.call('/api/agent/phone-access')).json.forced,'start');
});

test('Tailscale states and addresses come from its own read-only answers',async()=>{
  const ask=(status,serve)=>tailscaleState(3214,async args=>args[0]==='status'?status:serve);
  assert.deepEqual(await ask(null,null),{state:'missing'});
  assert.deepEqual(await ask({BackendState:'NoState',Self:{DNSName:''}},{}),{state:'disconnected',signIn:false});
  assert.deepEqual(await ask({BackendState:'NeedsLogin'},{}),{state:'disconnected',signIn:true});
  const found=await ask(running,{});
  assert.deepEqual([found.state,found.address],['connected','https://'+PHONE]);
  assert.equal((await ask({BackendState:'Running',Self:{}},{})).address,null);
  assert.deepEqual(await ask(running,serving(3214)),{state:'ready',address:'https://'+PHONE,funnel:false,rawTcp:false,taken:false});
  assert.deepEqual(await tailscaleState(3214,async()=>{throw Error('Timed out')}),{state:'unknown'});
  // Serving is unknown when only that question fails.
  assert.equal((await tailscaleState(3214,async args=>{if(args[0]==='serve')throw Error('no');return running})).state,'connected');

  const other=readServe(serving(3000),3214);
  assert.deepEqual([other.address,other.taken],[null,true]);
  const site=(Proxy,at='443',tcp={HTTPS:true})=>({TCP:{[at]:tcp},Web:{[PHONE+':'+at]:{Handlers:{'/':{Proxy}}}}});
  for(const target of ['3214','localhost:3214','http://localhost:3214','http://127.0.0.1:3214/','https+insecure://localhost:3214'])assert.equal(readServe(site(target),3214).address,'https://'+PHONE,target);
  for(const target of ['http://192.168.1.4:3214','http://evil.example:3214','32140','http://127.0.0.1:32140'])assert.equal(readServe(site(target),3214).address,null,target);
  assert.equal(readServe(site('3214','8443'),3214).address,'https://'+PHONE+':8443');
  assert.equal(readServe(site('3214','80',{HTTP:true}),3214).address,'http://'+PHONE);
  assert.equal(readServe({Foreground:{session:serving(3214)}},3214).address,'https://'+PHONE);
  assert.equal(readServe({Web:{[PHONE+':443']:{Handlers:{'/files':{Proxy:'3214'}}}}},3214).address,null);
  assert.equal(readServe({...serving(3214),AllowFunnel:{[PHONE+':443']:true}},3214).funnel,true);
  assert.equal(readServe({TCP:{3214:{TCPForward:'127.0.0.1:3214'}}},3214).rawTcp,true);
  for(const nothing of [null,{},{Web:null},{Web:{[PHONE+':443']:null}},{TCP:{443:null}}])assert.equal(readServe(nothing,3214).address,null);
});

test('Tailscale is asked only while access is on, and not again for every look',async t=>{
  let now=1000;
  const calls=[], run=async args=>{calls.push(args.join(' '));return args[0]==='status'?running:{}};
  const {call,access}=await fixture(t,{start:{phoneAccessOptions:{run,now:()=>now}}});
  await call('/api/agent/phone-access');
  await call('/api/agent/devices');
  assert.deepEqual(calls,[]);
  assert.equal((await access(true)).json.tailscale.state,'connected');
  await call('/api/agent/phone-access');
  assert.deepEqual(calls.sort(),['serve status --json','status --json --peers=false']);
  await call('/api/agent/phone-access?fresh=1');
  assert.equal(calls.length,4);
  now+=5000;
  await call('/api/agent/phone-access');
  assert.equal(calls.length,6);
});

test('Devices panel turns access on, explains each step and shows the pairing code there',{timeout:60000},async t=>{
  const {url,port,tailscale,call,access}=await fixture(t);
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1100,height:800}});
  context.setDefaultTimeout(12000);
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:url});
  const page=await context.newPage(), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url+'/?tab=devices');
  const toggle=page.locator('#agent-phone-access'), panel=page.locator('#agent-panel'), state=page.locator('#agent-phone-state');
  const on=value=>page.locator('#agent-phone-access:not([disabled])[aria-checked="'+value+'"]').waitFor();
  await on(false);
  assert.equal(await panel.locator('.agent-steps').count(),0);
  assert.doesNotMatch(await panel.textContent(),/JARVIS_/);
  await toggle.focus();
  await page.keyboard.press('Space');
  await on(true);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'agent-phone-access');
  assert.match(await state.textContent(),/not connected/);
  assert.match(await panel.textContent(),/Jarvis uses port \d+ instead of 3214/);
  assert.equal(await page.locator('#agent-phone-address').count(),0);
  await page.click('[data-action="agent-phone-copy"]');
  await page.waitForFunction(text=>navigator.clipboard.readText().then(copied=>copied===text),'tailscale serve --bg '+port);

  const check=async pattern=>{await page.click('#agent-phone-check');await page.waitForFunction(text=>new RegExp(text).test(document.querySelector('#agent-phone-state')?.textContent),pattern)};
  tailscale.status=null;await check('not found');
  tailscale.status={BackendState:'NeedsLogin'};await check('nobody is signed in');
  tailscale.status=Error('Timed out');await check('did not answer');
  tailscale.status=running;await check('step 2 is still missing');
  assert.equal(await page.locator('#agent-phone-address').textContent(),'https://'+PHONE);
  tailscale.serve=serving(port);await check('Ready');
  assert.equal(await panel.locator('.agent-warning').count(),1);
  tailscale.serve={...serving(port),AllowFunnel:{[PHONE+':443']:true}};tailscale.serve.TCP[3214]={TCPForward:'localhost:'+port};
  await page.click('#agent-phone-check');
  await page.getByText('Anyone on the internet can open its pairing page').waitFor();
  await page.getByText('count as this PC and need no pairing code').waitFor();

  assert.equal(await page.locator('[data-action="agent-device-pair"]').count(),1);
  await page.click('.agent-steps [data-action="agent-device-pair"]');
  const code=(await page.locator('.agent-steps .agent-pairing strong').textContent()).split(': ')[1];
  assert.equal((await call('/api/web/pair',{method:'POST',body:{code,deviceName:'Test phone'},headers:remote})).status,200);
  assert.deepEqual(errors,[]);

  // On a phone-sized screen nothing sticks out sideways.
  await page.setViewportSize({width:360,height:740});
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth && [...document.querySelectorAll('#agent-panel *')].every(node=>node.getBoundingClientRect().right<=innerWidth+1));
  await toggle.click();
  await on(false);
  assert.equal(await panel.locator('.agent-steps').count(),0);
  assert.equal((await call('/api/web/session',{headers:remote})).status,403);

  // A paired device sees where the switch is, but does not get one.
  await access(true);
  await page.route('**/api/agent/devices',async route=>{const answer=await route.fetch();await route.fulfill({json:{...await answer.json(),onThisPc:false}})});
  await page.goto(url+'/?tab=devices');
  await page.getByText('turned on and off on the PC that runs Jarvis').waitFor();
  assert.equal(await toggle.count(),0);
  assert.deepEqual(errors,[]);
});
