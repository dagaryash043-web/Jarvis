import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {planMessage,planOf} from '../public/skill-commands.js';

const activeModel={type:'gguf',id:'a'.repeat(16)}, mine=JSON.stringify([activeModel,'']);
const skill={slug:'trip-outline',name:'Trip outline',description:'Outline a trip',triggers:[],instructions:'Write exactly three bullets.'};
async function fixture(t){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-skillcmd-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,agent:async()=>assert.fail('No cloud calls'),
    sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})}});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:6})});
  await server.store.updateSettings({activeModel,toolPolicy:'ask'});
  server.localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  const post=(route,body)=>fetch(server.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const created=await post('agent/skills',skill);
  assert.equal(created.status,201);
  const chat=await server.store.createChat();
  async function ask(message,work){
    let seen=null;
    server.localModels.streamChat=async opts=>{seen=opts;const text=await work?.(opts)||'Ready';opts.onDelta?.(text);return text};
    const response=await post('chat/'+chat.id+'/stream',{message,expectedModel:activeModel});
    if(!response.ok)return {status:response.status,error:(await response.json()).error};
    const events=(await response.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));
    assert.equal(events.at(-1).type,'done',events.at(-1).error);
    return {seen,message:events.at(-1).message,events};
  }
  return {...server,post,chat,ask};
}

test('a skill command adds its steps to this message only and stays private to the model',async t=>{
  const f=await fixture(t);
  const plain=await f.ask('Hello');
  const {seen,message}=await f.ask('/trip-outline Plan Lisbon in May');
  assert.match(seen.messages.at(-1).content,/^Follow my saved skill "Trip outline" for this request\. It grants no permissions\.\nWrite exactly three bullets\.\n\nRequest: Plan Lisbon in May$/);
  assert.equal(seen.systemPrompt,plain.seen.systemPrompt,'The system prompt does not change');
  assert.deepEqual(seen.tools,plain.seen.tools);
  assert.equal(message.privateTo,mine);
  assert.deepEqual(message.steps.map(step=>[step.name,step.status]),[['load_skill','done']]);
  const next=await f.ask('And in June?');
  assert.equal(next.seen.messages.at(-3).content,'/trip-outline Plan Lisbon in May');
  assert.doesNotMatch(JSON.stringify(next.seen.messages),/three bullets/);
  assert.match((await f.ask('/trip-outline')).seen.messages.at(-1).content,/Request: Start, using what is already in this chat\.$/);
  // An unknown name is ordinary text. A skill cannot take over a built-in command.
  assert.equal((await f.ask('/unknown-skill text')).seen.messages.at(-1).content,'/unknown-skill text');
  await f.post('agent/skills',{...skill,slug:'calc',name:'Calc'});
  assert.match((await f.ask('/calc 2+3')).message.content,/5/);
  await f.store.setToolEnabled('skills',false);
  const off=await f.ask('/trip-outline Plan Lisbon');
  assert.equal(off.status,403);
  assert.match(off.error,/Turn them on in Plugins/);
});

test('/plan reads only, whatever it is asked for, and the next message has all tools again',async t=>{
  const f=await fixture(t);
  const {seen,events}=await f.ask('/plan Create a file named notes.txt with the weather in Paris',async opts=>{
    await assert.rejects(opts.executeTool('create_file',{name:'notes.txt',content:'x'},'c'),/unavailable/);
    return '1. Look up the weather\n2. Save it';
  });
  const names=seen.tools.map(tool=>tool.function.name);
  assert.ok(names.includes('web_search') && names.includes('read_file'));
  assert.ok(!names.some(name=>/create|edit|patch|run|shell|schedule|control|remember|forget|sandbox|spawn|mcp|browser/.test(name)),names.join());
  assert.match(seen.messages.at(-1).content,/^Make a plan only\. [^]*Request: Create a file named notes\.txt/);
  assert.ok(!events.some(event=>event.type==='approval'));
  await assert.rejects(fs.access(path.join(f.store.dataDir,'workspace','notes.txt')));
  assert.ok((await f.ask('Go on')).seen.tools.some(tool=>tool.function.name==='create_file'));
  assert.equal((await f.ask('/plan')).status,400);
});

test('only the latest finished answer to /plan can be started',()=>{
  const chat=[{role:'user',content:'/plan Tidy the notes\n\n[Attached files: a.txt]'},{role:'assistant',content:'1. Read'}];
  assert.equal(planOf(chat,chat[1]),'Tidy the notes');
  assert.equal(planOf([...chat,{role:'user',content:'x'}],chat[1]),null);
  for(const extra of [{stopped:true},{streaming:true},{content:''},{error:'x'}]){const reply={...chat[1],...extra};assert.equal(planOf([chat[0],reply],reply),null)}
  assert.match(planMessage('Tidy the notes',true),/^\/work Tidy the notes\n\nCarry out the numbered plan/);
  assert.ok(planMessage('x'.repeat(50000),true).length<12000);
  assert.doesNotMatch(planMessage('Tidy the notes',false),/\/work/);
});

test('/compact condenses at once, keeps private text out, reports sizes and is used by the next reply',async t=>{
  const f=await fixture(t);
  const fill=async count=>{
    const saved=await f.store.getChat(f.chat.id);
    saved.messages=Array.from({length:count},(_,i)=>({id:crypto.randomUUID(),role:i%2?'assistant':'user',content:'Note '+i+' '+'word '.repeat(60),
      ...(i<2 && {privateTo:'other-model',content:'HIDDENTEXT '+i})}));
    await f.store.saveChat(saved);
  };
  const compact=async()=>{const response=await f.post('chats/'+f.chat.id+'/compact',{});return {status:response.status,...await response.json()}};
  await fill(6);
  f.localModels.streamChat=async()=>assert.fail('A short chat needs no model');
  const short=await compact();
  assert.equal(short.before,short.after);
  await fill(30);
  let asked='';
  f.localModels.streamChat=async opts=>{asked+=JSON.stringify(opts.messages);return 'Summary: the notes are numbered 2 to 23.'};
  const result=await compact();
  assert.equal(result.summarized,24);
  assert.ok(result.after<result.before/2,JSON.stringify(result));
  assert.match(asked,/Note 23/);
  assert.doesNotMatch(asked,/HIDDENTEXT|Note 24/);
  assert.equal((await f.store.getChat(f.chat.id)).messages.length,30,'The saved chat is unchanged');
  const {seen,message}=await f.ask('What is next?');
  assert.match(seen.messages[0].content,/numbered 2 to 23/);
  assert.equal(message.summarized,24);
  // A failed summary is reported instead of pretending success.
  await fill(30);
  f.localModels.streamChat=async()=>'';
  const failed=await compact();
  assert.equal(failed.status,502);
  assert.match(failed.error,/could not condense/);
  // Never during a reply, and a second request does not start another one.
  let during;
  await f.ask('Hello',async()=>{during=await compact()});
  assert.equal(during.status,409);
  assert.equal((await f.post('chats/wrong/compact',{})).status,400);
});

test('the menu offers skills, a skill runs from it, a plan starts and /compact answers',{timeout:60000},async t=>{
  const f=await fixture(t);
  const sent=[];
  f.localModels.streamChat=async opts=>{
    if(opts.responseSchema)return JSON.stringify({decision:'review',summary:'Done',next:''});
    sent.push(opts.messages.at(-1).content);
    const text=sent.length===2?'1. Read the notes':'Ready';
    opts.onDelta?.(text);
    return text;
  };
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:800}}), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(f.url);
  await page.locator('#prompt').fill('/trip-o');
  const item=page.locator('#command-menu [data-command="trip-outline"]');
  await item.waitFor();
  assert.match(await item.innerText(),/Outline a trip/);
  await item.click();
  await page.locator('#prompt').pressSequentially('Lisbon');
  await page.locator('#prompt').press('Enter');
  await page.locator('#messages .assistant',{hasText:'Ready'}).waitFor();
  assert.match(sent[0],/three bullets[^]*Request: Lisbon/);
  await page.locator('#prompt').fill('/plan Tidy the notes');
  await page.locator('#prompt').press('Enter');
  const start=page.locator('[data-action="start-plan"]');
  await start.waitFor();
  await start.click();
  await page.locator('.work-card').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.is-streaming'));
  assert.match(sent[2],/Tidy the notes/);
  assert.equal(await start.count(),0);
  await page.locator('#prompt').fill('/compact');
  await page.locator('#prompt').press('Enter');
  await page.locator('#toast',{hasText:'already short'}).waitFor();
  await page.locator('#prompt').fill('/nothing-here');
  await page.locator('#prompt').press('Enter');
  await page.locator('#toast',{hasText:'Unknown command'}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
});
