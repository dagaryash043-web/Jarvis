import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {BrowserTask,launchBrowser} from '../server/browser.js';
import {BrowserSessions,browserRequest} from '../server/browser-sessions.js';
import {SignIns,onlySite} from '../server/browser-signins.js';
import {saveDownload} from '../server/workspace.js';
import {startServer} from '../server/index.js';

const url='https://192.0.2.31/', other='https://192.0.2.44/';
const form='<title>Account</title><h1 id="who"></h1><form action="/send"><label>Report <input type="file" id="f"></label><button type="button" id="pick">Attach file</button></form><p id="out"></p>'+
  '<a href="/files/report.csv">Monthly report</a><a href="/files/setup.exe">Setup</a><button id="make">Export</button><input aria-label="Note">'+
  '<script>who.textContent="Hello "+(document.cookie.match(/user=(\\w+)/)?.[1]||"guest")+" "+(localStorage.getItem("theme")||"");'+
  'f.onchange=async()=>{out.textContent=f.files[0].name+":"+await f.files[0].text()};pick.onclick=()=>f.click();'+
  'make.onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob(["made,1"]));a.download="made.csv";a.click()}</script>';
class Fixture extends BrowserTask{
  async start(){
    await super.start();
    await this.context.route('**/*',route=>route.fulfill({contentType:'text/html',body:form}));
    this.context.request.get=async address=>{
      const name=new URL(address).pathname.split('/').at(-1);
      if(name==='report.csv')return {status:()=>302,headers:()=>({location:'/files/final.csv'}),ok:()=>false};
      return {status:()=>200,ok:()=>true,headers:()=>({'content-disposition':'attachment; filename="'+(name==='final.csv'?'Report 2026.csv':name)+'"'}),body:async()=>Buffer.from('a,b\n1,2\n')};
    };
  }
}
const protect={available:()=>true,encrypt:text=>Buffer.from('sealed'+text).toString('base64'),decrypt:data=>Buffer.from(data,'base64').toString().replace(/^sealed/,'')};
async function setup(t,options={}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-account-'));
  await fs.mkdir(path.join(dataDir,'workspace'));
  await fs.writeFile(path.join(dataDir,'workspace','notes.txt'),'Order 17');
  const signIns=new SignIns({dataDir,protect,...options});
  await signIns.ready;
  const sessions=new BrowserSessions({create:()=>new Fixture(),services:{signIns,dataDir}});
  t.after(async()=>{await sessions.reset();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  const turn=()=>sessions.turn('chat','model',new AbortController().signal);
  const step=async(args,direct=true)=>{const now=turn(), plan=now.plan(args,direct);const result=await plan.run();await now.release();return {...result,plan}};
  return {dataDir,signIns,sessions,turn,step};
}
const saveSite=(signIns,site='192.0.2.31')=>{signIns.sites[site]={savedAt:new Date().toISOString(),data:protect.encrypt(JSON.stringify({
  cookies:[{name:'user',value:'ann',domain:site,path:'/',expires:-1,httpOnly:false,secure:true,sameSite:'Lax'}],origins:[{origin:'https://'+site,localStorage:[{name:'theme',value:'dark'}]}]}))}};

test('uploads use only workspace files, downloads never overwrite and both always ask',{timeout:60000},async t=>{
  const {dataDir,step,turn}=await setup(t);
  const opened=await step({action:'open',url});
  assert.equal(opened.plan.requireConfirm,false);
  assert.match(opened.text,/1\. file Report/);
  assert.match(opened.text,/2\. button Attach file/);
  const up=await step({action:'upload',control:1,file:'notes.txt'});
  assert.equal(up.plan.requireConfirm,true);
  assert.equal(up.plan.display.sends_to,'192.0.2.31');
  assert.match(up.text,/notes\.txt:Order 17/);
  assert.match(up.summary,/Added notes\.txt/);
  // A styled button that opens the file picker works too.
  assert.match((await step({action:'upload',control:2,file:'notes.txt'})).summary,/Added notes\.txt to control 2/);
  for(const file of ['../data/settings.json','missing.txt','C:\\x.txt']){await assert.rejects(step({action:'upload',control:1,file}),/file name|unavailable/i,file);await step({action:'read'})}
  const down=await step({action:'download',control:3});
  assert.equal(down.plan.requireConfirm,true);
  assert.deepEqual(down.files.map(f=>f.name),['Report 2026.csv']);
  assert.equal(await fs.readFile(path.join(dataDir,'workspace','Report 2026.csv'),'utf8'),'a,b\n1,2\n');
  assert.equal((await step({action:'download',control:3})).files[0].name,'Report 2026 (2).csv');
  await assert.rejects(step({action:'download',control:4}),/\.exe is not one of them/);
  await step({action:'read'});
  assert.equal((await step({action:'download',control:5})).files[0].name,'made.csv');
  // A page cannot leave a file behind without a download step.
  await step({action:'click',control:5});
  await delay(300);
  assert.deepEqual((await fs.readdir(path.join(dataDir,'workspace'))).sort(),['Report 2026 (2).csv','Report 2026.csv','made.csv','notes.txt']);
  await assert.rejects(async()=>turn().plan({action:'click',control:1},true),/Use upload/);
  assert.equal((await saveDownload(dataDir,'..\\..\\evil name?.txt',Buffer.from('x'))).artifact.name,'evil name_.txt');
  for(const name of ['run.bat','a.ps1','','x.lnk'])await assert.rejects(saveDownload(dataDir,name,Buffer.from('x')),/can download/);
});

test('a saved sign-in applies to its own site only and turns off automatic steps',{timeout:60000},async t=>{
  const {signIns,step,turn}=await setup(t);
  saveSite(signIns);
  const open=await step({action:'open',url});
  assert.equal(open.plan.requireConfirm,true);
  assert.match(open.plan.display.signed_in,/saved sign-in for 192\.0\.2\.31/);
  assert.match(open.text,/Hello ann dark/);
  for(const [args,asks] of [[{action:'click',control:5},true],[{action:'fill',control:6,text:'x'},true],[{action:'open',url:other},true],[{action:'scroll',direction:'down'},false],[{action:'read'},false]])
    assert.equal(turn().plan(args,true).requireConfirm,asks,JSON.stringify(args));
  const elsewhere=await setup(t);
  saveSite(elsewhere.signIns);
  const plain=await elsewhere.step({action:'open',url:other});
  assert.equal(plain.plan.requireConfirm,false);
  assert.match(plain.text,/Hello guest/);
  const state={cookies:[{domain:'.example.org'},{domain:'app.example.org'},{domain:'accounts.idp.test'},{domain:'org'},{domain:'notexample.org'}],origins:[{origin:'https://app.example.org'},{origin:'https://accounts.idp.test'}]};
  assert.deepEqual(onlySite(state,'example.org'),{cookies:state.cookies.slice(0,2),origins:state.origins.slice(0,1)});
});

test('signing in by hand saves an encrypted session, and only the owner can start it',{timeout:60000},async t=>{
  const server=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html','set-cookie':'session=abc123; Path=/'}).end('<script>localStorage.setItem("token","t1")</script>Welcome')});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close()});
  const address='http://127.0.0.1:'+server.address().port+'/';
  const opened=[];
  // The owner's part, played by a script: wait for the page, then close it.
  const launch=async()=>{
    const browser=await launchBrowser(), newContext=browser.newContext.bind(browser);
    browser.newContext=async options=>{opened.push(options);const context=await newContext({...options,viewport:{width:800,height:600}});context.on('page',page=>{page.waitForLoadState('load').then(()=>delay(250)).then(()=>page.close()).catch(()=>{})});return context};
    return browser;
  };
  const f=await setup(t,{launch,pollMs:40,check:async value=>new URL(value)});
  assert.throws(()=>f.turn().plan({action:'sign_in',url:address},false),/Only you/);
  const plan=f.turn().plan(browserRequest('/browse sign in '+address).args,true);
  assert.equal(plan.requireConfirm,true);
  assert.match(plan.display.what_happens,/does not see what you type/);
  assert.match((await plan.run()).summary,/Saved your sign-in for 127\.0\.0\.1/);
  const raw=await fs.readFile(path.join(f.dataDir,'secrets','browser-signins.json'),'utf8');
  assert.doesNotMatch(raw,/abc123|session/);
  const state=f.signIns.state('127.0.0.1');
  assert.equal(state.cookies[0].value,'abc123');
  assert.equal(state.origins[0].localStorage[0].value,'t1');
  const again=new SignIns({dataDir:f.dataDir,protect});
  await again.ready;
  assert.deepEqual(again.list().map(s=>s.site),['127.0.0.1']);
  await again.remove('127.0.0.1');
  assert.deepEqual(again.list(),[]);
  await assert.rejects(new SignIns({dataDir:f.dataDir}).signIn(address),/desktop app/);
  const empty=await setup(t,{launch:async()=>({newContext:async()=>({newPage:async()=>({goto:async()=>{}}),pages:()=>[],storageState:async()=>({cookies:[],origins:[]})}),close:async()=>{}}),check:async value=>new URL(value)});
  await assert.rejects(empty.signIns.signIn(address),/No sign-in[^]*was found/);
});

test('saved sign-ins can be listed and removed, and removing one closes open pages',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-account-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,protect});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  const signIns=server.app.locals.browsers.services.signIns;
  await signIns.ready;
  saveSite(signIns,'example.org');
  const revision=server.app.locals.browsers.revision;
  const list=await (await fetch(server.url+'/api/browser-signins')).json();
  assert.deepEqual([list.available,list.sites[0].site],[true,'example.org']);
  assert.doesNotMatch(JSON.stringify(list),/ann|data/);
  assert.equal((await fetch(server.url+'/api/browser-signins/example.org',{method:'DELETE'})).status,200);
  assert.ok(server.app.locals.browsers.revision>revision);
  assert.equal((await fetch(server.url+'/api/browser-signins/example.org',{method:'DELETE'})).status,404);
});
