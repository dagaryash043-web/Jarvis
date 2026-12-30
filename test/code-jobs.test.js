import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startServer} from '../server/index.js';
import {copyProject,removeCopy} from '../server/code-jobs.js';
import {launchBrowser} from '../server/browser.js';

const activeModel={type:'gguf',id:'c'.repeat(16)};
const review=(decision,summary='Done',next='')=>JSON.stringify({decision,summary,next});
const copies=async()=>(await fs.readdir(os.tmpdir())).filter(name=>name.startsWith('jarvis-code-'));
async function until(check,timeout=15000){const end=Date.now()+timeout;while(Date.now()<end){const value=await check();if(value)return value;await delay(25)}assert.fail('Timed out')}

async function fixture(t,options={}){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-codetest-'));
  const root=path.join(tmp,'shop');
  const write=async(name,text)=>{const file=path.join(root,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text)};
  await write('package.json',JSON.stringify({type:'module',scripts:{test:'node --test --test-isolation=none'}}));
  await write('src/total.js','import {round} from "tiny-round";\nexport const total=(a,b)=>round(a-b);\n');
  await write('test/total.test.js','import {test} from "node:test";import assert from "node:assert/strict";import {total} from "../src/total.js";\ntest("adds",()=>assert.equal(total(2,3),5));\n');
  await write('node_modules/tiny-round/package.json','{"name":"tiny-round","type":"module","exports":"./index.js"}');
  await write('node_modules/tiny-round/index.js','export const round=n=>Math.round(n);\n');
  await write('.git/HEAD','ref: refs/heads/main\n');
  const confirmations=[];
  const dataDir=path.join(tmp,'data');
  const launch=()=>startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})},
    agent:async()=>assert.fail('No cloud calls'),confirmTests:async display=>{confirmations.push(display);return options.confirm??true}});
  let server=await launch();
  t.after(async()=>{await server.close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:6})});
  const setUp=async()=>{
    await server.store.updateSettings({activeModel,toolPolicy:'ask'});
    server.localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  };
  await setUp();
  const request=(route,body,method=body===undefined?'GET':'POST')=>fetch(server.url+'/api/'+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const api=async(route,body,method)=>{const r=await request(route,body,method);const data=await r.json();assert.ok(r.ok,route+' '+data.error);return data};
  const folder=await server.app.locals.projects.attach(root);
  const start=(body={})=>request('agent/tasks',{objective:'Fix the total',code:{folderId:folder.id,command:'npm test'},wait:true,timeoutSeconds:60,...body});
  return {get server(){return server},root,write,confirmations,request,api,folder,start,
    restart:async()=>{await server.close();server=await launch();await setUp();return server}};
}
const fix=[{path:'src/total.js',find:'a-b',replacement:'a+b'}];

test('a code task fixes and checks a copy, keeps the folder unchanged and hands over a patch that applies',async t=>{
  const f=await fixture(t);
  const before=await copies();
  const seen=[];
  f.server.localModels.streamChat=async opts=>{
    if(opts.responseSchema)return review('review','Tests pass');
    seen.push(opts.tools.map(d=>d.function.name));
    assert.match(opts.tools.at(-1).function.description,/npm test/);
    const run=(name,args={})=>opts.executeTool(name,args,'x');
    assert.match((await run('project_list')).text,/src\/total\.js/);
    assert.equal((await run('project_test')).failed,true);
    await run('project_read',{path:'src/total.js'});
    await run('project_patch',{changes_json:JSON.stringify(fix)});
    const passed=await run('project_test');
    assert.ok(!passed.failed,passed.text);
    return 'Changed minus to plus.';
  };
  const response=await f.start();
  const {task}=await response.json();
  assert.equal(task?.status,'done',task?.error);
  assert.deepEqual(seen[0],['project_list','project_search','project_read','project_patch','project_output','project_test']);
  assert.match(f.confirmations[0].folder,/^Works in a copy of/);
  assert.match(f.confirmations[0].steps[0],/code that the model writes/);
  assert.deepEqual(task.change.files,['src/total.js']);
  assert.equal(task.change.check.passed,true);
  assert.equal(task.change.unfinished,false);
  assert.match(await fs.readFile(path.join(f.root,'src/total.js'),'utf8'),/a-b/,'The original must not change');
  assert.deepEqual(await copies(),before,'The copy must be removed');
  assert.match(await fs.readFile(path.join(f.root,'node_modules/tiny-round/index.js'),'utf8'),/Math\.round/);
  const patch=await (await f.request('agent/tasks/'+task.id+'/patch')).text();
  assert.match(patch,/^diff --git a\/src\/total\.js b\/src\/total\.js[^]*-.*a-b[^]*\+.*a\+b/);
  // Apply it through the normal review.
  const chat=await f.server.store.createChat();
  const stream=await f.request('chat/'+chat.id+'/stream',{message:'/patch\n'+patch,expectedModel:activeModel,folderId:f.folder.id});
  let text='';
  for await(const chunk of stream.body.pipeThrough(new TextDecoderStream())){
    text+=chunk;
    const id=chunk.match(/"approval":\{"id":"([^"]+)"/)?.[1];
    if(id)await f.api('tool-approvals/'+id,{approved:true});
  }
  assert.match(await fs.readFile(path.join(f.root,'src/total.js'),'utf8'),/a\+b/,text.slice(-300));
});

test('a code task reruns the check after a late edit, reports a failure and needs approval to start',async t=>{
  const f=await fixture(t);
  f.server.localModels.streamChat=async opts=>{
    if(opts.responseSchema)return review('review','All good');
    await opts.executeTool('project_read',{path:'src/total.js'},'r');
    await opts.executeTool('project_patch',{changes_json:JSON.stringify([{path:'src/total.js',find:'a-b',replacement:'a*b'}])},'p');
    return 'Finished without running the check.';
  };
  const {task}=await (await f.start()).json();
  assert.equal(task.status,'done',task.error);
  assert.equal(task.change.check.passed,false);
  // A second edit in a row needs no second read.
  f.server.localModels.streamChat=async opts=>{
    if(opts.responseSchema)return review('review','Done');
    await opts.executeTool('project_read',{path:'src/total.js'},'r');
    for(const [find,replacement] of [['a-b','a - b'],['a - b','a+b']])await opts.executeTool('project_patch',{changes_json:JSON.stringify([{path:'src/total.js',find,replacement}])},find);
    return 'Fixed.';
  };
  const second=(await (await f.start({code:{folderId:f.folder.id}})).json()).task;
  assert.equal(second.change.check,null);
  assert.equal(second.change.count,1);
  assert.equal(f.confirmations.length,1,'No program, no prompt');
  // Asking for another program ends the task early and never runs it.
  f.server.localModels.streamChat=async opts=>{
    await opts.executeTool('project_run',{program:'node',args:['-e','1']},'x').catch(()=>{});
    return 'Tried another program.';
  };
  const third=(await (await f.start()).json()).task;
  assert.match(third.result,/^Stopped before the task was complete[^]*not available in a code task/);
  assert.equal(third.change,undefined);
  for(const body of [{code:{folderId:'nope'}},{code:{folderId:f.folder.id,command:'npm test && del x'}},{outputName:'x.md'},{autoPlan:true},{followups:['more']}])
    assert.equal((await f.start(body)).status,400,JSON.stringify(body));
  await f.server.store.setToolEnabled('project-files',false);
  assert.equal((await f.start()).status,403);
  const denied=await fixture(t,{confirm:false});
  denied.server.localModels.streamChat=()=>assert.fail('Must not start');
  assert.equal((await denied.start()).status,403);
  assert.deepEqual((await denied.api('agent/tasks')).tasks,[]);
});

test('cancelling or closing ends a code task, removes its copy and never resumes it',async t=>{
  const f=await fixture(t);
  const before=await copies();
  const hold=opts=>new Promise((_,reject)=>{opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true})});
  f.server.localModels.streamChat=hold;
  const {task}=await (await f.start({wait:false})).json();
  await until(async()=>(await copies()).length>before.length);
  await f.api('agent/tasks/'+task.id+'/cancel',{});
  await until(async()=>(await copies()).length===before.length);
  assert.equal((await f.api('agent/tasks/'+task.id)).task.status,'cancelled');
  const second=(await (await f.start({wait:false})).json()).task;
  await until(async()=>(await copies()).length>before.length);
  await f.restart();
  assert.deepEqual(await copies(),before);
  const after=(await f.api('agent/tasks/'+second.id)).task;
  assert.equal(after.status,'failed');
  assert.match(after.error,/folder is unchanged/);
  assert.equal(after.canResume,false);
});

test('a copy leaves out links and history, and removing it never reaches the real dependencies',async t=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-codetest-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,'app'), outside=path.join(tmp,'outside');
  await fs.mkdir(path.join(root,'node_modules/dep'),{recursive:true});
  await fs.mkdir(path.join(root,'packages/a/node_modules/inner'),{recursive:true});
  await fs.mkdir(path.join(root,'.git'));
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'private.txt'),'private');
  await fs.writeFile(path.join(root,'node_modules/dep/index.js'),'real');
  await fs.writeFile(path.join(root,'packages/a/node_modules/inner/index.js'),'real');
  await fs.writeFile(path.join(root,'a.js'),'1');
  await fs.symlink(outside,path.join(root,'escape'),'junction');
  const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'jarvis-code-'));
  await copyProject(root,path.join(base,'app'));
  assert.deepEqual((await fs.readdir(path.join(base,'app'))).sort(),['a.js','node_modules','packages']);
  assert.equal(await fs.readFile(path.join(base,'app/node_modules/dep/index.js'),'utf8'),'real');
  assert.equal(await removeCopy(root),false);
  assert.equal(await removeCopy(tmp),false);
  assert.equal(await removeCopy(base),true);
  await assert.rejects(fs.stat(base));
  assert.equal(await fs.readFile(path.join(root,'node_modules/dep/index.js'),'utf8'),'real');
  assert.equal(await fs.readFile(path.join(root,'packages/a/node_modules/inner/index.js'),'utf8'),'real');
  assert.equal(await fs.readFile(path.join(outside,'private.txt'),'utf8'),'private');
});

test('the task panel starts a code task and sends its changes to review',{timeout:40000},async t=>{
  const f=await fixture(t);
  f.server.localModels.streamChat=async opts=>{
    if(opts.responseSchema)return review('review','Tests pass');
    await opts.executeTool('project_read',{path:'src/total.js'},'r');
    await opts.executeTool('project_patch',{changes_json:JSON.stringify(fix)},'p');
    return 'Fixed the total.';
  };
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  // Stand in for the desktop folder picker.
  await page.addInitScript(folder=>{window.jarvisDesktop={chooseFolder:async()=>folder,detachFolder:async()=>{},latestEdit:async()=>null}},f.folder);
  await page.goto(f.server.url);
  await page.fill('#prompt','/folder');
  await page.press('#prompt','Enter');
  await page.locator('[data-action="choose-folder"]:visible').first().click();
  await page.waitForFunction(()=>!document.querySelector('#folder-dialog')?.open||document.querySelector('#folder-dialog')?.innerText.includes('shop'));
  await page.keyboard.press('Escape');
  await page.fill('#prompt','/tasks');
  await page.press('#prompt','Enter');
  await page.locator('#agent-code').waitFor();
  await page.fill('#agent-task-objective','Fix the total');
  await page.check('#agent-code');
  await page.fill('#agent-code-command','npm test');
  await page.locator('[data-action="agent-task-create"]').click();
  await page.locator('.agent-meta',{hasText:'npm test passed.'}).waitFor({timeout:20000});
  await page.locator('[data-action="agent-task-patch"]').click();
  await page.locator('#approval-dialog[open]').waitFor();
  assert.match(await page.innerText('#approval-args'),/src\/total\.js/);
  await page.locator('[data-action="approve-step"]').click();
  await until(async()=>/a\+b/.test(await fs.readFile(path.join(f.root,'src/total.js'),'utf8')));
  assert.deepEqual(errors,[]);
});
