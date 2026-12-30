import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {protectedAuth,WhatsApp} from '../server/whatsapp.js';
import {LocalModels} from '../server/local-models.js';
import {catalog,recommend,optimize,ModelSetup,MUSE} from '../server/setup.js';
import {importer,hermesItems} from '../server/import-hermes.js';
import {SkillStore} from '../server/skills.js';

async function temp(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-setup-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4}));
  return dir;
}
const G=2**30;
test('catalog pins weights to a revision and accounts for memory and disk',()=>{
  for(const m of catalog){
    assert.match(m.sha256,/^[a-f0-9]{64}$/);
    assert.match(m.url,/^https:\/\/huggingface.co\/.*\/resolve\/[0-9a-f]{40}\/[^/]+\.gguf$/);
  }
  assert.equal(recommend({ramFree:4*G,vramFree:0,diskFree:10*G}),'Qwen3-0.6B');
  assert.equal(recommend({ramFree:32*G,vramFree:22*G,diskFree:G}),null);
  assert.equal(recommend({vramFree:22*G,diskFree:25*G}),catalog.at(-1).id);
});
test('optimization chooses full offload with room and leaves generation preferences alone',async()=>{
  let saved;
  const models={modelSettings:async()=>({limits:{contextSize:262144,gpuLayers:48,gpu:true},load:{threads:3}}),
    estimate:async(id,p)=>({fits:true,ram:G,ramTotal:32*G,ramFree:12*G,gpu:6*G,gpuTotal:8*G,gpuFree:7*G,contextSize:p.contextSize,layers:p.contextSize<=32768?48:10}),
    settings:{update:(id,patch)=>{saved=patch}}};
  await optimize(models,'fixture');
  assert.deepEqual(saved,{load:{contextSize:32768,gpuLayers:48}});
  models.estimate=async()=>({busy:true});
  await assert.rejects(optimize(models,'fixture'),/finish loading/);
  models.estimate=async()=>({fits:false});
  await assert.rejects(optimize(models,'fixture'),/safe estimate/);
});
test('catalog stream verifies the complete payload before publishing and removes corrupt partials',async t=>{
  const dataDir=await temp(t),models=new LocalModels({dataDir});
  const bytes=Buffer.from('GGUF-test-body');
  t.mock.method(globalThis,'fetch',async()=>new Response(bytes));
  const input={url:catalog[0].url,name:'tiny.gguf',expected:{size:bytes.length,sha256:'0'.repeat(64)}};
  await assert.rejects(models.download(input),/verification failed/);
  assert.deepEqual(await fs.readdir(models.managedDir),[]);
  input.expected.sha256=createHash('sha256').update(bytes).digest('hex');
  const result=await models.download(input);
  assert.equal(result.name,'tiny.gguf');
  assert.deepEqual(await fs.readFile(path.join(models.managedDir,result.name)),bytes);
});
test('store can cancel a live job and never launches another model as Muse',async t=>{
  const dataDir=await temp(t);
  const setup=new ModelSetup({dataDir,scan:async()=>({models:[]}),resolve:async()=>({name:'wrong.gguf'}),
    download:({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped'))))});
  await assert.rejects(setup.start('x'),/original/);
  await assert.rejects(setup.download('bad'),/Unknown/);
  await setup.download(catalog[0].id);
  await assert.rejects(setup.download(catalog[1].id),/current download/);
  setup.close();await delay(0);
  assert.equal(setup.jobs.get(catalog[0].id).phase,'cancelled');
  assert.equal(catalog.at(-1).file,MUSE);
});
test('Hermes selection imports reviewed text only and a stale preview cannot overwrite a skill',async t=>{
  const skills=new SkillStore({dataDir:await temp(t)});await skills.init();
  const seen=[],settings=[];
  const loader=importer({skills,store:{updateSettings:p=>settings.push(p)},memory:{propose:p=>seen.push(p)}});
  const files=[{name:'USER.md',body:'I prefer metric units\n§\nprivate key material'},
    {name:'MEMORY.md',body:'Week starts on Monday'},
    {name:'SKILL.md',folder:'Draft',body:'---\nname: Draft\ndescription: Summarize\n---\nSummarize the chosen passage.'},
    {name:'config.yaml',body:'temperature: 0.2\napi_key: do-not-copy\nmax_tokens: 900000'},
    {name:'run.sh',body:'not included'}];
  const first=loader.preview(files);
  assert.equal(first.items.length,4);
  assert.doesNotMatch(JSON.stringify(first),/private key|do-not-copy|not included/);
  assert.equal(seen.length,0);
  assert.equal((await loader.apply(first.id,[0,2,3])).added,3);
  assert.equal(seen.length,1);assert.deepEqual(settings,[{temperature:0.2}]);
  await assert.rejects(loader.apply(first.id,[1]),/Review/);
  files[2].body='Other steps';
  const second=loader.preview(files);
  assert.equal((await loader.apply(second.id,[2])).added,0);
  assert.equal((await skills.get('hermes-draft')).instructions,'Summarize the chosen passage.');
  assert.equal(hermesItems([{name:'MEMORY.md',body:'token: never'}]).items.length,0);
});
test('WhatsApp protected key storage round trips and refuses unavailable desktop protection',async t=>{
  const dir=await temp(t),lib=await import('@whiskeysockets/baileys');
  await assert.rejects(protectedAuth(lib,dir,null),/desktop/);
  const protect={available:()=>true,encrypt:s=>Buffer.from(s).toString('base64'),decrypt:s=>Buffer.from(s,'base64').toString()};
  const first=await protectedAuth(lib,dir,protect);
  await first.auth.keys.set({session:{a:Buffer.from('example')}});await first.close();
  const next=await protectedAuth(lib,dir,protect);
  assert.equal((await next.auth.keys.get('session',['a'])).a.toString(),'example');
  await next.auth.keys.set({session:{a:null}});
  assert.equal((await next.auth.keys.get('session',['a'])).a,undefined);
  await next.close();
});
test('WhatsApp link, allowlist, message review, local draft, approval and disconnect are isolated',async t=>{
  const dir=await temp(t),group='12345@g.us',other='6789@g.us',sent=[],ev=new EventEmitter();
  const socket={ev,user:{id:'44:3@s.whatsapp.net'},end:async()=>{},logout:async()=>{},
    groupFetchAllParticipating:async()=>({[group]:{subject:'Team'},[other]:{subject:'Other'}}),
    sendMessage:async(...args)=>{sent.push(args);return {key:{id:'out1'}}}};
  const wa=new WhatsApp({dir,auth:async()=>({auth:{},close:async()=>{}}),connect:()=>socket,approve:async()=>false,reply:async value=>'Review '+value});
  await wa.start();ev.emit('connection.update',{qr:'synthetic-offline'});
  for(let n=0;n<100&&!wa.qr;n++)await delay(20);
  assert.match(wa.qr,/^data:image\/png/);
  ev.emit('connection.update',{connection:'open'});await delay(0);
  const incoming=(id,remoteJid,type='notify')=>ev.emit('messages.upsert',{type,messages:[{key:{id,remoteJid},message:{conversation:'Can you check the report?'}}]});
  incoming('a',group);assert.equal(wa.messages.length,0);
  wa.select(group,true);incoming('b',other);incoming('c',group,'append');incoming('d',group);incoming('d',group);
  assert.equal(wa.messages.length,1);assert.equal(wa.messages[0].assigned,true);
  assert.equal((await wa.draft(wa.messages[0].id)).text,'Review Can you check the report?');
  await assert.rejects(wa.send(other,'no'),/Enable/);
  await assert.rejects(wa.send(group,'no'),/cancelled/);
  wa.approve=async()=>{wa.select(group,false);return true};
  await assert.rejects(wa.send(group,'no'),/changed/);
  assert.equal(wa.messages.length,0);assert.deepEqual(sent,[]);
  wa.select(group,true);wa.approve=async()=>true;
  await wa.send(group,'Confirmed');assert.deepEqual(sent,[[group,{text:'Confirmed'}]]);
  await wa.disconnect();incoming('late',group);
  assert.equal(wa.messages.length,0);assert.equal(wa.selected.size,0);
});
