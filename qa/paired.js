// Build a public dataset only from fixed task identifiers, enums and numbers.
// Never copy free text, tool traces, generated files or machine paths.
import assert from 'node:assert/strict';
import {fifty} from './fifty.js';
const clients=['jarvis','hermes'];
const states={jarvis:['review','paused','input','stopped','done','error'],hermes:['finished']};
const metrics=['workMs','modelMs','startupMs','inputTokens','outputTokens'];
const positive=n=>Number.isSafeInteger(n)&&n>0;
const available=n=>Number.isSafeInteger(n)&&n>=0;
export function median(xs){
  if(!xs.length)return null;
  const sorted=[...xs].sort((a,b)=>a-b);
  return (sorted[Math.floor((xs.length-1)/2)]+sorted[Math.floor(xs.length/2)])/2;
}
function project(r){
  assert.ok(positive(r.total)&&available(r.passed)&&r.passed<=r.total,'Invalid grader counts');
  assert.equal(typeof r.clean,'boolean');
  assert.equal(r.complete,r.clean&&r.passed===r.total,'Inconsistent grader verdict');
  const state=states[r.client].includes(r.state)?r.state:'unknown';
  const failure=!r.failure?null:r.failure==='Time limit'?'timeout':r.failure==='Call limit'?'budget':'runtime';
  const result={passed:r.passed,total:r.total,clean:r.clean,complete:r.complete,state,failure};
  for(const name of metrics){
    if(r[name]==null&&failure){result[name]=null;continue}
    assert.ok(available(r[name]),'Invalid '+name+' in '+r.id);
    result[name]=r[name];
  }
  return result;
}
export function publicPairs(run){
  assert.ok(run.finished&&Number.isFinite(Date.parse(run.finished)),'Run has not finished. Do not compare partial results.');
  assert.ok(Array.isArray(run.results)&&run.results.length>0&&run.results.length%100===0,'Expected 100 attempts per pass.');
  const attempts=new Map();
  for(const r of run.results){
    assert.ok(positive(r.pass)&&r.pass<=run.results.length/100&&clients.includes(r.client)&&fifty.some(c=>c.id===r.id),'Unexpected attempt');
    const key=[r.pass,r.id,r.client].join('/');
    assert.ok(!attempts.has(key),'Duplicate attempt '+key);
    attempts.set(key,project(r));
  }
  const pairs=[];
  for(let pass=1;pass<=run.results.length/100;pass++)for(const {id,kind,scripts} of fifty){
    const [jarvis,hermes]=clients.map(c=>attempts.get([pass,id,c].join('/')));
    assert.ok(jarvis&&hermes,'Incomplete pair for '+id);
    assert.equal(jarvis.total,hermes.total,'Different grader counts for '+id);
    pairs.push({pass,id,category:kind==='code'?'code':scripts?'analysis':'files',jarvis,hermes});
  }
  return pairs;
}
export const success=r=>r.complete&&!r.failure;
export const ready=(r,c)=>success(r)&&r.state===(c==='jarvis'?'review':'finished');
export const timed=pair=>clients.every(c=>success(pair[c])&&positive(pair[c].workMs));
export function summary(pairs){
  const both=pairs.filter(timed);
  return clients.map((client,i)=>{
    const rows=pairs.map(pair=>pair[client]);
    const measure=key=>median(both.map(p=>p[client][key]).filter(available));
    return {client,attempts:rows.length,correctFiles:rows.filter(r=>r.complete).length,
      completedWithoutError:rows.filter(success).length,readyForReview:rows.filter(r=>ready(r,client)).length,
      failedRuns:rows.filter(r=>r.failure).length,unwantedChanges:rows.filter(r=>!r.clean).length,
      pairedSuccesses:both.length,pairedMedianMs:measure('workMs'),pairedModelMs:measure('modelMs'),
      pairedStartupMs:measure('startupMs'),fasterInPairs:both.filter(p=>p[client].workMs<p[clients[1-i]].workMs).length,
      outputTokens:rows.reduce((n,r)=>n+(r.outputTokens||0),0)};
  });
}
export function formatReport(pairs){
  const [a,b]=summary(pairs);
  const seconds=n=>n==null?'—':(n/1000).toFixed(1);
  const timing=pairs.filter(timed);
  const ratios=timing.map(p=>p.hermes.workMs/p.jarvis.workMs);
  const section=(name,rows)=>{
    const [j,h]=summary(rows);
    return '| '+[name,rows.length,j.completedWithoutError,h.completedWithoutError,j.pairedSuccesses,
      seconds(j.pairedMedianMs),seconds(h.pairedMedianMs),j.fasterInPairs,h.fasterInPairs].join(' | ')+' |';
  };
  const result=(r,client)=>[r.passed+'/'+r.total,!r.clean?'unwanted change':'',r.failure||'',success(r)&&!ready(r,client)?r.state:''].filter(Boolean).join(' · ');
  const lines=['# Jarvis and Hermes on 50 local tasks','',
    'Each agent had '+a.attempts+' attempts. A success requires all checks to pass, no changes to protected files and no runner error. Paired times include only successful pairs with positive work time for both agents. Lower times are better.','',
    '| Group | Pairs | Jarvis successes | Hermes successes | Timed pairs | Jarvis median s | Hermes median s | Jarvis faster | Hermes faster |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    section('All',pairs),section('Code',pairs.filter(p=>p.category==='code')),
    section('File analysis with scripts',pairs.filter(p=>p.category==='analysis')),
    section('File tasks without scripts',pairs.filter(p=>p.category==='files')),'',
    'Work time runs from the first model call through the end of the last model call. It includes intervening tool waits. Startup is separate. The speed ratio is the median of Hermes time divided by Jarvis time on each timed pair. A value above 1 favors Jarvis.','',
    ratios.length?'Median paired ratio **'+median(ratios).toFixed(2)+'×**.':'No valid paired timing.','',
    '| Additional checks | Jarvis | Hermes |','| --- | ---: | ---: |',
    ...[['Correct files, including errored runs','correctFiles'],['Success with review or finished state','readyForReview'],
       ['Runner errors including timeouts','failedRuns'],['Protected file changes','unwantedChanges'],
       ['Generated tokens, all attempts','outputTokens']].map(([label,k])=>'| '+label+' | '+a[k]+' | '+b[k]+' |'),
    '| Paired median model time in seconds | '+seconds(a.pairedModelMs)+' | '+seconds(b.pairedModelMs)+' |',
    '| Paired median startup in seconds | '+seconds(a.pairedStartupMs)+' | '+seconds(b.pairedStartupMs)+' |','',
    '## Individual results','',
    'The graders check files independently. A pending agent state is shown beside a correct result when applicable. Times on unsuccessful attempts are included for diagnosis and excluded from the paired speed calculation.','',
    '| Pass | Task | Jarvis checks | Hermes checks | Jarvis s | Hermes s |','| ---: | --- | --- | --- | ---: | ---: |',
    ...pairs.map(p=>'| '+[p.pass,p.id,result(p.jarvis,'jarvis'),result(p.hermes,'hermes'),seconds(p.jarvis.workMs),seconds(p.hermes.workMs)].join(' | ')+' |'),''];
  return lines.join('\n');
}
