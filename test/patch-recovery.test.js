import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {parsePatchInput} from '../server/patch-input.js';
import {ProjectFiles} from '../server/project-files.js';
import {toolError} from '../server/tool-result.js';
import {prepareWork,runWork,workRequest} from '../server/work.js';
import {workEvidence} from '../server/work-evidence.js';

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-edit-recovery-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const data=path.join(root,'data');
  await fs.mkdir(data);
  const projects=new ProjectFiles(data,async()=>false);
  const {id}=await projects.attach(root);
  const folder=projects.session(id);
  const opts={reads:new Map(),signal:new AbortController().signal,recheck:async()=>{}};
  const plan=(name,args)=>projects.plan(folder,'project_'+name,args,opts);
  return {
    patch:changes_json=>plan('patch',{changes_json}),
    read:async path=>(await plan('read',{path})).run(),
    file:name=>path.join(root,name),
    history:()=>folder.history.length
  };
}

const single={path:'answer.json',find:'',replacement:'{"note":"existing"}\n'};
test('patch decoder shares one representation and input budget across provider formats',()=>{
  const edits=[{...single}];
  const decoded=parsePatchInput(edits);
  assert.deepEqual(decoded,parsePatchInput(JSON.stringify(edits)));
  edits[0].path='changed.txt';
  assert.equal(decoded[0].path,'answer.json');
  assert.equal(parsePatchInput(Array(12).fill(single)).length,12);
  for(const value of [[],Array(13).fill(single),single,[{...single,replacement:'x'.repeat(80000)}]]){
    assert.equal(parsePatchInput(value),null);
    assert.equal(parsePatchInput(JSON.stringify(value)),null);
  }
  for(const raw of [null,undefined,123,'bad','[1,',' '.repeat(80001)+'[{}]'])assert.equal(parsePatchInput(raw),null);
});

test('invalid patch JSON gives the model a valid shape without echoing arguments or writing anything',async t=>{
  const f=await fixture(t);
  const bad='[{"path":"answer.json","find":"","replacement":"{"note":"private-input"}"}]';
  await assert.rejects(f.patch(bad),error=>{
    const detail=toolError(error);
    assert.match(detail,/changes_json/);
    assert.match(detail,/Escape embedded quotes/);
    assert.doesNotMatch(detail,/private-input/);
    assert.equal(parsePatchInput(detail.split('Example: ')[1]).length,1);
    return true;
  });
  assert.equal(f.history(),0);
  await assert.rejects(fs.stat(f.file(single.path)),{code:'ENOENT'});
});

test('create collisions reveal no match before a read, or after an external change',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.file(single.path),single.replacement);
  for(const change of [single,{...single,replacement:'different'}]){
    await assert.rejects(f.patch([change]),error=>{
      assert.match(toolError(error),/Use project_read/);
      assert.doesNotMatch(toolError(error),/would change nothing|"note"/);
      return true;
    });
  }
  await f.read(single.path);
  await assert.rejects(f.patch([single]),/would change nothing/);
  const next='{"note":"external update"}\n';
  await fs.writeFile(f.file(single.path),next);
  await assert.rejects(f.patch([{...single,replacement:next}]),/Use project_read/);
  await assert.rejects(f.patch([{...single,find:'external update',replacement:'new'}]),/file changed/i);
  assert.equal(await fs.readFile(f.file(single.path),'utf8'),next);
  assert.equal(f.history(),0);
});

test('duplicate content in a mixed batch creates no history, no partial edits and no false write receipts',async t=>{
  const f=await fixture(t);
  await (await f.patch(JSON.stringify([single]))).run();
  const count=f.history();
  assert.equal(count,1);
  const extra={path:'extra.txt',find:'',replacement:'another file'};
  for(const change of [
    single,
    {...single,find:'existing',replacement:'existing'},
    {...single,find:'stale original'},
    {path:single.path,hunks:'@@ -1 +1 @@\n-{"note":"existing"}\n+{"note":"existing"}\n'}
  ]){
    await assert.rejects(f.patch([extra,change]),error=>{
      assert.match(error.message,/No files were written/);
      assert.match(toolError(error),/omit this edit/);
      return true;
    });
    assert.equal(f.history(),count);
    await assert.rejects(fs.stat(f.file(extra.path)),{code:'ENOENT'});
    assert.equal(await fs.readFile(f.file(single.path),'utf8'),single.replacement);
  }
  await (await f.patch([extra,{...single,find:'existing',replacement:'revised'}])).run();
  assert.equal(await fs.readFile(f.file(extra.path),'utf8'),extra.replacement);
  assert.equal(await fs.readFile(f.file(single.path),'utf8'),'{"note":"revised"}\n');
  assert.equal(f.history(),count+1);
});

const task=goal=>prepareWork(workRequest('/work '+goal),{expectedFor:workEvidence});
const edit={path:'src/note.txt',find:'hello',replacement:'hello world'};
const written={summary:'Updated',text:edit.path,written:[{path:edit.path,version:'v1'}]};
const pass=command=>({summary:'Passed',text:command,artifact:{terminal:{command,output:'OK'}}});
const simulate=(work,executeTool,actions,changed=[])=>runWork(work,{
  options:{messages:[{role:'user',content:work.objective}],signal:new AbortController().signal,executeTool},
  check:async()=>{},checkpoint:async()=>{},update:()=>{},
  verifyEdits:async()=>({changed,summary:'Checked files'}),
  stream:async opts=>{
    if (opts.reviewing)return JSON.stringify({decision:'review',summary:'Finished',next:''});
    await actions(opts.executeTool);
    return 'Finished';
  }
});

test('equivalent array and string edits share one receipt before a second write can run',async()=>{
  const equivalent={replacement:edit.replacement,path:'src\\note.txt',find:edit.find};
  const encodings=[[edit],JSON.stringify([equivalent],null,2)];
  for(const order of [encodings,[...encodings].reverse()]){
    const work=task('Greet the reader');
    let writes=0;
    await simulate(work,async()=>{writes++;return written},async run=>{
      const saved=await run('project_patch',{changes_json:order[0]},'first');
      assert.match(saved.text,/remaining requested edits and checks/);
      await run('project_patch',{changes_json:order[1]},'duplicate');
    });
    assert.equal(writes,1);
    assert.equal(work.effects.length,1);
    assert.equal(work.state,'paused');
    assert.match(work.note,/already succeeded/);
  }
});

test('a default suite that changes after a patch cannot reuse earlier npm test evidence',async()=>{
  const work=task('Run npm test');
  let suites=0,round=0;
  await simulate(work,async name=>{
    if(name==='project_patch')return written;
    if(name==='project_test')return pass(++suites===1?'npm test':'node --test');
    return pass('npm test');
  },async run=>{
    if(++round===1){
      await run('project_test',{},'before');
      assert.equal(work.actionChecks[0].done,true);
      const saved=await run('project_patch',{changes_json:[edit]},'write');
      assert.match(saved.text,/run the requested check/i);
      await run('project_test',{},'fallback');
      assert.equal(work.actionChecks[0].done,false);
      assert.ok(work.pendingEvidence.includes('project_test'));
    }else{
      assert.equal(round,2);
      await run('project_run',{program:'npm',args:['test']},'retest');
    }
  });
  assert.equal(round,2);
  assert.equal(work.state,'review');
  assert.deepEqual(work.pendingEvidence,[]);
  assert.deepEqual(work.openChecks,[]);
});

test('keeping a changed file still requires fresh test evidence on resume',async()=>{
  const before=task('Run the project tests');
  before.editedFiles=[{...written.written[0],status:'pending'}];
  await simulate(before,async()=>pass('node --test'),run=>run('project_test',{},'before'),[edit.path]);
  assert.equal(before.state,'input');
  assert.equal(before.testRuns[0].status,'stale');
  assert.equal(before.actionChecks[0].done,false);
  const work=prepareWork(workRequest('/resume Keep current files'),{
    chat:{messages:[{role:'assistant',work:before}]},expectedFor:workEvidence
  });
  assert.equal(work.editedFiles[0].status,'accepted');
  assert.ok(work.pendingEvidence.includes('project_test'));
  await simulate(work,async()=>pass('node --test'),run=>run('project_test',{},'after'));
  assert.equal(work.state,'review');
  assert.deepEqual(work.pendingEvidence,[]);
  assert.deepEqual(work.openChecks,[]);
});
