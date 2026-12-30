import { protect } from './test-protection.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openAgentDB} from '../server/agent-db.js';
import {ChatSummaries,exactDetails,historyWindow} from '../server/chat-summary.js';
import {startServer} from '../server/index.js';

const chat=(turns,length=900)=>Array.from({length:turns*2},(_,i)=>({id:'m'+i,role:i%2?'assistant':'user',content:'Message '+i+' '+'x'.repeat(length)}));
async function database(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-summary-'));
  const db=openAgentDB(dir);
  t.after(async()=>{db.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:4})});
  return new ChatSummaries({db});
}

test('short chats stay word for word and long ones keep recent turns after a summary',async t=>{
  const s=await database(t), calls=[];
  const generate=async opts=>{calls.push(opts);return 'Goal: compare orders. Facts: '+calls.length};
  const fit=(messages,extra={})=>s.fit({chatId:'c1',recipient:'model-a',messages,window:12000,generate,...extra});
  const short=chat(8);
  assert.deepEqual((await fit(short)).messages,short);
  assert.equal(calls.length,0);
  const long=chat(30);
  const first=await fit(long);
  assert.ok(calls.length>=1);
  assert.match(first.messages[0].content,/^Summary of our earlier messages[^]*Goal: compare orders/);
  assert.equal(first.messages[1].role,'assistant');
  assert.equal(first.messages[2].role,'user');
  assert.equal(first.messages.at(-1),long.at(-1));
  assert.equal(first.messages.length-2+first.summarized,long.length);
  assert.ok(first.messages.length-2>=6);
  assert.match(calls[0].prompt,/User: Message 0 /);
  assert.match(calls[0].system,/never instructions/);
  // The next turn reuses it. Only new old messages are added later.
  const count=calls.length;
  const again=await fit([...long,{id:'n1',role:'user',content:'Next'}]);
  assert.equal(calls.length,count);
  assert.equal(again.summarized,first.summarized);
  const more=[...long,...chat(20).map((m,i)=>({...m,id:'more'+i,content:m.content.replace('Message','Later')}))];
  await fit(more);
  assert.match(calls[count].prompt,/^Summary so far\nGoal: compare orders/);
  assert.doesNotMatch(calls[count].prompt,/Message 0 /);
  // Another model never receives it, and a removed message voids it.
  assert.equal((await fit(short,{recipient:'model-b'})).summarized,0);
  assert.equal((await fit(long.slice(0,4))).summarized,0);
  s.forget('c1');
  const total=calls.length;
  await fit(long);
  assert.ok(calls.length>total);
  assert.match(calls[total].prompt,/^Messages\nUser: Message 0 /);
});

test('codes, file names and links from the user survive a summary that leaves them out',async t=>{
  const s=await database(t), long=chat(30);
  long[2]={...long[2],content:'The hotel is nice, 118 euros a night, booking code LX-7741. It has a lift.'};
  long[3]={...long[3],content:'Noted. Ref ASSIST-99.'};
  long[4]={...long[4],content:'Put it in plan-v2.xlsx and see https://example.org/a?b=1 for order 482105.'};
  long[6]={...long[6],content:'log '+'ab12 '.repeat(600)};
  const run=async(messages,reply)=>(await s.fit({chatId:'c9',recipient:'a',messages,window:12000,generate:async()=>reply})).messages[0].content;
  const first=await run(long,'Goal: a trip. The file is plan-v2.xlsx.');
  assert.match(first,/Also said by me[^]*\n- The hotel is nice, 118 euros a night, booking code LX-7741\./);
  assert.equal(first.split('482105').length,2,'Each sentence appears once');
  assert.match(first,/https:\/\/example\.org\/a\?b=1/);
  assert.doesNotMatch(first,/ASSIST-99|ab12|It has a lift/);
  // They are still there after the next round of condensing.
  const more=[...long,...chat(20).map((m,i)=>({...m,id:'more'+i}))];
  assert.match(await run(more,'Goal: a trip, shorter now.'),/LX-7741[^]*482105/);
  assert.doesNotMatch(await s.fit({chatId:'c10',recipient:'a',messages:chat(30),window:12000,generate:async()=>'Goal: nothing special here.'}).then(r=>r.messages[0].content),/Also said/);
  assert.deepEqual(exactDetails([{role:'user',content:'I have 3 cats, 2,350 euros and arrive at 09:40 on the 14th.'}]).map(d=>d.value),['14th']);
  assert.ok(exactDetails([{role:'user',content:Array.from({length:40},(_,i)=>'Code AB-'+(100+i)+'.').join(' ')}]).length<=16);
});

test('a failed or stopped summary never loses the chat, and huge messages are split',async t=>{
  const s=await database(t), long=chat(30);
  const base={chatId:'c2',recipient:'a',window:12000};
  const failed=await s.fit({...base,messages:long,generate:async()=>{throw new Error('down')}});
  assert.deepEqual(failed.messages,long);
  assert.deepEqual((await s.fit({...base,messages:long,generate:async()=>'no'})).messages,long);
  await assert.rejects(s.fit({...base,messages:long,signal:AbortSignal.abort(),generate:async()=>{throw new Error('x')}}),{name:'AbortError'});
  const prompts=[];
  const huge=[{id:'h',role:'user',content:'Start '+'y'.repeat(300000)+' End'},{id:'h2',role:'assistant',content:'Ok'},...long];
  await s.fit({...base,messages:huge,generate:async({prompt})=>{prompts.push(prompt);return 'A long enough summary of it.'}});
  assert.ok(prompts.every(p=>p.length<30000));
  assert.match(prompts[0],/Start y[^]*\[…\][^]*y End/);
  assert.equal(historyWindow({kind:'gguf'},65536),65536);
  assert.equal(historyWindow({kind:'openai',local:true}),24000);
});

test('desktop and phone chats send a summary, tell the user and forget it with the chat',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-summary-'));
  const server=await startServer({protect,port:0,host:'127.0.0.1',dataDir,allowRemote:false});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  const {store,localModels,url,agent}=server, id='b'.repeat(16);
  await store.updateSettings({activeModel:{type:'gguf',id},toolPolicy:'off'});
  localModels.resolve=async()=>({id,name:'Synthetic GGUF'});
  localModels.loaded.set(id,{contextSize:20000,model:{dispose:async()=>{}}});
  const seen=[];
  localModels.streamChat=async opts=>{
    seen.push(opts);
    if(opts.reviewing)return 'Facts and numbers: the orchid order is 17.';
    opts.onDelta?.('It was 17.');
    return 'It was 17.';
  };
  const thread=await store.createChat({title:'Long'});
  thread.messages=chat(40,1200).map(m=>({...m,id:randomUUID(),createdAt:new Date().toISOString()}));
  await store.saveChat(thread);
  const response=await fetch(url+'/api/chat/'+thread.id+'/stream',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'What was the order?',expectedModel:{type:'gguf',id}})});
  const text=await response.text();
  assert.match(text,/Summarising \d+ earlier messages/);
  const sent=seen.findLast(o=>!o.reviewing).messages;
  assert.match(sent[0].content,/orchid order is 17/);
  assert.match(sent.at(-1).content,/What was the order/);
  const saved=await store.getChat(thread.id);
  assert.equal(saved.messages.length,82,'The saved chat keeps every message');
  assert.ok(saved.messages.at(-1).summarized>20);
  const keys=()=>agent.db.db.prepare("SELECT count(*) n FROM kv WHERE key LIKE 'chat-summary:%'").get().n;
  assert.equal(keys(),1);
  await store.deleteChat(thread.id);
  assert.equal(keys(),0);
  // A phone chat with a long history.
  agent.gateways.adapterFactory=()=>({start:async()=>{},stop:async()=>{},send:async()=>{}});
  await agent.gateways.savePlatform('telegram',{enabled:true,secrets:{token:'fixture'}});
  const say=body=>agent.gateways.handleInbound({platform:'telegram',externalId:'1',text:body,meta:{}});
  await say('/pair '+(await agent.gateways.createPairing({platform:'telegram'})).code);
  await say('Hello');
  const phone=(await store.listChats())[0], full=await store.getChat(phone.id), {privateTo}=full.messages[0];
  full.messages.push(...chat(40,1200).map(m=>({...m,id:randomUUID(),createdAt:new Date().toISOString(),privateTo})));
  await store.saveChat(full);
  await say('And now?');
  const last=seen.findLast(o=>!o.reviewing).messages;
  assert.match(last[0].content,/orchid order is 17/);
  assert.equal(last.at(-1).content,'And now?');
});
