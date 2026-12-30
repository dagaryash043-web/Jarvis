import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {holdReason} from '../public/queue.js';

const activeModel={type:'gguf',id:'c'.repeat(16)};
async function until(check,what='condition'){
  for(const end=Date.now()+15000;Date.now()<end;await new Promise(r=>setTimeout(r,25)))if(await check())return;
  assert.fail('Timed out waiting for '+what);
}

// Every model call waits until the test ends it.
async function fixture(t,viewport={width:1200,height:800}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-queue-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,agent:async()=>assert.fail('No cloud calls')});
  const browser=await launchBrowser();
  t.after(async()=>{await browser.close();await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  const {store,localModels,url}=server,calls=[];
  await store.updateSettings({activeModel,toolPolicy:'ask'});
  localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  localModels.streamChat=opts=>new Promise((resolve,reject)=>{
    const {content}=opts.messages.at(-1);
    calls.push({text:content,opts,done(text='Answer '+calls.length){opts.onDelta(text);resolve(text)},fail:()=>reject(new Error('Out of memory'))});
    opts.signal?.addEventListener('abort',()=>reject(opts.signal.reason),{once:true});
  });
  const page=await browser.newPage({viewport}),errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.goto(url);
  await page.locator('#prompt').waitFor();
  await page.waitForFunction(()=>document.querySelector('.choice-model .choice-label')?.textContent!=='Model');
  const type=async(text,box='#prompt')=>{await page.fill(box,text);await page.press(box,'Enter')};
  const chips=()=>page.locator('.queue-bar:visible .queue-text').allInnerTexts();
  const note=()=>page.locator('.queue-foot:visible [role="status"]').innerText();
  const call=async n=>{await until(()=>calls.length>=n,'model call '+n);return calls[n-1]};
  const users=async(id,assistant)=>(await (assistant?store.getAssistantChat(id):store.getChat(id))).messages.filter(m=>m.role==='user').map(m=>m.content);
  return {...server,page,calls,type,chips,note,call,users};
}
const topics=['Orchids need which soil','Ferns need which soil','Mosses need which soil','Cacti need which soil'];

test('queue: a reply that did not end normally names its reason',()=>{
  const reply={steps:[]};
  assert.equal(holdReason({reply,accepted:true}),'');
  assert.equal(holdReason({stopped:true,accepted:true}),'stopped');
  assert.equal(holdReason({accepted:true}),'failed');
  assert.equal(holdReason({accepted:false}),'unsent');
  assert.equal(holdReason({reply:{work:{state:'input'}}}),'work');
  assert.equal(holdReason({reply:{work:{state:'review'}}}),'');
  assert.equal(holdReason({reply:{steps:[{status:'skipped',summary:'Step denied'}]}}),'denied');
  assert.equal(holdReason({reply:{steps:[{status:'skipped',summary:'Skipped after task update'}]}}),'');
  assert.equal(holdReason({reply:{localUsage:{canContinue:true}}}),'cut');
});

test('queue: messages follow in order, can be edited or removed and never reach another chat',{timeout:90000},async t=>{
  const {page,store,type,chips,note,call,calls,users}=await fixture(t);
  await type(topics[0]);
  const first=await call(1);
  const home=(await store.listChats())[0].id;
  await page.locator('#file-input').setInputFiles({name:'soil.txt',mimeType:'text/plain',buffer:Buffer.from('Loam report 17')});
  await type(topics[1]);
  await type(topics[2]);
  await page.fill('#prompt',topics[3]);
  await page.locator('#composer .queue-add').click();
  assert.deepEqual(await chips(),topics.slice(1));
  assert.equal(await page.inputValue('#prompt'),'');
  assert.equal(await page.locator('#attachment-list .attachment-chip').count(),0);
  assert.equal(await page.locator('.queue-item').first().locator('.queue-files').innerText(),'1 file');
  assert.match(await note(),/this reply is finished/);
  // Edit the second one, then remove the third.
  await page.locator('.queue-text').nth(1).click();
  await page.locator('.queue-item textarea').fill('Lichens need which soil');
  await page.press('.queue-item textarea','Enter');
  await page.locator('.queue-text').nth(1).click();
  await page.locator('.queue-item textarea').fill('Never');
  await page.press('.queue-item textarea','Escape');
  await page.locator('[data-action="queue-remove"]').nth(2).click();
  assert.deepEqual(await chips(),[topics[1],'Lichens need which soil']);
  assert.equal(await page.evaluate(()=>document.activeElement.className),'queue-text');
  // Another chat with its own draft is open when the reply ends.
  await page.locator('.sidebar-nav [data-action="new-chat"]').click();
  await page.waitForFunction(()=>document.querySelector('.queue-bar').hidden);
  await page.fill('#prompt','My other draft');
  first.done();
  const second=await call(2);
  assert.match(second.text,/Ferns need which soil/);
  assert.match(second.text,/Loam report 17/);
  assert.equal(await page.inputValue('#prompt'),'My other draft');
  assert.equal(await page.locator('#messages .message').count(),0);
  // Opening the chat shows the running reply and what still waits.
  await page.locator('[data-action="open-chat"][data-id="'+home+'"]').click();
  await page.locator('.user-bubble',{hasText:'Ferns'}).waitFor();
  assert.deepEqual(await chips(),['Lichens need which soil']);
  second.done();
  (await call(3)).done();
  await page.waitForFunction(()=>document.querySelectorAll('#messages .is-done').length===3);
  assert.equal(await page.locator('.queue-bar:visible').count(),0);
  assert.equal(calls.length,3);
  assert.deepEqual((await users(home)).map(text=>text.split('\n')[0]),[topics[0],topics[1],'Lichens need which soil']);
  const others=(await store.listChats()).filter(chat=>chat.id!==home);
  assert.deepEqual(others.map(chat=>chat.messages.length),[0]);
});

test('queue: Stop, an error, a new model and a denied step keep the messages until the owner decides',{timeout:120000},async t=>{
  const {page,store,type,chips,note,call,calls,users}=await fixture(t);
  const idle=()=>page.waitForFunction(()=>document.querySelector('#send-button').dataset.action==='send-message');
  await type(topics[0]);
  await call(1);
  const home=(await store.listChats())[0].id;
  await type(topics[1]);
  await page.click('#send-button');
  await idle();
  assert.match(await note(),/stopped/);
  assert.deepEqual(await chips(),[topics[1]]);
  assert.equal(calls.length,1);
  await page.click('[data-action="queue-send"]:visible');
  const second=await call(2);
  await type(topics[2]);
  second.fail();
  await idle();
  assert.match(await note(),/failed/);
  assert.equal(calls.length,2);
  await page.click('[data-action="queue-send"]:visible');
  // A message for one permission or model is not sent with another.
  const third=await call(3);
  await type(topics[3]);
  await page.locator('#composer .choice-permissions').click();
  await page.locator('[data-action="select-tool-policy"][data-policy="off"]').click();
  await page.waitForFunction(()=>document.querySelector('#composer .choice-permissions').title.includes('Chat only'));
  third.done();
  await idle();
  assert.match(await note(),/changed/);
  assert.equal(calls.length,3);
  await page.locator('#composer .choice-permissions').click();
  await page.locator('[data-action="select-tool-policy"][data-policy="ask"]').click();
  await page.waitForFunction(()=>document.querySelector('#composer .choice-permissions').title.includes('Ask each step'));
  await page.click('[data-action="queue-send"]:visible');
  // A denied step holds the next message back as well.
  const fourth=await call(4);
  await type('Palms need which soil');
  const asked=fourth.opts.executeTool('calculate',{expression:'6*7'},'sum');
  await page.locator('#approval-dialog[open]').waitFor();
  await page.click('[data-action="deny-step"]');
  assert.equal((await asked).skipped,true);
  fourth.done();
  await idle();
  assert.match(await note(),/not allowed/);
  assert.equal(calls.length,4);
  assert.deepEqual(await users(home),topics);
  await page.click('[data-action="queue-remove"]:visible');
  assert.equal(await page.locator('.queue-bar:visible').count(),0);
});

test('queue: assistant chats queue on their own and a held chat is marked in the list',{timeout:90000},async t=>{
  const {page,store,type,chips,call,calls,users}=await fixture(t,{width:380,height:760});
  await page.locator('#assistants-nav').click();
  await type(topics[0],'#assistant-prompt');
  const first=await call(1);
  const home=(await store.listAssistantChats())[0].id;
  await type(topics[1],'#assistant-prompt');
  assert.deepEqual(await chips(),[topics[1]]);
  // The row fits a phone.
  assert.ok(await page.evaluate(()=>{const box=document.querySelector('.wa-composer-area .queue-bar').getBoundingClientRect();return box.left>=0&&box.right<=innerWidth}));
  // The standard chat runs beside it and keeps its own message.
  await page.locator('.sidebar-nav [data-action="new-chat"]').click();
  await type(topics[2]);
  const other=await call(2);
  await page.waitForFunction(()=>document.querySelector('.queue-bar').hidden);
  first.fail();
  await until(()=>page.locator('#toast',{hasText:'Queued'}).isVisible(),'the notice');
  other.done();
  await page.waitForFunction(()=>document.querySelectorAll('#messages .is-done').length===1);
  assert.equal(calls.length,2);
  await page.locator('#assistants-nav').click();
  await page.locator('#assistant-chats-list',{hasText:'Queued · '}).waitFor();
  assert.deepEqual(await chips(),[topics[1]]);
  await page.click('[data-action="queue-send"]:visible');
  (await call(3)).done();
  await until(async()=>(await users(home,true)).length===2,'the assistant message');
  assert.deepEqual(await users(home,true),topics.slice(0,2));
});

test('queue: a waiting message can go to the running task as an update',{timeout:60000},async t=>{
  const {page,store,type,chips,call,localModels,users}=await fixture(t);
  const stream=localModels.streamChat,review=JSON.stringify({decision:'review',summary:'Checked.',next:''});
  localModels.streamChat=async opts=>opts.responseSchema?review:stream(opts);
  await type('/work Explain which soil orchids need');
  const first=await call(1);
  const home=(await store.listChats())[0].id;
  await type('Only cover indoor plants');
  await type('/calc 6*7');
  assert.deepEqual(await chips(),['Only cover indoor plants','/calc 6*7']);
  assert.equal(await page.locator('[data-action="queue-update"]:visible').count(),1);
  await page.click('[data-action="queue-update"]:visible');
  await until(async()=>(await chips()).length===1,'the update to leave the queue');
  void first;
  const again=await call(2);
  assert.match(again.opts.messages.at(-1).content,/Only cover indoor plants/);
  again.done('Orchids like bark.');
  await until(async()=>(await users(home)).length===2,'the queued command');
  assert.equal((await users(home))[1],'/calc 6*7');
  const saved=await store.getChat(home);
  assert.deepEqual(saved.messages[1].work.guidance,['Only cover indoor plants']);
});
