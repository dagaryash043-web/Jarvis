import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {desktopShell} from './desktop-shell.js';

const createFinishNotice=createRequire(import.meta.url)('../finish-notice.cjs');
const activeModel={type:'gguf',id:'d'.repeat(16)};
async function until(check,timeout=15000){const end=Date.now()+timeout;while(Date.now()<end){const value=await check();if(value)return value;await delay(25)}assert.fail('Timed out')}

function fixture(){
  const f={settings:{},away:true,busy:false,notes:[],opened:[],held:[],
    last:()=>f.notes.at(-1)};
  f.notice=createFinishNotice({settings:()=>f.settings,away:()=>f.away,busy:()=>f.busy,joinMs:20,checkMs:10,
    notify:(title,body,click)=>f.notes.push({title,body,click}),open:target=>f.opened.push(target),
    blocker:{start:kind=>f.held.push({kind,on:true})-1,stop:id=>{assert.equal(f.held[id].on,true);f.held[id].on=false}}});
  return f;
}

test('only a long reply that nobody watches is announced, without its text, and a click opens its chat',()=>{
  const f=fixture(),id=randomUUID();
  assert.equal(f.notice.reply({id,assistant:true,ms:19000}),false);
  assert.equal(f.notice.reply(undefined),false);
  f.away=false;
  assert.equal(f.notice.reply({id,ms:60000}),false);
  f.away=true;
  f.settings.notifyFinished=false;
  assert.equal(f.notice.reply({id,ms:60000}),false);
  f.settings.notifyFinished=true;
  assert.equal(f.notice.reply({id,assistant:true,ms:20000,title:'Divorce plan',text:'Secret'}),true);
  assert.equal(f.notes.length,1);
  assert.doesNotMatch(JSON.stringify(f.notes),/Divorce|Secret/);
  f.last().click();
  assert.deepEqual(f.opened.at(-1),{kind:'chat',id,assistant:true});
  f.notice.reply({id,ms:20000,failed:true});
  assert.match(f.last().title,/stopped early/);
  // An address or path instead of a chat ID only opens the window.
  for(const bad of ['../../x','https://example.com',{toString:()=>id},undefined]){
    f.notice.reply({id:bad,ms:20000});
    f.last().click();
    assert.equal(f.opened.at(-1),null);
  }
});

test('tasks that end together give one notice, and none when the owner came back',async()=>{
  const f=fixture();
  f.notice.task({id:'a',code:true,failed:false});
  await until(()=>f.notes.length===1);
  assert.match(f.last().title,/Code task finished/);
  f.last().click();
  assert.deepEqual(f.opened,[{kind:'task',id:'a'}]);
  for(const id of ['b','c','d'])f.notice.task({id,code:false,failed:id==='c'});
  await until(()=>f.notes.length===2);
  assert.match(f.last().title+f.last().body,/3 tasks ended.*1 needs attention/);
  f.last().click();
  assert.deepEqual(f.opened.at(-1),{kind:'tasks'});
  f.notice.task({id:'e',code:false,failed:true});
  await until(()=>f.notes.length===3);
  assert.match(f.last().title,/Background task needs attention/);
  f.notice.task({id:'f',code:false,failed:false});
  f.away=false;
  await delay(60);
  assert.equal(f.notes.length,3);
});

test('reminders and approvals always reach the owner, results follow the setting',()=>{
  const f=fixture(),id=randomUUID();
  f.settings.notifyFinished=false;
  assert.equal(f.notice.schedule({id:'s',title:'Scheduled result ready',kind:'task'}),false);
  assert.equal(f.notice.approval({id}),true);
  f.last().click();
  assert.deepEqual(f.opened,[{kind:'chat',id,assistant:false}]);
  f.away=false;
  assert.equal(f.notice.approval({id}),false);
  assert.equal(f.notice.schedule({id:'s',title:'Reminder due',kind:'reminder'}),true);
  f.last().click();
  assert.deepEqual(f.opened.at(-1),{kind:'schedule',id:'s'});
  f.settings.notifyFinished=true;
  assert.equal(f.notice.schedule({id:'s',title:'Scheduled result ready',kind:'task'}),false);
  f.away=true;
  assert.equal(f.notice.schedule({id:'s',title:'Scheduled result ready',kind:'task'}),true);
});

test('the PC stays awake only while work runs and the setting is on',async()=>{
  const f=fixture(),on=()=>f.held.filter(h=>h.on).length;
  f.notice.start();
  assert.equal(f.held.length,0);
  f.busy=true;
  await until(()=>on()===1);
  await delay(40);
  assert.deepEqual(f.held,[{kind:'prevent-app-suspension',on:true}]);
  f.busy=false;
  await until(()=>on()===0);
  f.busy=true;
  await until(()=>on()===1);
  f.settings.stayAwake=false;
  await until(()=>on()===0);
  f.settings.stayAwake=true;
  await until(()=>on()===1);
  f.notice.stop();
  assert.equal(on(),0);
  await delay(30);
  assert.equal(on(),0);
});

async function serverFixture(t){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-notice-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,agent:async()=>assert.fail('No cloud calls')});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:6})});
  await server.store.updateSettings({activeModel,toolPolicy:'ask'});
  server.localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  return server;
}

test('the settings accept only on and off and start switched on',async t=>{
  const {url,store}=await serverFixture(t);
  const put=body=>fetch(url+'/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const first=await store.getRawSettings();
  assert.equal(first.notifyFinished,true);
  assert.equal(first.stayAwake,true);
  assert.equal(first.reopenFolder,false);
  for(const key of ['notifyFinished','stayAwake','reopenFolder']){
    for(const bad of ['on',1,null]){
      const response=await put({[key]:bad});
      assert.equal(response.status,400);
      assert.match((await response.json()).error,/on or off/);
    }
    assert.equal((await (await put({[key]:false})).json())[key],false);
  }
  assert.equal((await store.getRawSettings()).stayAwake,false);
});

test('Jarvis is busy during replies and tasks and reports only tasks that nobody waits for',async t=>{
  const server=await serverFixture(t), {agent,app,localModels,store,url}=server;
  const ended=[];
  agent.subagents.onEnd=task=>ended.push(task);
  let gate=Promise.withResolvers();
  localModels.streamChat=async opts=>{await Promise.race([gate.promise,new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true}))]);opts.onDelta?.('Done');return 'Done'};
  assert.equal(app.locals.isBusy(),false);
  const task=await agent.subagents.spawn({objective:'Write a line'},{wait:false});
  assert.equal(app.locals.isBusy(),true);
  gate.resolve();
  await until(()=>ended.length===1);
  assert.deepEqual(ended,[{id:task.id,code:false,failed:false}]);
  await until(()=>!app.locals.isBusy());
  // The caller is waiting for this one and sees the result itself.
  await agent.subagents.spawn({objective:'Write a line'},{wait:true});
  gate=Promise.withResolvers();
  const stopped=await agent.subagents.spawn({objective:'Write a line'},{wait:false});
  await until(()=>agent.subagents.get(stopped.id).task.status==='running');
  agent.subagents.cancel(stopped.id);
  await until(()=>!app.locals.isBusy());
  assert.equal(ended.length,1);
  localModels.streamChat=async()=>{throw Error('Out of memory')};
  await agent.subagents.spawn({objective:'Write a line'},{wait:false});
  await until(()=>ended.length===2);
  assert.equal(ended[1].failed,true);
  gate=Promise.withResolvers();
  localModels.streamChat=async opts=>{await gate.promise;opts.onDelta('Done');return 'Done'};
  const chat=await store.createChat();
  const reply=fetch(url+'/api/chat/'+chat.id+'/stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Hello there',expectedModel:activeModel})}).then(r=>r.text());
  await until(()=>app.locals.isBusy());
  gate.resolve();
  assert.match(await reply,/"done"/);
  await until(()=>!app.locals.isBusy());
});

test('the page reports a reply by its chat ID and a clicked notice opens that chat',{timeout:60000},async t=>{
  const {url,store,localModels}=await serverFixture(t);
  localModels.streamChat=async opts=>{opts.onDelta('Private words');return 'Private words'};
  const other=await store.createChat({title:'Other chat'});
  other.messages.push({id:randomUUID(),role:'user',content:'Find me again',createdAt:new Date().toISOString()});
  await store.saveChat(other);
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage(), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{window.told=[];window.jarvisDesktop={background:async(...args)=>{window.told.push(args);return {}},onSchedule:()=>{},onOpen:callback=>{window.openTarget=callback}}});
  // The click can arrive before the page has loaded its chats.
  await page.addInitScript(id=>{document.addEventListener('DOMContentLoaded',()=>setTimeout(()=>window.openTarget({kind:'chat',id,assistant:false})))},other.id);
  await page.goto(url);
  await page.getByText('Find me again').waitFor();
  await page.fill('#prompt','Hello there');
  await page.press('#prompt','Enter');
  await page.getByText('Private words').waitFor();
  const told=await until(()=>page.evaluate(()=>window.told.find(([operation])=>operation==='finished')));
  assert.deepEqual({...told[1],ms:0},{id:other.id,assistant:false,ms:0,failed:false});
  assert.ok(told[1].ms>0&&told[1].ms<20000);
  await page.evaluate(()=>window.openTarget({kind:'tasks'}));
  await page.locator('#agent-task-objective').waitFor();
  await page.evaluate(()=>window.openTarget({kind:'schedule',id:'00000000-0000-4000-8000-000000000000'}));
  await page.locator('#schedules-dialog[open]').waitFor();
  assert.deepEqual(errors,[]);
});

test('the desktop program announces work to its own page only and lets the PC sleep afterwards',{timeout:60000},async t=>{
  const shell=await desktopShell(t), id=randomUUID();
  const finished=()=>shell.invoke('jarvis:background','finished',{id,assistant:false,ms:30000});
  await finished();
  assert.equal((await shell.state()).notes.length,0,'The owner is looking at the window');
  await shell.tell('set',{focused:false});
  for(const as of ['frame','other','site'])await assert.rejects(shell.invokeAs(as,'jarvis:background','finished',{id,ms:30000}),/in the Jarvis window/);
  await finished();
  await shell.invoke('jarvis:background','attention',{id,assistant:true});
  let state=await shell.state();
  assert.deepEqual(state.notes.map(note=>note.title),['Jarvis · Your reply is ready','Jarvis · Approval needed']);
  assert.deepEqual(state.sent,[]);
  await shell.tell('hide');
  await shell.tell('click',1);
  state=await shell.state();
  assert.equal(state.shown,true);
  assert.deepEqual(state.sent,[{channel:'jarvis:open',value:{kind:'chat',id,assistant:true}}]);
  // The switch works at once, without a restart.
  await fetch(shell.url+'/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{"notifyFinished":false}'});
  await shell.tell('hide');
  await finished();
  assert.equal((await shell.state()).notes.length,2);
  assert.deepEqual((await shell.state()).blockers,[]);
});
