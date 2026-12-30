import test from 'node:test';
import assert from 'node:assert/strict';
import {workEvidence,checkRequestedText,checkStagedText,confirmActions,matchesAction} from '../server/work-evidence.js';
import {ProjectFiles} from '../server/project-files.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {workRequest,prepareWork,runWork} from '../server/work.js';
import {thoughtLimit} from '../server/thinking.js';

const change={path:'note.txt',find:'',replacement:'exact phrase'};
const required=[{done:false,tools:['project_patch'],match:{file:'note.txt',requiredText:'exact phrase'}}];
const review=()=>JSON.stringify({decision:'review',summary:'Complete.',next:''});
const patch={text:'note.txt',summary:'Updated and verified 1 file(s)',written:[{path:'note.txt',version:'v1',mode:420}]};
const task=goal=>prepareWork(workRequest('/work '+goal),{expectedFor:workEvidence});
const config=(work,executeTool)=>({
  options:{messages:[{role:'user',content:work.objective}],signal:new AbortController().signal,executeTool},
  check:async()=>{},checkpoint:async()=>{},update:()=>{},verifyEdits:async()=>({changed:[],summary:'Verified'})
});

test('quoted text and completion evidence agree on array and string edit batches',()=>{
  for(const encode of [a=>a,JSON.stringify]){
    const actions=structuredClone(required);
    const missing={changes_json:encode([{...change,replacement:'other'}])};
    assert.throws(()=>checkRequestedText(actions,'project_patch',missing),/missing the requested/);
    assert.equal(matchesAction(actions[0],'project_patch',missing),false);
    const args={changes_json:encode([change])};
    checkRequestedText(actions,'project_patch',args);
    confirmActions(actions,'project_patch',args);
    assert.equal(actions[0].done,true);
  }
  for(const raw of ['[','{}',[],[null],Array(13).fill(change)]){
    const items=structuredClone(required);
    confirmActions(items,'project_patch',{changes_json:raw});
    assert.equal(items[0].done,false);
  }
});

test('an edit cannot remove required wording after a verified create',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-quote-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const data=path.join(root,'data');
  await fs.mkdir(data);
  const projects=new ProjectFiles(data,async()=>false);
  const folder=projects.session((await projects.attach(root)).id);
  const checks=workEvidence('Create note.txt containing "exact phrase"');
  assert.equal(checks[0].match.requiredText,'exact phrase');
  const opts={reads:new Map(),signal:new AbortController().signal,recheck:async()=>{},
    checkPatch:files=>checkStagedText(checks,files)};
  const plan=(name,args)=>projects.plan(folder,name,args,opts);
  const file=process.platform==='win32'?'NOTE.txt':'note.txt';
  const create={changes_json:[{...change,path:file}]};
  await (await plan('project_patch',create)).run();
  confirmActions(checks,'project_patch',create);
  assert.ok(checks[0].done);
  await (await plan('project_read',{path:file})).run();
  const edit=replacement=>plan('project_patch',{changes_json:[{path:file,find:'exact phrase',replacement}]});
  await assert.rejects(edit('wrong'),/missing the requested/);
  assert.equal(await fs.readFile(path.join(root,file),'utf8'),'exact phrase');
  await (await edit('Here is the exact phrase.')).run();
  assert.equal(await fs.readFile(path.join(root,file),'utf8'),'Here is the exact phrase.');
});

test('a kept file can be reopened individually by a user correction',()=>{
  const job=task('Review two notes');
  job.editedFiles=['a.txt','b.txt'].map(path=>({path,status:'accepted'}));
  const resume=text=>prepareWork(workRequest('/resume '+text),{chat:{messages:[{role:'assistant',work:job}]},expectedFor:workEvidence});
  assert.deepEqual(resume('Review b.txt').editedFiles.map(f=>f.status),['accepted','accepted']);
  assert.deepEqual(resume('Edit kept file b.txt\nCorrect the title').editedFiles.map(f=>f.status),['accepted','pending']);
  job.actionChecks=structuredClone(required);
  const follow=resume('Edit kept file b.txt\nAlso run npm test');
  assert.equal(follow.actionChecks.length,2);
  assert.ok(follow.actionChecks[1].match.npmTest);
  assert.deepEqual(resume('Edit kept file b.txt').actionChecks,job.actionChecks);
  assert.deepEqual(resume('Edit kept file b.txt\nDo not create the note').actionChecks,[]);
  assert.ok(job.editedFiles.every(f=>f.status==='accepted'));
});

test('alternative edit formats cannot bypass a keep-current-files decision',async()=>{
  for(const raw of [[change],JSON.stringify([change])]){
    const job=task('Review a saved note');
    job.editedFiles=[{...patch.written[0],status:'accepted'}];
    job.guidance=['Keep current files','Now check another file'];
    let invoked=0;
    await runWork(job,{...config(job,async()=>{invoked++;return patch}),stream:async opts=>{
      assert.ok(!opts.reviewing);
      await opts.executeTool('project_patch',{changes_json:raw},'edit');
    }});
    assert.equal(invoked,0);
    assert.equal(job.state,'paused');
    assert.match(job.note,/chose to keep/);
  }
});

test('a user can explicitly reopen and recreate a missing file exactly once',async()=>{
  const initial=task('Create note.txt containing "exact phrase"');
  let writes=0;
  const settings=job=>({...config(job,async()=>{writes++;return patch}),stream:async opts=>{
    if(opts.reviewing)return review();
    await opts.executeTool('project_patch',{changes_json:[change]},'save');
    return 'Created.';
  }});
  await runWork(initial,{...settings(initial),verifyEdits:async()=>({changed:['note.txt'],summary:'Missing'})});
  assert.equal(initial.state,'input');
  const resume=(work,text)=>prepareWork(workRequest('/resume '+text),{chat:{messages:[{role:'assistant',work}]},expectedFor:workEvidence});
  const kept=resume(initial,'Keep current files');
  const next=resume(kept,'Edit kept file note.txt\nCreate note.txt containing "exact phrase"');
  await runWork(next,settings(next));
  assert.equal(next.state,'review');
  assert.equal(writes,2);
  const duplicate=resume(next,'Do that again');
  await runWork(duplicate,settings(duplicate));
  assert.match(duplicate.note,/already succeeded/);
  assert.equal(writes,2);
});

test('explicit npm test requests require the right successful command, not just an arbitrary test',()=>{
  for(const words of ['Run npm test','Fix the bug. Finish with a passing npm test run.', 'Finish by running npm test',
    'Run npm test?!','Run npm test after your edits.', 'Finish by running npm test and checking that it passes.']){
    const items=workEvidence(words);
    assert.equal(items.length,1);
    const check=(name,args,cmd)=>confirmActions(items,name,args,true,{artifact:{terminal:{command:cmd}}});
    check('project_run',{program:'node',args:['--test']});
    check('project_run',{program:'npm',args:['test','--','unrelated']});
    check('project_run',{program:'npm',args:['test']},'npm test -- --watch');
    check('project_test',{},'node --test');
    assert.equal(items[0].done,false);
    check('project_test',{},'npm test');
    assert.equal(items[0].done,true);
  }
  const win=workEvidence('Run npm test');
  confirmActions(win,'project_run',{program:'npm.exe',args:['test']},true,{artifact:{terminal:{command:'npm test'}}});
  assert.equal(win[0].done,true);
  for(const text of ['Do not run npm test.','Explain how to run npm test.','Run npm test -- --watch','Explain “finish by running npm test”.'])
    assert.deepEqual(workEvidence(text),[]);
});

test('after a write the model gets a check reminder and cannot close the task without successful test evidence',async()=>{
  const job=task('Update the note. Finish with a passing npm test run.');
  const seen=[];
  let passes=0;
  const execute=async name=>{
    seen.push(name);
    if(name==='project_patch')return patch;
    return {summary:'Ran tests',text:'PASS'};
  };
  await runWork(job,{...config(job,execute),stream:async opts=>{
    if(opts.reviewing)return review();
    if(++passes===1){
      const saved=await opts.executeTool('project_patch',{changes_json:[change]},'save');
      assert.match(saved.text,/run the requested check/i);
      assert.equal(patch.text,'note.txt');
      assert.equal(job.editedFiles[0].created,true);
      assert.deepEqual(seen,['project_patch']);
      return 'Finished.';
    }
    assert.equal(passes,2);
    assert.match(opts.messages.at(-1).content,/No successful action/);
    await opts.executeTool('project_run',{program:'npm',args:['test']},'check');
    return 'Checks passed.';
  }});
  assert.equal(job.state,'review');
  assert.equal(job.editedFiles[0].status,'verified');
  assert.equal(job.testRuns[0].status,'passed');
  assert.deepEqual(seen,['project_patch','project_run']);
});

test('grouped searches satisfy only the covered phrases in the requested directory',()=>{
  const checks=workEvidence('1. Find "alpha" in project folder src\n2. Find "beta" in project folder src\n3. Find "beta" in project folder docs');
  assert.equal(checks.length,3);
  confirmActions(checks,'project_search',{query:'alpha',also:['Beta'],directory:'src'});
  assert.deepEqual(checks.map(c=>c.done),[true,true,false]);
});

test('automatic project reasoning reserves room for edits and checks without restricting other work',()=>{
  const project={work:true,tools:true,project:true,maxTokens:8192};
  assert.equal(thoughtLimit('auto',project),3072);
  assert.equal(thoughtLimit('auto',{...project,maxTokens:2048}),1024);
  assert.equal(thoughtLimit('high',project),undefined);
  assert.equal(thoughtLimit('auto',{...project,project:false}),undefined);
  assert.equal(thoughtLimit('auto',{...project,tools:false}),undefined);
  assert.equal(thoughtLimit('auto',{...project,work:false}),1500);
});

test('passing tests with changing timings break a repeat loop and keep the original receipt',async()=>{
  const job=task('Run npm test');
  let runs=0,passes=0;
  await runWork(job,{...config(job,async()=>{
    const output='✔ handles data ('+(++runs)+'.22ms)\nℹ duration_ms '+runs+'.33\n';
    return {text:output,summary:'Passed',artifact:{terminal:{command:'npm test',output,status:'Completed with exit code 0'}}};
  }),stream:async opts=>{
    if(opts.reviewing)return review();
    if(++passes===1){
      for(let i=0;i<10&&!opts.signal.aborted;i++){
        const result=await opts.executeTool('project_run',{program:'npm',args:['test']},'run-'+i);
        assert.match(result.text,/Test passed/);
      }
      assert.ok(opts.signal.aborted);
    }else assert.match(opts.messages.at(-1).content,/handles data \(1\.22ms\)/);
    return 'The test passed.';
  }});
  assert.equal(runs,3);
  assert.equal(job.state,'review');
  assert.equal(job.testRuns[0].status,'passed');
});
