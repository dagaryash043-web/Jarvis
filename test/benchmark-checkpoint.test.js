import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resumeFifty,saveCheckpoint,waitForIdle} from '../qa/checkpoint.js';
import {fifty} from '../qa/fifty.js';

function run(){
  return {started:'2026-04-14T08:00:00Z',clients:['jarvis','hermes'],everydayNames:false,
    limitSeconds:900,maxCalls:100,maxTokensPerCall:8192,temperature:0,model:'sample.gguf',context:65536,gpuLayers:53,hermes:'test build',results:[]};
}
const sequence=fifty.flatMap(({id},i)=>(i%2?['hermes','jarvis']:['jarvis','hermes']).map(client=>({
  pass:1,id,client,passed:2,total:2,clean:true,complete:true
})));
test('checkpoint keeps all saved attempts in alternating order, including a failure and a half pair',()=>{
  for(const n of [0,1,2,3,13,99,100]){
    const prior=run(),fresh=run();
    prior.results=structuredClone(sequence.slice(0,n));
    if(n)prior.results[0].failure='Time limit';
    fresh.started='2026-04-14T09:00:00Z';
    resumeFifty(prior,fresh,fifty);
    assert.deepEqual(fresh.results,prior.results);
    assert.equal(fresh.resumes.at(-1).attempts,n);
    assert.equal(fresh.started,prior.started);
    assert.equal(fresh.resumes.at(-1).at,'2026-04-14T09:00:00Z');
    if(n)assert.equal(fresh.results[0].failure,'Time limit');
  }
});
test('resume refuses changed limits, environments, completed reports, duplicate and out-of-order rows',()=>{
  for(const change of [p=>p.maxCalls++,p=>p.limitSeconds++,p=>p.maxTokensPerCall++,p=>p.temperature++,
    p=>p.model='other',p=>p.context++,p=>p.gpuLayers++,p=>p.hermes='other',p=>p.clients.reverse(),
    p=>p.everydayNames=true,p=>p.finished='yes',p=>p.results.reverse(),p=>p.results[2]=p.results[0],
    p=>p.results[0].pass++,p=>p.results[0].total++,p=>p.results[0].clean=false]){
    const prior=run();prior.results=structuredClone(sequence.slice(0,4));change(prior);
    assert.throws(()=>resumeFifty(prior,run(),fifty));
  }
});
test('corrupt or live gateway locks time out without an exception or a process shutdown',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jarvis-checkpoint-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'gateway.lock'),opts={tries:2,interval:1};
  assert.equal(await waitForIdle(file,opts),true);
  for(const raw of ['','\r\npid": 123, "kind": "hermes-gateway"}','null',JSON.stringify({pid:process.pid})]){
    await writeFile(file,raw);
    assert.equal(await waitForIdle(file,opts),false);
  }
});
test('checkpoint writes replace a complete file and serialization failure preserves the previous copy',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jarvis-save-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'run.local.json'),data=run();
  await saveCheckpoint(file,data);
  data.results=sequence.slice(0,3);
  await saveCheckpoint(file,data);
  await assert.rejects(saveCheckpoint(file,{bad:1n}));
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),data);
  assert.deepEqual(await readdir(dir),['run.local.json']);
});
