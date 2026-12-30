import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ProjectFiles,projectTools} from '../server/project-files.js';
import {outputPlan} from '../server/command-output.js';
import {localFunctions} from '../server/local-models.js';
import {confirmActions,workEvidence} from '../server/work-evidence.js';

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-search-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  await fs.mkdir(path.join(root,'src'));
  await fs.mkdir(path.join(root,'data'));
  const projects=new ProjectFiles(path.join(root,'data'));
  const {id}=await projects.attach(root);
  const options={reads:new Map(),signal:new AbortController().signal,recheck:async()=>{}};
  const plan=(args,direct=false)=>projects.plan(projects.session(id),'project_search',args,{...options,direct});
  const run=async(args,direct)=>(await plan(args,direct)).run();
  const write=(name,content)=>fs.writeFile(path.join(root,name),content);
  return {write,plan,run,projects,options};
}

test('a grouped search scans once and returns each matching line once, including literal symbols',async t=>{
  const f=await fixture(t);
  await f.write('src/a.log','ERROR at checkout\r\nError and [late].*\r\n[Late].* only\r\nlate\r\nignored');
  await f.write('src/b.log','Recovered');
  await f.write('src/unrelated.txt','error');
  await f.write('outside.log','error');
  await f.write('src/.env','error');
  let snapshots=0;
  const snapshot=f.projects.snapshot.bind(f.projects);
  f.projects.snapshot=(...args)=>{snapshots++;return snapshot(...args)};
  const args={query:'  ERROR ',also:['[late].*','error',' Recovered ','RECOVERED'],files:'*.log',directory:'src'};
  const step=await f.plan(args);
  assert.equal(step.display.query,'ERROR');
  assert.deepEqual(step.display.also,['[late].*','recovered']);
  assert.equal(snapshots,0);
  args.also[0]='ignored';
  const result=await step.run();
  assert.equal(snapshots,2);
  assert.equal(result.summary,'Matches · 4');
  assert.equal(result.text,'src/a.log:1  ERROR at checkout\nsrc/a.log:2  Error and [late].*\nsrc/a.log:3  [Late].* only\nsrc/b.log:1  Recovered');
  assert.equal(f.options.reads.size,0);
});

test('grouped search keeps distant first matches in source order and merges overlapping context',async t=>{
  const f=await fixture(t);
  const start='Start here'+'x'.repeat(130)+'nearby';
  await f.write('src/a.log','A'.repeat(9000)+start+'Z'.repeat(8000)+'END here'+'B'.repeat(400)+'Start here');
  const {text}=await f.run({query:'end here',also:['start','start here','Nearby','START HERE','end here']});
  assert.equal(text,'src/a.log:1  '+'A'.repeat(100)+start+'Z'.repeat(100)+' … '+'Z'.repeat(100)+'END here'+'B'.repeat(100));
  const single=await f.run({query:'Start here'});
  assert.equal(single.text,'src/a.log:1  '+'A'.repeat(100)+'Start here'+'x'.repeat(100));
});

test('case folding does not shift excerpts past a match in the original line',async t=>{
  const f=await fixture(t);
  await f.write('src/a.log','İ'.repeat(500)+'FIRST'+'x'.repeat(500)+'second');
  const {text}=await f.run({query:'second',also:['first']});
  assert.equal(text,'src/a.log:1  '+'İ'.repeat(100)+'FIRST'+'x'.repeat(100)+' … '+'x'.repeat(100)+'second');
});

test('eight distant maximum-length phrases stay in one row and page without clipping or repeats',async t=>{
  const f=await fixture(t);
  const terms=Array.from('abcdefgh',ch=>ch.repeat(300));
  const line=terms.join('-'.repeat(500));
  await f.write('src/events.log',[line,line,line].join('\n'));
  let args={query:terms[0],also:terms.slice(1)};
  for(let i=1;i<=3;i++){
    const page=await f.run(args);
    assert.ok(page.text.length<=6000);
    const [row,more]=page.text.split('\n');
    assert.ok(row.startsWith('src/events.log:'+i+'  '));
    assert.equal(row.split(' … ').length,8);
    for(const term of terms)assert.ok(row.includes(term));
    assert.deepEqual(page.searchEvidence.queries,i===1?terms:[]);
    if(i<3)args={cursor:more.match(/cursor "([^"]+)"/)[1]};
    else assert.equal(more,undefined);
  }
});

test('a grouped cursor retains all phrases, validates supplied filters and rechecks the source',async t=>{
  const f=await fixture(t);
  const lines=Array.from({length:231},(_,i)=>i%3===0?'one':i%3===1?'two':'both one two');
  await f.write('src/events.log',lines.join('\n'));
  const request={query:'one',also:['two'],directory:'src',files:'*.log'};
  const first=await f.run(request,true);
  const cursor=first.artifact.sourcePage;
  assert.ok(cursor?.startsWith('s-'));
  for(const changed of [{query:'two'},{also:['three']},{also:[]},{directory:''},{files:'*.js'}])
    await assert.rejects(f.plan({cursor,...changed}),/changed/);
  const second=await f.run({cursor},true);
  const third=await f.run({cursor:second.artifact.sourcePage,query:' ONE ',also:['TWO','one']},true);
  assert.equal(third.artifact,undefined);
  assert.deepEqual([first,second,third].flatMap(p=>p.text.split('\n')),lines.map((line,i)=>'src/events.log:'+(i+1)+'  '+line));
  const next=await f.plan({cursor});
  await f.write('src/events.log','changed');
  await assert.rejects(next.run(),/source changed/);
});

test('search evidence trims terms and ignores case and duplicates even without a page receipt',()=>{
  const checks=workEvidence('1. Find "  alpha " in the project\n2. Find "beta" in the project\n3. Find "ALPHA" in the project');
  confirmActions(checks,'project_search',{query:' ALPHA ',also:['alpha','  Beta ']});
  assert.deepEqual(checks.map(c=>c.done),[true,true,false]);
});

test('only returned excerpts confirm partial searches, then the final page confirms absent terms',async t=>{
  const f=await fixture(t);
  await f.write('src/beta.log','alpha\n'.repeat(100)+'alpha beta\n'.repeat(100)+'gamma');
  const checks=workEvidence(['alpha','beta','gamma','absent','alpha'].map((q,i)=>
    (i+1)+'. Find "'+q+'" in project folder src').join('\n')+'\n6. Find "beta" in project folder docs');
  const done=()=>checks.map(c=>c.done);
  const request={query:' alpha ',also:[' BETA ','gamma','absent','ALPHA'],directory:'src/'};
  const first=await f.run(request);
  confirmActions(checks,'project_search',request,false,first);
  assert.deepEqual(done(),[true,false,false,false,false,false]);
  const next={cursor:first.text.match(/cursor "([^"]+)"/)[1]};
  const second=await f.run(next,true);
  confirmActions(checks,'project_search',next,false,second);
  assert.deepEqual(done(),[true,true,false,false,false,false]);
  const last={cursor:second.artifact.sourcePage};
  const third=await f.run(last);
  confirmActions(checks,'project_search',last,false,third);
  assert.deepEqual(done(),[true,true,true,true,false,false]);
});

test('search limits are checked before scanning and exposed to models as optional literal terms',async t=>{
  const f=await fixture(t);
  const search=projectTools.find(tool=>tool.function.name==='project_search');
  const {required,properties}=search.function.parameters;
  assert.deepEqual(required,['query']);
  assert.equal(properties.also.type,'array');
  assert.equal(properties.also.items.type,'string');
  for(const also of ['word',{},[''],['  '],['a\nb'],['a\rb'],['a\0b'],['x'.repeat(301)],[9],[null],Array(8).fill('x')])
    await assert.rejects(f.plan({query:'word',also}),/search phrase/);
  await assert.rejects(f.plan({also:['term']}),/search phrase/);
  await f.write('src/a.txt','eighth term');
  const tools=localFunctions([search],(_,args)=>f.run(args));
  const also=[...Array.from({length:6},(_,i)=>'other'+i),'eighth term'];
  assert.match(await tools.project_search.handler({query:'first',also}),/eighth term/);
  assert.match(await tools.project_search.handler({query:'first',also:null}),/No matches/);
});

test('a request for unavailable command output points to file tools for saved logs',()=>{
  assert.throws(()=>outputPlan(null,{}),/No command output.*project_search.*project_read/);
});
