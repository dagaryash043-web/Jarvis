import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {benchmarkSet} from '../qa/bench-sets.js';
import {gradeCase,pack,writeCase} from '../qa/hard-cases.js';
import {fifty} from '../qa/fifty.js';
import {transferCases} from '../qa/transfer-cases.js';

test('transfer and followup keep their IDs, order and original graders',()=>{
  const transfer=benchmarkSet('transfer').cases;
  const followup=benchmarkSet('followup').cases;
  assert.deepEqual(transfer.map(c=>c.id),['station-readings','exhibit-guides','lens-kits']);
  assert.deepEqual(followup.map(c=>c.id),['quality-gate','support-handoff','contract-versions','long-log','many-callers','line-patch']);
  for(const task of transfer)assert.ok(transferCases.includes(task)&&!fifty.some(c=>c.id===task.id));
  for(const task of followup)assert.ok(fifty.includes(task));
  assert.deepEqual(benchmarkSet('fifty').cases,fifty);
});

test('--only preserves suite order and rejects unknown or duplicate selections',()=>{
  const {cases}=benchmarkSet('followup',['line-patch','quality-gate']);
  assert.deepEqual(cases.map(c=>c.id),['quality-gate','line-patch']);
  assert.throws(()=>benchmarkSet('transfer',['quality-gate']),/Unknown case/);
  assert.throws(()=>benchmarkSet('followup',['long-log','long-log']),/Unknown case/);
  assert.throws(()=>benchmarkSet('unknown'),/Unknown set/);
});

test('a file-first suite or selection still creates an independent, unscored code warm-up',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-warmup-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  for(const [name,only] of [['followup',[]],['transfer',['lens-kits']]]){
    const {cases,warmup}=benchmarkSet(name,only);
    assert.equal(cases[0].files['package.json'],undefined);
    assert.equal(warmup.id,'warm-up');
    assert.equal(warmup.kind,'code');
    assert.ok(!cases.some(c=>c.id===warmup.id));
    const dir=path.join(root,name);
    await writeCase(warmup,dir);
    assert.equal(await fs.readFile(path.join(dir,'package.json'),'utf8'),pack);
    assert.match(await fs.readFile(path.join(dir,'test/a.test.js'),'utf8'),/assert.equal\(size,2\)/);
    assert.equal((await gradeCase(warmup,dir)).complete,false);
    await fs.writeFile(path.join(dir,'src/a.js'),'export const size = 2;\n');
    assert.equal((await gradeCase(warmup,dir)).complete,true);
  }
});
