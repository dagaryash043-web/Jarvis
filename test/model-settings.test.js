import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ModelSettings} from '../server/model-settings.js';
import {LocalModels} from '../server/local-models.js';
import {startServer} from '../server/index.js';
import {fakeEngine} from './fake-engine.js';

const id='a'.repeat(16);
async function folder(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-model-settings-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4}));
  return dir;
}
async function engineWith(t,options) {
  const dataDir=await folder(t), file=path.join(dataDir,'Test-3B.gguf');
  await fs.writeFile(file,'GGUF and nothing else');
  const local=new LocalModels({dataDir});
  local.resolve=async()=>({id,name:'Test-3B.gguf',path:file,size:4e6});
  return {dataDir,local,engine:fakeEngine(local,options)};
}
const last=(engine,kind)=>engine.calls.findLast(([name])=>name===kind)[1];

test('settings of a model are checked, kept over a restart and removed one by one',async t=>{
  const dir=await folder(t), settings=new ModelSettings(dir);
  assert.deepEqual(await settings.get(id),{load:{},answer:{},unfinished:false});
  await settings.update(id,{load:{contextSize:32768,gpuLayers:0,mmap:false},answer:{temperature:0,topK:20,stop:['END','END']}});
  for(const patch of [{load:{contextSize:100}},{load:{contextSize:4096.5}},{load:{gpuLayers:'all'}},{load:{threads:9999}},{load:{cacheType:'q2'}},{load:{mmap:'yes'}},{load:{modelPath:'C:/x'}},
    {answer:{temperature:3}},{answer:{topP:-1}},{answer:{stop:['']}},{answer:{stop:'END'}},{answer:{constructor:1}},{other:{}},{load:[]},null,[],{load:{cacheType:'q8',flashAttention:false}}])
    await assert.rejects(settings.update(id,patch),error=>error.status===400 && error.expose===true,JSON.stringify(patch));
  const expected={load:{contextSize:32768,gpuLayers:0,mmap:false},answer:{temperature:0,topK:20,stop:['END']},unfinished:false};
  assert.deepEqual(await settings.get(id),expected,'a refused change leaves the rest alone');
  assert.deepEqual(await new ModelSettings(dir).get(id),expected);
  await settings.update(id,{load:{gpuLayers:null},answer:{temperature:null,stop:[]}});
  assert.deepEqual(await new ModelSettings(dir).get(id),{load:{contextSize:32768,mmap:false},answer:{topK:20},unfinished:false});
  await settings.update(id,{load:{contextSize:null,mmap:null},answer:{topK:null}});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'model-settings.json'),'utf8')),{models:{}});
  assert.deepEqual((await fs.readdir(dir)),['model-settings.json'],'no drafts stay behind');
  await fs.writeFile(path.join(dir,'model-settings.json'),'{"models":{"'+id+'":{"load":{"contextSize":8192,"unknown":1,"threads":99999}}}}');
  assert.deepEqual((await new ModelSettings(dir).get(id)).load,{contextSize:8192},'values of another version or PC are left out');
  await fs.writeFile(path.join(dir,'model-settings.json'),'{broken');
  assert.deepEqual((await new ModelSettings(dir).get(id)).load,{});
});

test('a load that never finished is not repeated at the next start until the owner asks for it',async t=>{
  const dir=await folder(t), settings=new ModelSettings(dir);
  await settings.update(id,{load:{contextSize:65536},answer:{topK:5}});
  await settings.guarded(id,{contextSize:65536},async()=>{
    // What the next Jarvis finds if this one ends here.
    const next=new ModelSettings(dir);
    assert.deepEqual(await next.forLoading(id),{});
    assert.deepEqual(await next.get(id),{load:{contextSize:65536},answer:{topK:5},unfinished:true});
    assert.equal((await new ModelSettings(dir).get(id)).unfinished,true,'also at the start after that');
    await next.retry(id);
    assert.deepEqual(await next.forLoading(id),{contextSize:65536});
  });
  assert.equal((await new ModelSettings(dir).get(id)).unfinished,false);
  await assert.rejects(settings.guarded(id,{contextSize:65536},async()=>{throw Error('no')}));
  assert.equal((await new ModelSettings(dir).get(id)).unfinished,false,'an ordinary error is not a crash');
});

test('an untouched model loads as before and own settings reach the engine',async t=>{
  const {local,engine,dataDir}=await engineWith(t);
  await local.preload(id);
  assert.equal(local.loadState.phase,'ready',local.loadState.error);
  const {onLoadProgress:_,modelPath:__,...plain}=last(engine,'model');
  assert.deepEqual(plain,{useDirectIo:false,gpuLayers:{fitContext:{contextSize:131072}}});
  assert.equal(last(engine,'context').contextSize,131072);
  assert.equal((await fs.readdir(dataDir)).includes('model-settings.json'),false);
  await local.unload();
  await local.settings.update(id,{load:{contextSize:16384,gpuLayers:12,batchSize:1024,threads:1,flashAttention:true,mmap:false,keepInMemory:true,cacheType:'q8'}});
  await local.preload(id);
  const {onLoadProgress:___,modelPath:____,...own}=last(engine,'model');
  assert.deepEqual(own,{useDirectIo:false,gpuLayers:12,useMmap:false,useMlock:true,defaultContextFlashAttention:true,experimentalDefaultContextKvCacheKeyType:'Q8_0',experimentalDefaultContextKvCacheValueType:'Q8_0'});
  assert.deepEqual(last(engine,'context'),{contextSize:16384,batchSize:1024,threads:1,flashAttention:true,experimentalKvCacheKeyType:'Q8_0',experimentalKvCacheValueType:'Q8_0'});
  await local.settings.update(id,{load:{contextSize:4000000}});
  await local.unload();await local.preload(id);
  assert.equal(last(engine,'context').contextSize,131072,'never more than the model was trained for');
});

test('changed settings wait for a reload, which keeps the weights when only the context changes',async t=>{
  const {local,engine}=await engineWith(t);
  const count=kind=>engine.calls.filter(([name])=>name===kind).length;
  await local.preload(id);
  await local.settings.update(id,{load:{contextSize:32768}});
  await local.preload(id);
  assert.equal((await local.modelSettings(id)).current.contextSize,131072,'choosing the model again changes nothing');
  assert.equal((await local.modelSettings(id)).current.changed,'context');
  await local.preload(id,{apply:true});
  assert.deepEqual([count('model'),count('context'),count('free')],[1,2,0]);
  assert.deepEqual((await local.modelSettings(id)).current,{contextSize:32768,gpuLayers:40,changed:null});
  await local.settings.update(id,{load:{gpuLayers:30}});
  assert.equal((await local.modelSettings(id)).current.changed,'model');
  await local.preload(id,{apply:true});
  assert.deepEqual([count('model'),count('free')],[2,1]);
  // Fewer layers than possible: with automatic layers more may fit now.
  await local.settings.update(id,{load:{gpuLayers:null,contextSize:16384}});
  assert.equal((await local.modelSettings(id)).current.changed,'model');
  await local.preload(id,{apply:true});
  // A context that does not fit beside all layers makes room by a full load.
  engine.room=13*2**30;
  await local.settings.update(id,{load:{contextSize:65536}});
  await local.preload(id,{apply:true});
  assert.equal(count('model'),4);
  assert.equal(local.loadState.phase,'error');
  assert.match(local.loadState.error,/not enough memory for a context of 65,536 tokens.*Settings › Models/);
  // With a fixed number of layers a full load would not help.
  engine.room=2**40;await local.settings.update(id,{load:{gpuLayers:40}});await local.preload(id,{apply:true});
  const before=count('model');
  engine.room=13*2**30;await local.settings.update(id,{load:{contextSize:131072}});await local.preload(id,{apply:true});
  assert.equal(count('model'),before);
  assert.equal(local.loadState.phase,'error');
  await local.settings.update(id,{load:{contextSize:8192}});await local.preload(id,{apply:true});
  assert.equal(local.loadState.phase,'ready','a shorter context works again without reading the file');
  assert.equal(count('model'),before);
});

test('the state can be read at every moment of freeing a model',async t=>{
  const {local}=await engineWith(t);
  await local.preload(id);
  const {model}=local.loaded.get(id), free=model.dispose;
  let read;
  Object.defineProperty(model,'size',{get(){throw Error('Model is disposed')}});
  model.dispose=async()=>{read=await Promise.all([local.gpuStatus(),local.modelSettings(id)]);return free()};
  await local.unload();
  assert.equal(read[0].gpuLayers,0);
  assert.equal(read[1].current,undefined);
});

test('memory estimates follow the wishes and count the loaded model as free space',async t=>{
  const {local,engine}=await engineWith(t);
  const GB=2**30, auto=await local.estimate(id,{});
  assert.deepEqual([auto.contextSize,auto.layers,auto.gpu/GB,auto.fits],[131072,40,18,true]);
  const over=await local.estimate(id,{gpuLayers:40,contextSize:131072,cacheType:'q8'});
  assert.equal(over.gpu/GB,14);
  await assert.rejects(local.estimate(id,{contextSize:1}),/between 512/);
  await local.preload(id);
  local.runtime.getVramState=async()=>({total:24*GB,used:18*GB,free:6*GB});
  assert.equal((await local.estimate(id,{})).gpuFree/GB,24);
  assert.equal(engine.calls.filter(([name])=>name==='model').length,1,'an estimate loads nothing');
  local.loadState={id,phase:'loading'};
  assert.deepEqual(await local.estimate(id,{}),{busy:true});
  delete local.inspect;
  assert.equal(await local.inspect({id}),local.loaded.get(id).model.fileInsights,'a loaded model is not read a second time');
});

test('sampling settings reach the owner’s replies and never a check or an answer in a fixed format',async t=>{
  const {LlamaChat,MuseChatWrapper}=await import('node-llama-cpp');
  const {local}=await engineWith(t);
  const model={tokenize:text=>Array.from(text,(_,i)=>i)};
  const sequence={model,tokenMeter:{usedInputTokens:0,usedOutputTokens:0},onDispose:{createListener:()=>({dispose(){}})},nextTokenIndex:0,async clearHistory(){this.nextTokenIndex=0}};
  local.loaded.set(id,{entry:{id},model,sequence,contextSize:50176,context:{contextSize:50176},chatWrapper:new MuseChatWrapper()});
  local.runtime={gpu:false,createGrammarForJsonSchema:async()=>undefined};
  const seen=[];
  t.mock.method(LlamaChat.prototype,'generateResponse',async function(history,{temperature,topK,topP,minP,seed,repeatPenalty,customStopTriggers}){
    seen.push({temperature,topK,topP,minP,seed,repeatPenalty,customStopTriggers});
    const cleanHistory=structuredClone(history);cleanHistory.at(-1).response.push('Fine');
    return {lastEvaluation:{cleanHistory,contextWindow:cleanHistory},metadata:{stopReason:'eogToken'}};
  });
  const say=extra=>local.streamChat({id,messages:[{role:'user',content:'Hi'}],temperature:0.7,...extra});
  const none={topK:undefined,topP:undefined,minP:undefined,seed:undefined,repeatPenalty:undefined,customStopTriggers:undefined};
  await say();
  assert.deepEqual(seen.at(-1),{temperature:0.7,...none},'automatic leaves everything to the engine');
  await local.settings.update(id,{answer:{topK:0,topP:0.8,minP:0.05,seed:7,repeatPenalty:1.2,presencePenalty:0.3,stop:['END']}});
  await say();
  assert.deepEqual(seen.at(-1),{temperature:0.7,topK:0,topP:0.8,minP:0.05,seed:7,repeatPenalty:{penalty:1.2,presencePenalty:0.3},customStopTriggers:['END']});
  await say({reviewing:true,temperature:0});
  assert.deepEqual(seen.at(-1),{temperature:0,...none});
  await say({responseSchema:{type:'object'},temperature:0});
  assert.deepEqual(seen.at(-1),{temperature:0,...none});
  t.mock.method(LlamaChat.prototype,'generateResponse',async()=>{throw Error('Failed to compress chat history for context shift due to a too long prompt or system message.')});
  await assert.rejects(say(),/context of 50,176 tokens is too short.*Settings › Models.*\/ask/);
});

test('a chat uses the temperature and length of its model, others keep the general ones',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-model-settings-'));
  const app=await startServer({dataDir,port:0,host:'127.0.0.1',preloadModel:false,allowRemote:false,agent:async()=>assert.fail('No cloud calls')});
  t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  const {localModels,store,url}=app, other='b'.repeat(16), seen=[];
  localModels.resolve=async id=>({id,name:id[0]+'.gguf',title:id[0],path:'x',size:1});
  localModels.inspect=async()=>({trainContextSize:8192,totalLayers:10,flashAttentionSupported:true});
  localModels.preload=async()=>{};
  localModels.streamChat=async options=>{seen.push([options.id[0],options.temperature,options.maxTokens]);options.onDelta?.('Reply')};
  const call=(route,method='GET',body)=>fetch(url+route,{method,headers:{'Content-Type':'application/json'},body:body && JSON.stringify(body)});
  await store.updateSettings({temperature:0.9,maxTokens:700});
  const saved=await (await call('/api/local-models/'+id+'/settings','PUT',{answer:{temperature:0.2,maxTokens:300}})).json();
  assert.deepEqual([saved.answer,saved.limits.contextSize,saved.limits.gpuLayers],[{temperature:0.2,maxTokens:300},8192,10]);
  const {id:chat}=await (await call('/api/chats','POST',{})).json();
  for(const model of [id,other]){
    await store.updateSettings({activeModel:{type:'gguf',id:model}});
    await (await call('/api/chat/'+chat+'/stream','POST',{message:'Tell me about tea.',expectedModel:{type:'gguf',id:model}})).text();
  }
  assert.deepEqual(seen,[['a',0.2,300],['b',0.9,700]]);
  const general=await store.getRawSettings();
  assert.deepEqual([general.temperature,general.maxTokens],[0.9,700]);
  const refused=await call('/api/local-models/'+id+'/settings','PUT',{answer:{temperature:9}});
  assert.equal(refused.status,400);
  assert.match((await refused.json()).error,/Temperature must be between 0 and 2/);
  localModels.waiting=1;
  assert.equal((await call('/api/local-models/'+id+'/unload','POST')).status,409);
  localModels.waiting=0;
  assert.equal((await call('/api/local-models/'+id+'/unload','POST')).status,200);
});
