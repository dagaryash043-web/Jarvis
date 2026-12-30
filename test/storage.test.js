import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { startServer } from '../server/index.js';
import { createDrafts } from '../public/drafts.js';

test('late acknowledgements clear only the outgoing draft and the files actually sent',()=>{
  const prompt=Object.assign(new EventTarget(),{value:''});
  const drafts=createDrafts(prompt,()=>{});
  const type=value=>{prompt.value=value;prompt.dispatchEvent(new Event('input'))};
  const one={name:'one'},two={name:'two'};
  type('same words');
  drafts.files().push(one,two);
  const first=drafts.capture();
  drafts.select('a','',true);
  assert.ok(first.current());
  drafts.select('b');
  assert.equal(prompt.value,'');
  assert.deepEqual(drafts.files(),[]);
  type('same words');
  drafts.files().push(one);
  first.accepted([one],true);
  assert.equal(prompt.value,'same words');
  assert.deepEqual(drafts.files(),[one]);
  drafts.select('a');
  assert.equal(prompt.value,'');
  assert.deepEqual(drafts.files(),[two]);
  type('try again');
  const second=drafts.capture();
  type('');
  type('try again');
  second.accepted([two],true);
  assert.equal(prompt.value,'try again');
  assert.deepEqual(drafts.files(),[]);
  drafts.select('b');
  drafts.prune(new Set(['b']));
  assert.equal(drafts.has('a'),false);
});

test('unsaved drafts follow their owner until the first conversation is created',()=>{
  const prompt=Object.assign(new EventTarget(),{value:''});
  const drafts=createDrafts(prompt,()=>{});
  drafts.select(null,'one');
  prompt.value='not for two';
  drafts.select(null,'two');
  assert.equal(prompt.value,'');
  drafts.select('existing','one');
  assert.equal(prompt.value,'');
  drafts.select('created','one',true);
  assert.equal(prompt.value,'not for two');
  drafts.select(null,'one');
  assert.equal(prompt.value,'');
  drafts.select('created','one');
  assert.equal(prompt.value,'not for two');
  drafts.select(null,'two');
  drafts.prune(new Set(),new Set(['two']));
  assert.equal(drafts.has('created'),false);
});

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-storage-'));
  const server = await startServer({ port: 0, dataDir });
  t.after(async () => {
    await server.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return server;
}

test('branches preserve transcript privacy and ownership without replaying tasks or editing the source',async t=>{
  const {url,store}=await fixture(t);
  const project=await store.createProject('Branch test');
  for (const assistant of [false,true]) {
    const source=assistant?await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id}):
      await store.createChat({title:'Original',projectId:project.id});
    const endpoint=url+'/api/'+(assistant?'assistant-chats':'chats');
    const load=async id=>(await fetch(endpoint+'/'+id)).json();
    const branch=messageId=>fetch(endpoint+'/'+source.id+'/branch',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({messageId})});
    source.messages=[
      {role:'user',content:'first',privateTo:'local',recipient:'local',documents:[{text:'a'}]},
      {role:'assistant',content:'answer',privateTo:'local',work:{id:crypto.randomUUID(),objective:'do it',rounds:[]},
        artifacts:[{browser:{id:'active'}},{name:'report.txt'}]},
      {role:'user',content:'edit me'},{role:'assistant',content:'wrong answer'}
    ].map(m=>({...m,id:crypto.randomUUID(),createdAt:source.createdAt}));
    if (assistant) await store.saveAssistantChat(source);
    else await store.saveChat(source);
    const before=await load(source.id);
    assert.equal((await branch('invalid')).status,400);
    assert.equal((await branch(crypto.randomUUID())).status,409);
    for(const index of [0,1,2,3]){
      const response=await branch(source.messages[index].id);
      assert.equal(response.status,201);
      const copy=await load((await response.json()).id);
      assert.notEqual(copy.id,source.id);
      assert.equal(copy.projectId,source.projectId);
      assert.equal(copy.assistantId,source.assistantId);
      assert.deepEqual(copy.messages.map(m=>m.content),['first','answer','edit me','wrong answer'].slice(0,[0,2,2,4][index]));
      if(index){
        assert.notEqual(copy.messages[0].id,source.messages[0].id);
        assert.equal(copy.messages[0].recipient,'local');
        assert.equal(copy.messages[0].documents[0].text,'a');
        assert.equal(copy.messages[1].privateTo,'local');
        assert.equal(copy.messages[1].work,undefined);
        assert.deepEqual(copy.messages[1].artifacts,[{name:'report.txt'}]);
      }
      await fetch(endpoint+'/'+copy.id,{method:'DELETE'});
      assert.deepEqual(await load(source.id),before);
    }
  }
});

test('chat excerpts include plain text across chats and recheck protected exchanges, projects and deletions',async t=>{
  const {url,store}=await fixture(t);
  const project=await store.createProject('Project');
  const chat=await store.createChat({title:'Specs',projectId:project.id});
  const other=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  const msg=(role,content,extra={})=>({role,content,id:crypto.randomUUID(),createdAt:new Date().toISOString(),...extra});
  chat.messages=[
    msg('user','Plain request'),msg('assistant','Plain reply'),
    msg('user','Hidden prompt',{privateTo:'local-command'}),msg('assistant','Hidden output'),
    msg('user','Hidden file',{documents:[{text:'Hidden bytes'}],recipient:'local-command'}),msg('assistant','Hidden summary'),
    msg('user','Hidden tools'),msg('assistant','Hidden tool reply',{steps:[{name:'computer_windows'}]}),
    msg('user','Hidden query'),msg('assistant','Hidden reply',{privateTo:'model-key'}),
    msg('user','Hidden stopped'),msg('assistant','Hidden partial',{stopped:true}),
    msg('user','Hidden while awaiting a reply')
  ];
  other.messages=[msg('user','Plain question'),msg('assistant','Plain second reply')];
  await store.saveChat(chat);
  await store.saveAssistantChat(other);
  const post=body=>fetch(url+'/api/history/excerpts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const all=await (await post({query:'Plain'})).json();
  assert.equal(all.total,4);
  assert.equal((await (await post({query:'Hidden'})).json()).total,0);
  const scoped=await (await post({projectId:project.id})).json();
  assert.deepEqual(scoped.rows.map(row=>row.content),['Plain reply','Plain request']);
  const selection=all.rows.filter(r=>r.role==='assistant').map(({id,chat,assistant})=>({id,chat,assistant}));
  assert.equal((await post({selection})).status,200);
  assert.equal((await post({selection,projectId:project.id})).status,409);
  assert.equal((await post({selection:[{chat:chat.id,id:chat.messages[3].id,assistant:false}]})).status,409);
  assert.equal((await post({selection:[...selection,...selection]})).status,409);
  chat.messages[0].privateTo='local-command';
  await store.saveChat(chat);
  assert.equal((await post({selection})).status,409);
  await store.deleteChat(chat.id);
  assert.equal((await post({selection})).status,404);
  other.messages=Array.from({length:22},(_,n)=>msg(n%2?'assistant':'user','Line '+n));
  await store.saveAssistantChat(other);
  const page=await (await post({offset:20})).json();
  assert.equal(page.total,22);
  assert.deepEqual(page.rows.map(m=>m.content),['Line 1','Line 0']);
});

test('history search finds literal visible messages and respects project scope', async t => {
  const {url,store}=await fixture(t);
  const project=await store.createProject('Workshop');
  const chat=await store.createChat({title:'Notes',projectId:project.id});
  chat.messages=[
    {role:'user',content:'Pump [x]+',documents:[{text:'private-attachment'}]},
    {role:'assistant',content:'a'.repeat(140)+'pump [X]+ latest'+'b'.repeat(200),steps:[{input:'private-tool'}]}
  ];
  await store.saveChat(chat);
  const other=await store.createChat({title:'Pump [x]+'});
  const helper=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  helper.messages=[{role:'assistant',content:'pump [x]+'}];
  await store.saveAssistantChat(helper);
  const search=(query,projectId)=>fetch(url+'/api/history/search',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({query,projectId})});
  const needle='pump [x]+';
  const {chats}=await (await search(needle)).json();
  assert.equal(chats.length,3);
  assert.equal(chats.find(hit=>hit.id===other.id).count,0);
  assert.equal(chats.find(hit=>hit.id===helper.id).assistant,true);
  const hit=chats.find(entry=>entry.id===chat.id);
  assert.equal(hit.count,2);
  assert.equal(hit.role,'assistant');
  assert.ok(hit.excerpt.includes('latest') && hit.excerpt.length<140);
  assert.deepEqual((await (await search(needle,project.id)).json()).chats,[hit]);
  assert.deepEqual((await (await search('private-')).json()).chats,[]);
  for(const query of [' ','x'.repeat(161)]) assert.equal((await search(query)).status,400);
  assert.equal((await search(needle,'invalid')).status,400);
  await store.deleteChat(chat.id);
  assert.deepEqual((await (await search(needle,project.id)).json()).chats,[]);
});

for (const assistant of [false, true]) {
  test('storage: edits made during a ' + (assistant ? 'custom assistant' : 'standard') + ' reply survive', async t => {
    const { url, store, localModels } = await fixture(t);
    const id = 'a'.repeat(16);
    await store.updateSettings({ activeModel: { type: 'gguf', id } });
    localModels.resolve = async () => ({ id, name: 'fixture' });
    const people = await store.listAssistants();
    for (const change of ['rename', 'delete', ...(assistant ? [] : ['delete-all'])]) {
      const chat = assistant ? await store.createAssistantChat({ assistantId: people[0].id }) : await store.createChat();
      const base = url + (assistant ? '/api/assistant-chats' : '/api/chats');
      const item = base + '/' + chat.id;
      const stream = (assistant ? item : url + '/api/chat/' + chat.id) + '/stream';
      const pause = Promise.withResolvers();
      const started = Promise.withResolvers();
      localModels.streamChat = async ({ onDelta }) => {
        onDelta('First');
        started.resolve();
        await pause.promise;
        onDelta(' second');
      };
      const response = await fetch(stream, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Hello' })
      });
      try {
        assert.equal(response.status, 200);
        await started.promise;
        const edit = change === 'rename'
          ? await fetch(item, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"title":"New title"}' })
          : await fetch(change === 'delete-all' ? base : item, { method: 'DELETE' });
        assert.equal(edit.status, 200);
      } finally {
        pause.resolve();
      }
      const events = await response.text();
      const saved = await fetch(item);
      if (change === 'rename') {
        assert.match(events, /"type":"done"/);
        const data = await saved.json();
        assert.equal(data.title, 'New title');
        assert.deepEqual(data.messages.map(m => m.content), ['Hello', 'First second']);
      } else {
        assert.equal(saved.status, 404, 'a late response must never recreate a deleted chat');
      }
    }
  });
}

test('storage: a locked file is counted as failed, other chats are still deleted', async t => {
  const { store } = await fixture(t);
  const locked = await store.createChat();
  const other = await store.createChat();
  const unlink = fs.unlink;
  const mock = t.mock.method(fs, 'unlink', async file => {
    if (file === path.join(store.chatDir, locked.id + '.json')) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return unlink(file);
  });
  const result = await store.deleteAllChats();
  mock.mock.restore();
  assert.deepEqual(result, { ok: false, deleted: 1, failed: 1 });
  assert.equal((await store.getChat(locked.id)).id, locked.id);
  await assert.rejects(store.getChat(other.id), { status: 404 });
});

test('GGUF identity follows the selected file in both chat modes, even after a wrong self-description', async t => {
  const { url, store, localModels } = await fixture(t);
  const first = { id: 'a'.repeat(16), name: 'Muse-Glimmer-1.5.gguf', title: 'Muse Glimmer 1.5' };
  const second = { id: 'b'.repeat(16), name: 'Other-Model.gguf', title: 'Other Model' };
  localModels.resolve = async id => id === first.id ? first : second;
  const turns = [];
  localModels.streamChat = async turn => {
    turns.push(turn);
    turn.onDelta('I am GPT-5.1');
  };
  const profile = (await store.listAssistants())[1];
  for (const assistant of [false, true]) {
    const chat = assistant ? await store.createAssistantChat({ assistantId: profile.id }) : await store.createChat();
    const route = (assistant ? '/api/assistant-chats/' : '/api/chat/') + chat.id + '/stream';
    for (const model of [first, second]) {
      await store.updateSettings({ systemPrompt: 'Keep it short.', activeModel: { type: 'gguf', id: model.id } });
      const response = await fetch(url + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"message":"Describe your runtime and its limitations."}'
      });
      const events = (await response.text()).trim().split('\n\n').map(line => JSON.parse(line.slice(6)));
      assert.equal(events.find(e => e.type === 'model').model, model.name);
      assert.equal(events.at(-1).message.model, model.name);
      const turn = turns.at(-1);
      assert.equal(turn.id, model.id);
      assert.ok(turn.systemPrompt.includes('Keep it short.'));
      if (assistant) assert.ok(turn.systemPrompt.includes(profile.instructions));
      assert.ok(turn.systemPrompt.includes(model.name));
      assert.ok(turn.systemPrompt.includes(model.title));
      assert.doesNotMatch(turn.systemPrompt, /GPT-5\.1/);
      if (model === second) {
        assert.equal(turn.messages.at(-2).content, 'I am GPT-5.1');
        assert.ok(!turn.systemPrompt.includes(first.name));
      }
    }
    const saved = await (assistant ? store.getAssistantChat(chat.id) : store.getChat(chat.id));
    assert.deepEqual(saved.messages.filter(m => m.role === 'assistant').map(m => m.model), [first.name, second.name]);
  }
});

test('large Vulkan models request direct I/O only with sufficient free VRAM on Windows',async t=>{
  const {store,localModels}=await fixture(t);
  const file=path.join(store.dataDir,'large.gguf');
  await fs.writeFile(file,'GGUF');
  const entry=await localModels.describe(file,store.dataDir);
  entry.size=os.totalmem()+1;
  const requests=[];
  for(const free of [entry.size*2,entry.size-1,null]){
    localModels.getLlama=async()=>({
      gpu:'vulkan',
      getVramState:async()=>{if(free===null)throw Error('No reading');return {free}},
      loadModel:async options=>{
        requests.push(options.useDirectIo);
        return {gpuLayers:53,dispose:async()=>{}};
      }
    });
    await localModels.loadModel({...entry,id:String(requests.length)});
  }
  assert.deepEqual(requests,[process.platform==='win32',false,false]);
});

test('selecting a GGUF preloads it once and exposes runtime offload and utilization', async t => {
  const { url, store, localModels } = await fixture(t);
  const file = path.join(store.dataDir, 'test.gguf');
  await fs.writeFile(file, 'GGUF');
  const entry = await localModels.describe(file, store.dataDir);
  localModels.resolve = async () => entry;
  const loads = [];
  localModels.getLlama = async () => localModels.runtime = {
    gpu: 'vulkan',
    getGpuDeviceNames: async () => ['Fixture GPU'],
    getVramState: async () => ({ used: 50, total: 100 }),
    loadModel: async options => {
      loads.push(options);
      options.onLoadProgress(0.5);
      return { gpuLayers: 53, size: 40, dispose: async () => {} };
    }
  };
  localModels.monitor.sample = () => 27;
  const gpu = async () => (await fetch(url + '/api/gpu')).json();
  assert.equal((await gpu()).phase, 'idle');
  assert.equal(loads.length, 0);
  const response = await fetch(url + '/api/local-models/' + entry.id + '/use', { method: 'POST' });
  assert.equal(response.status, 200);
  await localModels.busy;
  const status = await gpu();
  assert.equal(status.phase, 'ready');
  assert.equal(status.id, entry.id);
  assert.equal(status.gpuLayers, 53);
  assert.equal(status.utilization, 27);
  assert.equal(status.backend, 'vulkan');
  assert.equal(status.vram.used, 50);
  await localModels.preload(entry.id);
  assert.equal(loads.length, 1);
  assert.equal(loads[0].gpuLayers.fitContext.contextSize, 262_144);
  assert.equal(loads[0].useDirectIo,false);
  assert.equal(status.contextSize, 262_144);
  const record = localModels.loaded.get(entry.id);
  record.model.createContext = async options => {
    assert.equal(options.contextSize, 262_144);
    return { contextSize: 262_144 };
  };
  await localModels.createChatContext(record);
  assert.equal((await gpu()).contextSize, 262_144);
  record.sequence={nextTokenIndex:1433};
  record.generation={running:true,outputTokens:10};
  assert.equal((await gpu()).generation.contextUsed,1433);
  record.generation={running:false,outputTokens:20,contextUsed:1443};
  record.sequence.nextTokenIndex=0;
  assert.equal((await gpu()).generation.contextUsed,1443);
  const content = 'x'.repeat(30_000) + ' keep this ending';
  assert.equal(localModels.buildHistory([{ role: 'user', content }]).prompt, content);
});
