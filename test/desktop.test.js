import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {startServer} from '../server/index.js';
import {bindWindow} from '../server/computer.js';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DesktopSession,desktopPanel,desktopRequest } from '../server/desktop.js';
import { nativeDesktop } from '../server/computer.js';
import { createApprovals } from '../server/approvals.js';

const windows=[
  {pid:711,handle:32,start:'157',process:'Fixture',title:'Report'},
  {pid:711,handle:33,start:'157',process:'Fixture',title:'Invoice'}
];
const controls=[
  {name:'Test label',role:'Text',runtime:'abc',enabled:true,actions:[]},
  {name:'Name',role:'Edit',runtime:'def',revision:'private fingerprint',enabled:true,actions:['set']},
  {name:'Submit',role:'Button',runtime:'ghi',enabled:true,actions:['invoke']}
];
const fake=calls=>async request=>{
  calls.push(request);
  if(request.kind==='windows')return {windows};
  if(request.kind==='inspect')return {controls};
  return {ok:true};
};

test('desktop controls are unique to one listing and inspection, expire and cannot be substituted',async()=>{
  const calls=[];
  let time=100;
  const desktop=new DesktopSession(fake(calls),()=>time);
  const set={window:2,control:2,operation:'set',text:'Review only'};
  assert.throws(()=>desktop.prepare('computer_control',set));
  const list=await desktop.prepare('computer_windows').run();
  assert.doesNotMatch(JSON.stringify(list),/handle|start/);
  assert.equal(list.windows.length,2);
  assert.throws(()=>bindWindow(windows,{pid:711}),/Multiple/);
  const inspection=desktop.prepare('computer_inspect',{window:2});
  assert.match(inspection.display.window,/Invoice/);
  const report=await inspection.run();
  assert.doesNotMatch(JSON.stringify(report),/private fingerprint|runtime/);
  assert.throws(()=>desktop.prepare('computer_control',{...set,window:1}));
  assert.throws(()=>desktop.prepare('computer_control',{...set,operation:'invoke'}));
  assert.throws(()=>desktop.prepare('computer_control',{...set,control:1}));
  const a=desktop.prepare('computer_control',{...set,handle:32,runtime:'fake'});
  assert.match(a.display.window,/Invoice/);
  assert.equal(a.display.control.label,'Name');
  assert.equal(a.display.replace_entire_field_with,'Review only');
  const b=desktop.prepare('computer_control',set);
  await a.run();
  assert.equal(calls[2].window.handle,33);
  assert.equal(calls[2].control.runtime,'def');
  assert.equal(calls[2].text,'Review only');
  await assert.rejects(b.run(),/inspect/);
  assert.throws(()=>desktop.prepare('computer_control',set));
  const filtered=await desktop.prepare('computer_inspect',{window:1,filter:'submit'}).run();
  assert.deepEqual(filtered.controls.map(c=>c.label),['Submit']);
  const stale=desktop.prepare('computer_control',{window:1,control:1,operation:'invoke'});
  time+=181000;
  await assert.rejects(stale.run(),/inspect/);
  assert.equal(calls.length,4);
});

test('installed app launch uses a returned app only, binds the default destination and expires',async()=>{
  const calls=[];
  let now=100;
  const desktop=new DesktopSession(async req=>{
    calls.push(req);
    if(req.kind==='find_app')return {apps:[{name:'Demo App',identity:'Demo!local'}]};
    return {ok:true};
  },()=>now);
  const find=()=>desktop.prepare('computer_find_app',{query:'Demo'}).run();
  const launch=()=>desktop.prepare('computer_start_app',{choice:1,identity:'bad path',command:'ignored'});
  assert.throws(launch);
  const found=await find();
  assert.equal(found.apps[0].name,'Demo App');
  assert.doesNotMatch(JSON.stringify(found),/Demo!local/);
  const old=launch();
  now+=181000;
  await assert.rejects(old.run(),/Find/);
  await find();
  const approved=launch();
  assert.equal(approved.display.windows_entry,'Demo!local');
  await approved.run();
  assert.deepEqual(calls.at(-1),{kind:'start_app',choice:{name:'Demo App',identity:'Demo!local'}});
  assert.throws(launch);
});

test('manual panel actions require fresh approval and respect permission changes and disconnect',async t=>{
  let allowed=true;
  const store={getRawSettings:async()=>({toolPolicy:'ask'}),getEnabledToolMap:async()=>({'computer-use':allowed})};
  const calls=[],approvals=createApprovals(store),desktop=desktopPanel(approvals,fake(calls));
  t.after(()=>desktop.close());
  const review=async params=>(await desktop.action(params)).approval;
  const allow=async step=>(await approvals.decide(step.id,true)).result;
  const list=await review({action:'windows'});
  assert.equal(calls.length,0);
  const {session}=await allow(list);
  assert.equal(calls.length,1);
  const inspect={session,action:'inspect',window:1};
  await assert.rejects(review({...inspect,session:'fake'}));
  await allow(await review(inspect));
  const change={session,action:'control',window:1,control:3,operation:'invoke'};
  const first=await review(change);
  assert.equal(first.args.control.label,'Submit');
  await approvals.decide(first.id,false);
  assert.equal(await allow(first),undefined);
  const second=await review(change);
  allowed=false;
  await assert.rejects(allow(second),/blocked/);
  allowed=true;
  const third=await review(change);
  await desktop.action({action:'close',session});
  await assert.rejects(allow(third),/inspect/);
  assert.equal(calls.length,2);
  await assert.rejects(review({action:'open',app:'notepad.exe /unsafe'}));
  assert.equal(desktopRequest('Explain how to open Notepad'),null);
  assert.equal(desktopRequest('Please open calculator').args.app,'calculator');
  const request=await review({action:'open',app:'calculator',args:'ignore'});
  await allow(request);
  assert.deepEqual(calls.at(-1),{kind:'open',app:'calculator'});
});

test('chat goes through distinct approvals for listing, reading and using a named desktop control',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-desktop-test-'));
  const calls=[];
  const {store,localModels,url,close}=await startServer({port:0,dataDir,desktop:fake(calls)});
  t.after(async()=>{await close();await fs.rm(dataDir,{force:true,recursive:true})});
  const chat=await store.createChat();
  const id='c'.repeat(16);
  await store.updateSettings({activeModel:{type:'gguf',id}});
  localModels.resolve=async()=>({name:'fixture.gguf',id});
  localModels.streamChat=async ({executeTool,onDelta})=>{
    const list=await executeTool('computer_windows',{},'one');
    assert.match(list.text,/Invoice/);
    await executeTool('computer_inspect',{window:2},'two');
    const step=await executeTool('computer_control',{window:2,control:2,operation:'set',text:'Demo'},'three');
    onDelta(step.text);
  };
  const post=(route,body)=>fetch(url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const stream=await post('chat/'+chat.id+'/stream',{message:'Update the test field in Invoice.'});
  const approved=[];
  let buffer='',final;
  for await(const part of stream.body.pipeThrough(new TextDecoderStream())){
    const lines=(buffer+part).split('\n');buffer=lines.pop();
    for(const line of lines.filter(l=>l.startsWith('data: '))){
      const e=JSON.parse(line.slice(6));
      if(e.type==='approval'){
        assert.equal(calls.length,approved.length);
        approved.push(e.approval);
        await post('tool-approvals/'+e.approval.id,{approved:true});
      }
      if(e.type==='done')final=e.message;
    }
  }
  assert.equal(final.steps.length,3);
  assert.match(final.privateTo,/gguf/);
  assert.deepEqual(approved.map(a=>a.name),['computer_windows','computer_inspect','computer_control']);
  assert.equal(approved.at(-1).args.control.label,'Name');
  assert.equal(calls.at(-1).control.runtime,'def');
});

test('only opted-in Muse chats can run enabled tools automatically for this loaded model', {timeout:30000}, async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-muse-test-'));
  const calls=[];
  const {store,localModels,url,close}=await startServer({port:0,dataDir,desktop:fake(calls)});
  t.after(async()=>{localModels.loaded.clear();await close();await fs.rm(dataDir,{force:true,recursive:true})});
  const id='a'.repeat(16);
  const activeModel={type:'gguf',id};
  const post=(path,body,key)=>fetch(url+'/api/'+path,{
    method:'POST',headers:{'Content-Type':'application/json',...(key&&{'X-Jarvis-Muse':key})},
    body:JSON.stringify(body),signal:AbortSignal.timeout(7000)
  });
  const enable=()=>post('muse-auto',{id});
  const chat=await store.createChat();
  const assistant=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  const paths=['chat/'+chat.id+'/stream','assistant-chats/'+assistant.id+'/stream'];
  const send=(key,route=paths[0])=>post(route,{message:'Use the test app.',expectedModel:activeModel},key);
  await store.updateSettings({activeModel,toolPolicy:'off'});
  localModels.resolve=async()=>({name:'Muse-Glimmer.gguf',id});
  localModels.loadState={phase:'ready',id};
  const metadata={general:{architecture:'other'},tokenizer:{chat_template:'atem:function_calls'}};
  const model={fileInfo:{metadata}};
  localModels.loaded.set(id,{model});
  assert.equal((await enable()).status,409);
  assert.equal((await store.getRawSettings()).toolPolicy,'off');
  metadata.general.architecture='muse-glimmer';
  localModels.loadState.phase='loading';
  assert.equal((await enable()).status,409);
  localModels.loadState.phase='ready';
  const {key,settings}=await (await enable()).json();
  assert.ok(key);
  assert.equal(settings.toolPolicy,'ask');
  assert.equal((await send('not-a-grant')).status,409);
  const panel=await (await post('desktop',{action:'windows'},key)).json();
  assert.ok(panel.approval);
  await post('tool-approvals/'+panel.approval.id,{approved:false});
  assert.equal(calls.length,0);
  localModels.streamChat=async ({executeTool,onDelta})=>{
    await executeTool('computer_windows',{},'list');
    await executeTool('computer_inspect',{window:2},'inspect');
    await executeTool('computer_control',{window:2,control:2,operation:'set',text:'Demo'},'set');
    onDelta('Done');
  };
  for(const path of paths){
    const response=await send(key,path);
    const events=await response.text();
    assert.doesNotMatch(events,/"type":"approval"/);
    assert.match(events,/"type":"done"/);
    assert.ok(!events.includes(key));
  }
  assert.deepEqual(calls.map(c=>c.kind),['windows','inspect','control','windows','inspect','control']);
  assert.ok(!JSON.stringify(await store.getChat(chat.id)).includes(key));
  assert.ok(!(await fs.readFile(store.settingsFile,'utf8')).includes(key));
  await store.setToolEnabled('computer-use',false);
  await (await send(key)).text();
  assert.equal(calls.length,6);
  await store.setToolEnabled('computer-use',true);
  await store.updateSettings({toolPolicy:'ask'});
  assert.equal((await send(key)).status,409);
  const second=(await (await enable()).json()).key;
  await store.updateSettings({activeModel:{type:'agent'}});
  assert.equal((await enable()).status,409);
  await store.updateSettings({activeModel});
  assert.equal((await send(second)).status,409);
  const third=(await (await enable()).json()).key;
  localModels.loaded.set(id,{model});
  assert.equal((await send(third)).status,409);
  assert.equal(calls.length,6);
});

test('Windows UI Automation reads and edits only a synthetic test window and rejects changed controls',{
  skip:process.platform!=='win32',timeout:110000
},async t=>{
  const fixture=await fs.readFile(new URL('./windows-fixture.ps1',import.meta.url),'utf8');
  const proc=spawn(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(fixture,'utf16le').toString('base64')],
    {windowsHide:true,stdio:['ignore','pipe','pipe']});
  t.after(async()=>{if(proc.exitCode==null && !proc.killed){const exit=once(proc,'exit');proc.kill();await exit}});
  let errors='';
  proc.stderr.on('data',part=>{errors+=part});
  const ready=await Promise.race([once(proc.stdout,'data').then(([s])=>s.toString()),once(proc,'exit').then(()=>errors)]);
  assert.match(ready,/READY/);
  assert.ok(proc.pid);
  const native=request=>nativeDesktop(request,t.signal,proc.pid);
  const list=await native({kind:'windows'});
  assert.equal(list.windows.length,1);
  const [window]=list.windows;
  assert.equal(window.pid,proc.pid);
  assert.equal(window.title,'Jarvis UI Automation fixture');
  const inspect=async()=> (await native({kind:'inspect',window})).controls;
  const items=await inspect();
  const desktop=new DesktopSession(native);
  await desktop.prepare('computer_windows').run();
  const visual=await desktop.prepare('computer_inspect',{window:1,visual:true,expect:'Ready'}).run();
  assert.equal(visual.verified,true);
  assert.match(visual.visualText,/ready|apply|change|checkbox|automation/i);
  assert.doesNotMatch(visual.visualText,/DoNotRead|original value|synthetic secret/i);
  assert.ok(visual.controls.some(c=>c.bounds?.length===4));
  assert.equal((await desktop.prepare('computer_inspect',{window:1,expect:'Nonexistent fixture text'}).run()).failed,true);
  assert.doesNotMatch(JSON.stringify(items),/Hidden test password|DoNotRead|original value|synthetic secret/);
  const control=name=>{
    const found=items.find(i=>i.name===name);
    assert.ok(found,'Missing '+name+' in '+JSON.stringify(items.map(i=>[i.role,i.name,i.actions])));
    return found;
  };
  const field=control('Note');
  assert.ok(field.actions.includes('set'));
  const write={kind:'control',window,control:field,operation:'set',text:'synthetic note'};
  await native(write);
  await assert.rejects(native({...write,text:'stale edit'}),/changed/);
  const press=label=>native({kind:'control',window,control:control(label),operation:'invoke'});
  // UI Automation Invoke may return before the event handler has run.
  // Poll the visible state only. Never press a control a second time.
  const waitForLabel=async label=>{
    const deadline=Date.now()+8000;
    let labels;
    do {
      labels=(await inspect()).map(item=>item.name);
      if(labels.includes(label))return;
    } while(Date.now()<deadline);
    assert.fail('Expected '+label+' in '+JSON.stringify(labels));
  };
  await press('Apply note');
  await waitForLabel('Saved synthetic note');
  await press('Change caption');
  await waitForLabel('Changed');
  await assert.rejects(press('Apply note'),/changed/);
  await assert.rejects(native({kind:'inspect',window:{...window,title:'Different title'}}),/changed/);
  await assert.rejects(native({kind:'inspect',window:{...window,start:'0'}}),/changed/);
});
