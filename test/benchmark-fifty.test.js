import test from 'node:test';
import assert from 'node:assert/strict';
import {fifty} from '../qa/fifty.js';
import {publicPairs,summary,formatReport,median} from '../qa/paired.js';

function fixture(pass=1){
  return {finished:'2026-04-16T09:00:00Z',results:fifty.flatMap(({id})=>['jarvis','hermes'].map(client=>({
    pass,id,client,passed:3,total:3,complete:true,clean:true,state:client==='jarvis'?'review':'finished',
    workMs:client==='jarvis'?100:200,modelMs:80,startupMs:25,inputTokens:400,outputTokens:200,
    files:{'test.txt':'privatefixture'},note:'privatefixture',errors:['privatefixture'],answer:'privatefixture'
  })))};
}
test('50 task comparison rejects incomplete, duplicate, mismatched and invalid pairs',()=>{
  for(const change of [
    run=>delete run.finished, run=>run.results.pop(), run=>run.results[1]=run.results[0],
    run=>run.results[1].pass=2,run=>run.results[1].id='unknown',run=>run.results[0].client='other',
    run=>run.results[1].passed=2,run=>run.results[1].total=run.results[1].passed=2,
    run=>run.results[0].workMs=-1,run=>run.results[0].startupMs='privatefixture',
    run=>run.results[0].complete=false,run=>run.results[0].clean=false
  ]){
    const data=fixture();
    change(data);
    assert.throws(()=>publicPairs(data));
  }
});
test('comparison grades outputs separately from errors, review, timings and unwanted changes',()=>{
  const data=fixture();
  const [j,h,j2,h2,j3,h3,j4]=data.results;
  j.workMs=100000;
  h.failure='Time limit';
  j2.passed=2;j2.complete=false;
  h2.clean=false;h2.complete=false;
  j3.state='paused';
  h3.workMs=0;
  j4.failure='privatefixture';j4.state='privatefixture';
  const pairs=publicPairs(data);
  const [a,b]=summary(pairs);
  assert.equal(a.correctFiles,49);
  assert.equal(a.completedWithoutError,48);
  assert.equal(a.readyForReview,47);
  assert.equal(b.unwantedChanges,1);
  assert.equal(b.completedWithoutError,48);
  assert.equal(b.pairedSuccesses,46);
  assert.equal(a.fasterInPairs,46);
  assert.equal(a.pairedMedianMs,100);
  assert.equal(pairs[0].hermes.failure,'timeout');
  assert.equal(pairs[3].jarvis.failure,'runtime');
  assert.equal(pairs[3].jarvis.state,'unknown');
  assert.doesNotMatch(JSON.stringify(pairs)+formatReport(pairs),/privatefixture/);
});
test('comparison supports multiple passes, ties and an empty timing sample',()=>{
  const data=fixture();
  data.results.push(...fixture(2).results);
  for(const r of data.results)r.workMs=120;
  const pairs=publicPairs(data);
  assert.equal(pairs.length,100);
  assert.ok(summary(pairs).every(s=>s.fasterInPairs===0&&s.pairedMedianMs===120));
  for(const r of data.results)r.failure='Call limit';
  assert.match(formatReport(publicPairs(data)),/No valid paired timing/);
  assert.equal(median([]),null);
  assert.equal(median([101,99,0,1000]),100);
});
