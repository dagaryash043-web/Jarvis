import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {ProjectFiles,projectRequest} from '../server/project-files.js';
import {patchRequest,applyHunks} from '../server/unified-patch.js';
import {codeQuestion,codeScan} from '../server/code-question.js';
import {navigationRequest,navigationScan} from '../server/code-navigation.js';
import {prepareCommand} from '../server/project-tests.js';
import {commandExcerpt,commandLog,outputPlan} from '../server/command-output.js';
import {startServer} from '../server/index.js';

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-project-'));
  const cleanup={};
  t.after(async()=>{
    await cleanup.close?.();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  const dataDir=path.join(root,'data');
  const write=(name,body)=>fs.writeFile(path.join(root,name),body);
  const read=name=>fs.readFile(path.join(root,name),'utf8');
  await fs.mkdir(path.join(root,'src'));
  await fs.mkdir(dataDir);
  await write('src/a.js','export const count=2;\r\nexport const unit="pen";\r\n');
  await write('src/b.js','export const n=3;\n');
  await write('.env','very private');
  await write('secrets.json','very private');
  await write('data/settings.json','{}');
  let trusted=false,confirmations=[];
  const projects=new ProjectFiles(dataDir,async display=>{confirmations.push(display);return trusted});
  const {id}=await projects.attach(root);
  const session=projects.session(id);
  const options={reads:new Map(),signal:new AbortController().signal,recheck:async()=>{}};
  const plan=(name,args={},direct=false)=>projects.plan(session,'project_'+name,args,{...options,direct});
  const run=async(name,args,direct)=>(await plan(name,args,direct)).run();
  const patch=(changes,direct)=>plan('patch',{changes_json:JSON.stringify(changes)},direct);
  return {root,cleanup,write,read,run,plan,projects,id,patch,options,dataDir,confirmations,trust:()=>{trusted=true}};
}

const edits=[
  {path:'src/a.js',find:'count=2;',replacement:'count=4;\nexport const size=3;'},
  {path:'src/b.js',find:'n=3',replacement:'n=6'},
  {path:'src/new.js',find:'',replacement:'export const newFile=true;'}
];

test('decoded edit arrays keep the same access, size, preview and stale-file checks',async t=>{
  const f=await fixture(t);
  const plan=changes_json=>f.plan('patch',{changes_json});
  await assert.rejects(plan([edits[0]]),/Read the file/);
  await assert.rejects(plan(Array(13).fill(edits[0])),/1–12/);
  await assert.rejects(plan([{...edits[0],replacement:'x'.repeat(80000)}]),/1–12/);
  await assert.rejects(plan([{path:'../escape.js',find:'',replacement:'x'}]));
  await f.run('read',{path:'src/a.js'});
  const pending=await plan([edits[0]]);
  assert.match(await f.read('src/a.js'),/count=2/);
  await f.write('src/a.js','changed after preview');
  await assert.rejects(pending.run());
  assert.equal(await f.read('src/a.js'),'changed after preview');
  await f.run('read',{path:'src/b.js'});
  await (await plan([edits[1]])).run();
  assert.equal(await f.read('src/b.js'),'export const n=6;\n');
});

test('patch export combines the selected history and Git reconstructs exact saved files',async t=>{
  const f=await fixture(t);
  const original=await f.read('src/a.js');
  const added='src/標題 draft.txt';
  const create={path:added,find:'',replacement:'first\r\nlast  '};
  await (await f.patch([edits[0],create,edits[2]],true)).run();
  const first=f.projects.latestEdit(f.id);
  await (await f.patch([
    {path:'src/a.js',find:'count=4',replacement:'count=29'},
    {path:'src/new.js',find:'true',replacement:'false'}
  ],true)).run();
  const last=f.projects.latestEdit(f.id);
  const selected=last.choices[1].id;
  await assert.rejects(f.projects.exportPatch(f.id,first.id),/history changed/);
  await assert.rejects(f.projects.exportPatch(f.id,undefined),/history changed/);
  const latest=await f.projects.exportPatch(f.id,last.id);
  assert.equal(latest.count,2);
  assert.match(latest.patch,/count=4/);
  const paths=['src/a.js',added,'src/new.js'];
  const saved=await Promise.all(paths.map(f.read));
  await f.write('src/a.js','external private data');
  const {patch,count}=await f.projects.exportPatch(f.id,selected);
  assert.equal(count,3);
  assert.match(patch,/count=29/);
  assert.match(patch,/\\ No newline at end of file/);
  assert.doesNotMatch(patch,/external private|count=4|newFile=true|jarvis-project-/);
  assert.equal(await f.read('src/a.js'),'external private data');
  assert.deepEqual(f.projects.latestEdit(f.id),last);
  const replay=await fixture(t);
  const imported=patchRequest('/patch\n'+patch);
  await replay.run('patch',imported.args,true);
  assert.deepEqual(await Promise.all(paths.map(replay.read)),saved);
  await replay.run('undo',{},true);
  assert.equal(await replay.read('src/a.js'),original);
  await assert.rejects(replay.read(added),{code:'ENOENT'});
  const copy=path.join(f.root,'clean');
  await fs.mkdir(path.join(copy,'src'),{recursive:true});
  await fs.writeFile(path.join(copy,'src/a.js'),original);
  const applied=spawnSync('git',['-c','core.autocrlf=false','apply','--whitespace=nowarn','-'],
    {input:patch,cwd:copy,encoding:'utf8',windowsHide:true});
  if(applied.error?.code==='ENOENT')return t.diagnostic('Git unavailable for independent replay');
  assert.equal(applied.status,0,applied.stderr);
  for(const [i,name] of paths.entries())assert.equal(await fs.readFile(path.join(copy,name),'utf8'),saved[i]);
});

test('patch export rejects conflicts, disconnected folders and empty net changes',async t=>{
  const f=await fixture(t);
  const change=async (find,replacement)=>(await f.patch([{path:'src/b.js',find,replacement}],true)).run();
  const all=()=>f.projects.latestEdit(f.id).choices.at(-1).id;
  await change('n=3','n=4');
  await change('n=4','n=3');
  await assert.rejects(f.projects.exportPatch(f.id,all()),/cancel each other/);
  await f.write('src/b.js','const n=8;\n');
  await change('n=8','n=9');
  const id=all();
  await assert.rejects(f.projects.exportPatch(f.id,id),/outside Jarvis/);
  f.projects.detach(f.id);
  await assert.rejects(f.projects.exportPatch(f.id,id),/Choose the code folder/);
});

const repeated='first\r\nrepeat\r\nmiddle\r\nrepeat\r\nlast';
const multiDiff=[
  '/patch','diff --git a/src/a.js b/src/a.js','index 00aa..bb55 100644',
  '--- a/src/a.js','+++ b/src/a.js','@@ -1,2 +1,3 @@ first',' first','+inserted',' repeat',
  '@@ -4,2 +5,2 @@','-repeat','+changed',' last','\\ No newline at end of file',
  'diff --git a/sub/info.txt b/sub/info.txt','new file mode 100644','index 0000000..fa54812',
  '--- /dev/null','+++ b/sub/info.txt','@@ -0,0 +1,2 @@','+record','+trailing  ','\\ No newline at end of file'
].join('\r\n');

test('unified patch handles repeated lines, multiple hunks, CRLF, an added file, verification and a single undo',async t=>{
  const {root,write,read,run,plan,projects,id}=await fixture(t);
  await write('src/a.js',repeated);
  const {args}=patchRequest(multiDiff);
  const pending=await plan('patch',args,true);
  assert.match(pending.display.changes,/Edit src\/a.js[\s\S]*@@ -4,2 \+5,2 @@[\s\S]*Create sub\/info.txt/);
  assert.equal(await read('src/a.js'),repeated);
  await assert.rejects(fs.stat(path.join(root,'sub')),{code:'ENOENT'});
  assert.match((await pending.run()).summary,/verified 2 file/);
  assert.equal(await read('src/a.js'),'first\r\ninserted\r\nrepeat\r\nmiddle\r\nchanged\r\nlast');
  assert.equal(await read('sub/info.txt'),'record\ntrailing  ');
  assert.equal(projects.latestEdit(id).files,2);
  await run('undo',{},true);
  assert.equal(await read('src/a.js'),repeated);
  await assert.rejects(fs.stat(path.join(root,'sub')),{code:'ENOENT'});
});

test('unified patch decodes Git UTF-8 paths while rejecting hidden separators and invalid bytes',async t=>{
  const {root,read,run,projects,id}=await fixture(t);
  const diff=part=>['/patch','diff --git "a/src/'+part+'.txt" "b/src/'+part+'.txt"',
    'new file mode 100644','--- /dev/null','+++ "b/src/'+part+'.txt"','@@ -0,0 +1 @@','+ready',''].join('\n');
  for(const name of ['\\056\\056\\057file','\\377','\\300\\257','\\342\\200\\256','bad"quote','\\t']){
    assert.throws(()=>patchRequest(diff(name)),{status:400});
  }
  assert.equal(projects.latestEdit(id),null);
  const parsed=patchRequest(diff('caf\\303\\251 notes'));
  await run('patch',parsed.args,true);
  assert.equal(await read('src/café notes.txt'),'ready\n');
  const git=spawnSync('git',['-c','core.quotePath=true','-c','core.autocrlf=false','diff',
    '--no-index','--no-ext-diff','--no-textconv','--','/dev/null','src/café notes.txt'],
    {cwd:root,encoding:'utf8',windowsHide:true});
  if(git.error?.code==='ENOENT')return t.diagnostic('Git unavailable for independent export');
  assert.equal(git.status,1,git.stderr);
  assert.deepEqual(patchRequest('/patch\n'+git.stdout),parsed);
});

test('unified patch rejects invalid or unsafe diffs before any file is changed',async t=>{
  const {write,read,plan,projects,id}=await fixture(t);
  await write('src/a.js',repeated);
  const check=async message=>plan('patch',patchRequest(message).args,true);
  for(const message of [
    '/patch',multiDiff.replace('-repeat','-wrong'),multiDiff.replace('\n first','\n stale'),
    multiDiff.replace('+5,2','+4,2'),multiDiff.replace('-4,2','-1,2'),
    multiDiff.replace('-4,2','-4,5'),multiDiff.replace(' last',' last\n+extra'),
    multiDiff.replace('+++ b/src/a.js','+++ b/src/b.js'),multiDiff.replace('+++ b/src/a.js','+++ /dev/null'),
    multiDiff.replace('100644','120000'),multiDiff.replaceAll('sub/info.txt','../bad.txt'),
    multiDiff.replaceAll('sub/info.txt','secrets.json'),multiDiff.replace('changed','\u202echanged'),
    multiDiff+'\nnew mode 100755',multiDiff+'\n'+multiDiff.slice(8),
    '/patch\n--- src/a.js\n+++ src/a.js\n@@ -2,0 +3 @@\n+unanchored'
  ])await assert.rejects(check(message),{status:400},message);
  assert.equal(await read('src/a.js'),repeated);
  assert.equal(projects.latestEdit(id),null);
  assert.throws(()=>applyHunks('first\nlast','@@ -2 +2 @@\n-last\n+new','x.txt'),/does not match/);
  assert.equal(applyHunks('-- old\nok\n','@@ -1 +1 @@\n--- old\n+++ new','x.txt'),'++ new\nok\n');
  assert.equal(applyHunks('a\r\nb\nc\n','@@ -1,3 +1,2 @@\n a\n-b\n c','x.txt'),'a\r\nc\n');
  assert.equal(applyHunks('x\nx\n','@@ -2 +2 @@\n-x\n+y  ','x.txt'),'x\ny  \n');
});

test('model hunk edits require a fresh read and stale approvals never create a partial batch',async t=>{
  const {root,write,read,run,patch,projects,id}=await fixture(t);
  await write('src/a.js',repeated);
  const items=JSON.parse(patchRequest(multiDiff).args.changes_json);
  await assert.rejects(patch(items),/Read the file/);
  await run('read',{path:'src/a.js'});
  const pending=await patch(items);
  await write('src/a.js','external\r\n'+repeated);
  await assert.rejects(patch(items),/changed/);
  await assert.rejects(pending.run(),/changed/);
  assert.equal(await read('src/a.js'),'external\r\n'+repeated);
  await assert.rejects(fs.stat(path.join(root,'sub')),{code:'ENOENT'});
  assert.equal(projects.latestEdit(id),null);
  await write('src/a.js',repeated);
  await run('read',{path:'src/a.js'});
  await assert.rejects(patch([...items,edits[0]]),/Group/);
  await assert.rejects(patch([{...items[0],find:'',replacement:'overlap'}]),/either/);
  await (await patch(items)).run();
  assert.match(await read('src/a.js'),/changed/);
});

test('folder grant restricts traversal, credentials, aliases, Jarvis data and stale requests',async t=>{
  const {root,projects,run,plan,id}=await fixture(t);
  assert.throws(()=>projects.session(root),/folder/);
  await assert.rejects(projects.attach(path.join(root,'data')),/directory/);
  await fs.link(path.join(root,'src/a.js'),path.join(root,'linked.js'));
  for (const file of ['../other.js','src/../../settings.json','.env','secrets.json','data/settings.json','src/a.js:bad.js','linked.js','C:\\escape.js','/path.js','src/aux.js']){
    await assert.rejects(run('read',{path:file}));
  }
  await fs.unlink(path.join(root,'linked.js'));
  await fs.symlink(path.join(root,'data'),path.join(root,'outside'),'junction');
  await assert.rejects(run('read',{path:'outside/settings.json'}));
  assert.deepEqual((await run('list')).text.split('\n'),['src/a.js','src/b.js']);
  assert.match((await run('search',{query:'COUNT'})).text,/src\/a.js:1/);
  const pending=await plan('read',{path:'src/a.js'});
  projects.detach(id);
  await assert.rejects(pending.run(),/folder/);
});

test('output folders open by name and stay out of general listings',async t=>{
  const {run,write}=await fixture(t);
  const save=(file,replacement)=>run('patch',{changes_json:JSON.stringify([{path:file,find:'',replacement}])});
  await save('out/quotes.json','{"count":3}\n');
  await save('packages/site/dist/app.js','const count=1;\n');
  await write('build.js','export const count=2;');
  assert.match((await run('read',{path:'out/quotes.json'})).text,/"count":3/);
  assert.match((await run('read',{path:'build.js'})).text,/count=2/);
  const all=(await run('list')).text;
  assert.deepEqual(all.split('\n').slice(0,3),['build.js','src/a.js','src/b.js']);
  assert.match(all,/Not included: out, packages\/site\/dist\. Set directory/);
  assert.doesNotMatch((await run('search',{query:'count'})).text,/quotes\.json|app\.js/);
  assert.equal((await run('list',{directory:'out'})).text,'out/quotes.json');
  assert.match((await run('search',{query:'count',directory:'packages/site/dist'})).text,/dist\/app\.js:1/);
});

test('data and log files can be listed, searched, read and edited',async t=>{
  const {run,write}=await fixture(t);
  await write('sales.csv','region,total\nnorth,12\n');
  await write('events.jsonl','{"id":1}\n{"id":2}\n');
  await write('app.log','10:00 ERROR pool empty\n');
  await write('photo.png','not text');
  const names=(await run('list')).text.split('\n');
  assert.deepEqual(names.slice(0,3),['app.log','events.jsonl','sales.csv']);
  assert.ok(!names.includes('photo.png'));
  assert.match((await run('search',{query:'pool empty'})).text,/app\.log:1/);
  assert.match((await run('read',{path:'events.jsonl'})).text,/"id":2/);
  await run('read',{path:'sales.csv'});
  await run('patch',{changes_json:JSON.stringify([{path:'sales.csv',find:'north,12',replacement:'north,15'}])});
  assert.match((await run('read',{path:'sales.csv'})).text,/north,15/);
});

test('a refused path explains the reason and private names stay closed',async t=>{
  const {run,write}=await fixture(t);
  await write('credentials.csv','user,key');
  for(const [file,reason] of [['../a.js',/Stay inside/],['C:/a.js',/relative to the project/],['/a.js',/relative to the project/],['.env',/Hidden files/],['src/.git/a.js',/Hidden files/],
    ['credentials.csv',/hold credentials/],['secrets/a.js',/hold credentials/],['node_modules/a.js',/dependencies/],['target/a.js',/dependencies/],['photo.png',/file type/],['a<b.js',/simple file/]])
    await assert.rejects(run('read',{path:file}),reason,file);
  assert.doesNotMatch((await run('list')).text,/credentials/);
  await assert.rejects(run('patch',{changes_json:JSON.stringify([{path:'tokens.csv',find:'',replacement:'x'}])}),/hold credentials/);
});

test('project search follows pages past noisy files without clipping the model cursor',async t=>{
  const {run,plan,write,projects,id}=await fixture(t);
  const noisy=Array.from({length:254},(_,i)=>'match '+i+' '+'.'.repeat(200)).join('\n');
  await write('src/a.js',noisy);
  await write('src/b.js','MATCH final');
  await write('outside.js','match outside');
  const {args}=projectRequest('Find "match" in project folder src');
  assert.deepEqual(args,{query:'match',directory:'src'});
  const rows=[];
  let cursor,first;
  do {
    const result=await run('search',{...args,cursor});
    assert.ok(result.text.length<=6000);
    const lines=result.text.split('\n');
    cursor=lines.at(-1).match(/cursor "([^"]+)"/)?.[1];
    if(cursor) lines.pop();
    first??=cursor;
    rows.push(...lines);
    assert.ok(rows.length<=255);
  } while(cursor);
  assert.equal(rows.length,255);
  rows.slice(0,-1).forEach((row,i)=>assert.ok(row.startsWith('src/a.js:'+(i+1)+'  match '+i+' ')));
  assert.match(rows.at(-1),/src\/b.js:1  MATCH final/);
  await assert.rejects(plan('search',{query:'different',cursor:first}),/changed/);
  await assert.rejects(plan('search',{...args,directory:'',cursor:first}),/changed/);
  await assert.rejects(plan('list',{cursor:first}),/expired/);
  const pending=await plan('search',{...args,cursor:first});
  await write('src/a.js','changed by user');
  await assert.rejects(pending.run(),/source changed/);
  projects.detach(id);
  await assert.rejects(run('search',{...args,cursor:first}),/folder/);
});

test('source listing and long-line continuation stay inside the folder and preserve text',async t=>{
  const {run,write,plan}=await fixture(t);
  for (const directory of ['..','src/../src','/','data','node_modules','src/.git','C:\\Windows'])
    await assert.rejects(plan('list',{directory}));
  assert.deepEqual(projectRequest('List project files in src'),{name:'project_list',args:{directory:'src'}});
  for (let i=0;i<62;i++) await write('src/'+i+'x'.repeat(96)+'.js','abc');
  const result=await run('list',{directory:'src'},true);
  assert.ok(result.artifact.sourcePage);
  const next=projectRequest('More project results '+result.artifact.sourcePage);
  const second=await run('list',next.args,true);
  const files=(result.text+'\n'+second.text).split('\n');
  assert.equal(files.length,64);
  assert.equal(new Set(files).size,64);
  const original='a'.repeat(5596)+'🌻'+'b'.repeat(8000);
  await write('src/a.js',original+'\nlast');
  let column=1,joined='';
  do {
    const {args}=projectRequest('Read project file src/a.js from line 1 column '+column);
    const page=await run('read',args);
    assert.ok(page.text.length<=6000);
    joined+=page.text.split('\n')[0].split('  ')[1];
    column=Number(page.text.match(/Continue at line 1 column (\d+)/)?.[1]);
    if (column) assert.equal(column,joined.length+1);
  } while(column);
  assert.equal(joined,original);
  await assert.rejects(run('read',{path:'src/a.js',line:2,column:7}),/Column/);
});

test('navigation separates definitions from shorthand references and keeps the earliest call positions',()=>{
  const source=[
    'function chooseModelOption(){}',
    'const shared={chooseModelOption};',
    'function createActions(){return {"open-settings":()=>shared.chooseModelOption()}}',
    '// chooseModelOption()',
    ...Array(60).fill('chooseModelOption();')
  ].join('\n');
  const search=command=>{
    const scan=navigationScan(navigationRequest(command));
    scan.add('model.js',source);
    return scan.finish({count:1,skipped:0});
  };
  assert.deepEqual(search('/definition chooseModelOption').chosen.map(h=>h.line),[1]);
  const {chosen,summary}=search('/calls chooseModelOption');
  assert.match(summary,/61 calls by name.*Showing the first 40/);
  assert.equal(chosen.length,40);
  assert.equal(chosen[0].line,3);
  assert.equal(chosen[0].owner,'createActions');
  assert.equal(chosen.at(-1).line,43);
});

test('code questions rank symbol calls, definitions and explicitly requested tests ahead of partial matches',()=>{
  function rank(question){
    const scan=codeScan(codeQuestion('/code '+question));
    scan.add('README.md','Example: chooseModelOption(model)');
    scan.add('mock.test.js','test("option",()=>chooseModelOption(model))');
    scan.add('choice.js','const chooseOption=true;');
    scan.add('app.js','export function chooseModelOption(model) {}');
    scan.add('toolbar.js','handleClick(){\n  ui.chooseModelOption(model);\n}');
    return scan.finish({count:5,skipped:0,partial:false}).chosen.map(hit=>hit.file);
  }
  const calls=rank('Where is chooseModelOption called?');
  assert.equal(calls[0],'toolbar.js');
  assert.ok(!calls.includes('choice.js'));
  assert.equal(rank('Where is chooseModelOption defined?')[0],'app.js');
  assert.equal(rank('Which test calls chooseModelOption?')[0],'mock.test.js');
  assert.equal(rank('Where is chooseModelOption in the README?')[0],'README.md');
});

test('read-before-edit, multiline patch, batch undo and external changes keep the original data safe',async t=>{
  const {read,run,write,patch,root}=await fixture(t);
  await assert.rejects(patch(edits),/Read/);
  for(const {path} of edits.slice(0,2))await run('read',{path});
  const original=await read('src/a.js');
  await assert.rejects(patch([
    {path:'src/a.js',find:'count=2',replacement:'count=9'},
    {path:'src/a.js',find:'count=9',replacement:'count=2'}
  ]),/cancel each other/);
  const before=await patch(edits);
  assert.match(before.display.changes,/count=4/);
  await write('src/b.js','modified outside Jarvis');
  await assert.rejects(before.run(),/changed/);
  assert.equal(await read('src/a.js'),original);
  await write('src/b.js','export const n=3;\n');
  await (await patch(edits,true)).run();
  assert.match(await read('src/a.js'),/count=4;\r\nexport const size=3;/);
  assert.match(await read('src/b.js'),/n=6/);
  assert.match(await read('src/new.js'),/newFile/);
  await run('undo',{},true);
  assert.equal(await read('src/a.js'),original);
  await assert.rejects(read('src/new.js'),{code:'ENOENT'});
  await assert.rejects(run('undo',{},true),/No reversible/);
  await (await patch(edits,true)).run();
  const revised=await read('src/a.js');
  await write('src/b.js','editor revision');
  await assert.rejects(run('undo',{},true),/changed/);
  assert.equal(await read('src/b.js'),'editor revision');
  assert.equal(await read('src/a.js'),revised);
  assert.equal((await fs.readdir(path.join(root,'src'))).length,3);
});

test('reviewing a range restores overlapping edits and leaves earlier work intact',async t=>{
  const {projects,id,patch,read,options,write,run}=await fixture(t);
  const folder=projects.session(id);
  const change=async items=>(await patch(items,true)).run();
  await change([edits[1]]);
  const size=folder.historySize;
  const original=await read('src/a.js');
  await change([edits[0],{path:'src/sub/new.js',find:'',replacement:'one'}]);
  await change([{path:'src/a.js',find:'count=4',replacement:'count=9'},
    {path:'src/sub/new.js',find:'one',replacement:'two'}]);
  const editId=projects.latestEdit(id).choices[1].id;
  const review=projects.latestEdit(id,editId);
  assert.equal(review.files,2);
  assert.equal(review.selected,2);
  assert.match(review.preview,/count=4[\s\S]*count=9/);
  const plan=await projects.plan(folder,'project_undo',{},{...options,direct:true,editId});
  assert.match(plan.display.changes,/Undo 2 consecutive edits/);
  assert.match(plan.display.changes,/Remove newly created file src\/sub\/new.js/);
  await write('src/sub/other.js','personal');
  await plan.run();
  assert.equal(await read('src/a.js'),original);
  assert.equal(await read('src/sub/other.js'),'personal');
  await assert.rejects(read('src/sub/new.js'),{code:'ENOENT'});
  assert.equal(folder.historySize,size);
  assert.equal(projects.latestEdit(id).count,1);
  assert.equal(projects.hasReview(id,editId),false);
  assert.match(await read('src/b.js'),/n=6/);
  await run('undo',{},true);
  assert.equal(folder.historySize,0);
});

test('combined undo rejects outside changes between edits and a stale review',async t=>{
  const {projects,id,patch,read,options,write}=await fixture(t);
  const folder=projects.session(id);
  await (await patch([edits[0]],true)).run();
  await write('src/a.js','personal count=4');
  await (await patch([{path:'src/a.js',find:'count=4',replacement:'count=5'}],true)).run();
  const editId=projects.latestEdit(id).choices[1].id;
  assert.match(projects.latestEdit(id,editId).conflict,/outside Jarvis/);
  const undo=()=>projects.plan(folder,'project_undo',{},{...options,editId,direct:true});
  await assert.rejects(undo(),/outside Jarvis/);
  await (await patch([edits[1]],true)).run();
  await assert.rejects(undo(),/latest edit changed/);
  assert.equal(await read('src/a.js'),'personal count=5');
  assert.equal(projects.latestEdit(id).count,3);
});

test('failed combined undo restores removed files and retains the review for retry',async t=>{
  const {projects,id,patch,read,options}=await fixture(t);
  await (await patch([edits[2]],true)).run();
  await (await patch([edits[1]],true)).run();
  const editId=projects.latestEdit(id).choices[1].id;
  const undo=await projects.plan(projects.session(id),'project_undo',{},{...options,editId,direct:true});
  const replace=projects.replace.bind(projects);
  projects.replace=(folder,change)=>{
    if(change.name==='src/b.js')throw Error('locked');
    return replace(folder,change);
  };
  await assert.rejects(undo.run(),/permissions/);
  assert.match(await read('src/new.js'),/newFile/);
  assert.match(await read('src/b.js'),/n=6/);
  assert.equal(projects.latestEdit(id,editId).count,2);
  projects.replace=replace;
  await undo.run();
  assert.equal(projects.latestEdit(id),null);
});

test('failed mid-batch write restores previous verified file',async t=>{
  const {projects,patch,read}=await fixture(t);
  const replace=projects.replace.bind(projects);
  projects.replace=(folder,change)=>{
    if(change.name==='src/b.js')throw Error('locked');
    return replace(folder,change);
  };
  const initial=await read('src/a.js');
  await assert.rejects((await patch(edits,true)).run(),/permissions/);
  assert.equal(await read('src/a.js'),initial);
});

test('nested project creation previews each directory once and supports successive guarded undo',async t=>{
  const {root,read,run,patch,plan,write}=await fixture(t);
  const newFiles=['client/src/index.js','client/src/page.js','client/test/cases.js'].map(path=>({
    path,find:'',replacement:'const count=1;'
  }));
  const first=await patch(newFiles);
  assert.deepEqual(first.display.changes.split('\n').filter(line=>line.startsWith('Create folder ')),
    ['Create folder client','Create folder client/src','Create folder client/test']);
  const client=path.join(root,'client');
  await assert.rejects(fs.stat(client),{code:'ENOENT'});
  await first.run();
  for (const file of newFiles) assert.equal(await read(file.path),file.replacement);
  const oldUndo=await plan('undo',{},true);
  await (await patch([{path:newFiles[0].path,find:'count=1',replacement:'count=2'}],true)).run();
  await assert.rejects(oldUndo.run(),/most recent edit changed/);
  assert.match(await read(newFiles[0].path),/count=2/);
  await run('undo',{},true);
  assert.match(await read(newFiles[0].path),/count=1/);
  await write('client/test/unrelated.txt','saved by another app');
  assert.match((await run('undo',{},true)).summary,/Kept 2 folder/);
  await assert.rejects(fs.stat(path.join(client,'src')),{code:'ENOENT'});
  for (const file of newFiles) await assert.rejects(read(file.path),{code:'ENOENT'});
  assert.equal(await read('client/test/unrelated.txt'),'saved by another app');
  await assert.rejects(run('undo',{},true),/No reversible/);
});

test('folder creation rejects changed paths and links, and undoes only empty directories it owns',async t=>{
  const {root,read,write,run,patch,projects}=await fixture(t);
  const proposed=[{path:'src/new/team/index.js',find:'',replacement:'const ok=true;'}];
  const initial=await patch(proposed);
  const dir=path.join(root,'src','new');
  await fs.mkdir(dir);
  await assert.rejects(initial.run(),/directory changed/);
  await fs.symlink(path.join(root,'data'),path.join(dir,'linked'),'junction');
  for(const path of ['src/new/linked/a/b.js','data/new/a.js','src/../demo/file.js','src/hidden/.config/index.js']) {
    await assert.rejects(patch([{...proposed[0],path}]));
  }
  await (await patch(proposed)).run();
  const team=path.join(dir,'team');
  await fs.rename(team,path.join(dir,'original'));
  await fs.mkdir(team);
  await write(proposed[0].path,proposed[0].replacement);
  await assert.rejects(run('undo',{},true),/directory.*changed/i);
  assert.equal(await read(proposed[0].path),proposed[0].replacement);
  const replace=projects.replace.bind(projects);
  projects.replace=(folder,change)=>{
    if(change.name==='src/b.js')throw Error('locked');
    return replace(folder,change);
  };
  const next=await patch([{...proposed[0],path:'src/new/features/api/index.js'},edits[1]],true);
  await assert.rejects(next.run(),/permissions/);
  await assert.rejects(fs.stat(path.join(dir,'features')),{code:'ENOENT'});
  assert.equal(await read('src/new/original/index.js'),proposed[0].replacement);
  assert.ok((await fs.stat(dir)).isDirectory());
});

test('test runner requires separate trust, rechecks package scripts, captures pass and fail exit codes',async t=>{
  const {write,run,plan,trust,confirmations}=await fixture(t);
  await write('package.json',JSON.stringify({scripts:{test:'node --test'}}));
  await write('example.test.cjs','const test=require("node:test");test("synthetic test",()=>{});');
  assert.equal((await run('test')).skipped,true);
  assert.equal(confirmations[0].command,'npm test');
  const pending=await plan('test');
  trust();
  await write('package.json','{}');
  await assert.rejects(pending.run(),/changed/);
  const pass=await run('test');
  assert.equal(pass.failed,false,pass.text);
  assert.match(pass.text,/synthetic test/);
  await write('package.json',JSON.stringify({scripts:{test:'node --test'}}));
  await write('example.test.cjs','const test=require("node:test");test("synthetic fail",()=>{throw Error("expected")});');
  const fail=await run('test');
  assert.equal(fail.failed,true,fail.text);
  assert.match(fail.text,/synthetic fail/);
  assert.match(fail.summary,/exit code 1/);
});

test('project edits can follow more than 24 file reads and still reject stale versions',async t=>{
  const {run,write,patch,options}=await fixture(t);
  for(let i=0;i<32;i++){
    const path='src/file'+i+'.txt';
    await write(path,'unchanged');
    await run('read',{path});
  }
  assert.equal(options.reads.size,32);
  const edits=[{path:'src/file0.txt',find:'unchanged',replacement:'updated'}];
  await write(edits[0].path,'unchanged but modified outside');
  await assert.rejects(patch(edits),/changed/i);
  await run('read',{path:edits[0].path});
  assert.match((await (await patch(edits)).run()).summary,/verified/);
});

test('an edit or command keeps read files usable until something really changes them',async t=>{
  const {run,write,patch,trust,options}=await fixture(t);
  await run('read',{path:'src/a.js'});
  await write('src/n.js','let n=1;');
  await run('read',{path:'src/n.js'});
  const edit=async(find,replacement)=>(await patch([{path:'src/n.js',find,replacement}])).run();
  await edit('n=1','n=2');
  // No second read is needed after its own edit, or for another file.
  await edit('n=2','n=3');
  trust();
  await write('touch.cjs','require("fs").writeFileSync("src/n.js","let n=9;")');
  await run('run',{program:'node',args:['touch.cjs']});
  await assert.rejects(edit('n=3','n=4'),/file changed/i);
  assert.equal(options.reads.has('src/a.js'),true);
  await run('read',{path:'src/n.js'});
  await edit('n=9','n=10');
  assert.match((await run('read',{path:'src/n.js'})).text,/n=10/);
});

test('command parsing preserves literal arguments and blocks ambiguous input and project executables',async t=>{
  const {plan}=await fixture(t);
  assert.deepEqual(projectRequest('/run node "C:\\my code\\a.js" "" \'a & b\' "$HOME"'),{
    name:'project_run',args:{program:'node',args:['C:\\my code\\a.js','','a & b','$HOME']}
  });
  for(const command of ['/run','/run git status && node','/run npm "test','/run a\nb','/run npm > t']) {
    assert.ok(projectRequest(command).reply,command);
  }
  for(const arg of [{program:'./node'},{program:'../node'},{program:'node',args:'--test'},
    {program:'node',args:[false]},{program:'node',args:['a\u202eb']},{program:'node',args:['line\nbreak']}]){
    await assert.rejects(plan('run',arg));
  }
});

test('project commands stream text safely, preserve exit status and limit large logs',async t=>{
  const {options,write,run,trust,confirmations}=await fixture(t);
  const events=[];
  options.onOutput=event=>events.push(event);
  const input={program:'node',args:['sample.cjs','a b','x|y']};
  await write('sample.cjs','console.log(process.argv.slice(2).join(","));setTimeout(()=>{console.error("\\x1b[31merror\\x1b[0m");process.exitCode=7},400)');
  assert.ok((await run('run',input)).skipped);
  assert.equal(events.length,0);
  assert.equal(confirmations[0].command,'node sample.cjs "a b" "x|y"');
  assert.ok(path.isAbsolute(confirmations[0].executable));
  trust();
  await run('read',{path:'src/a.js'});
  const result=await run('run',input);
  assert.equal(options.reads.size,1);
  assert.ok(result.failed);
  assert.match(result.text,/exit code 7/);
  assert.ok(events.some(e=>e.status==='Running' && e.output.includes('a b,x|y')));
  assert.equal(events.at(-1).exitCode,7);
  assert.equal(result.artifact.terminal.output,'a b,x|y\nerror\n');
  await write('sample.cjs','console.log("x".repeat(90000));console.log("end");');
  const large=await run('run',input);
  assert.ok(large.artifact.terminal.output.length<64100);
  assert.match(large.text,/omitted/);
  assert.match(large.text,/end/);
  assert.equal(large.failed,false);
});

test('command logs preserve an early diagnostic and the final status under bounded output',async t=>{
  const {write,trust,run}=await fixture(t);
  await write('loud.cjs',[
    'console.log("before ".repeat(2500));',
    'console.log("\\x1b[31merror TS1234: unknown value\\x1b[0m");',
    'console.log("app.ts:70:5");',
    'console.log("after ".repeat(30000));',
    'console.log("final result");process.exitCode=1;'
  ].join('\n'));
  trust();
  const result=await run('run',{program:'node',args:['loud.cjs']});
  assert.ok(result.failed);
  const {output}=result.artifact.terminal;
  assert.ok(output.length<64100);
  assert.doesNotMatch(output,/\x1b/);
  for(const text of [output,result.text,commandExcerpt(output,1200)]){
    assert.match(text,/error TS1234: unknown value\napp\.ts:70:5/);
    assert.match(text,/omitted/);
    assert.match(text,/final result\s*$/);
  }
  const log=commandLog();
  log.write('a'.repeat(61999)+'\nTraceback (most recent');
  log.write(' call last):\n  File "example.py"\n'+'x'.repeat(80000));
  assert.match(commandExcerpt(log.output()),/Traceback \(most recent call last\):\n  File "example.py"/);
});

test('captured output supports literal search and paging, even on one very long line',()=>{
  const output='a'.repeat(6000)+' [*].(1) FIRST '+'b'.repeat(6500)+' [*].(1) LAST';
  const terminal={output,command:'node check.cjs',status:'Completed'};
  const read=args=>outputPlan(terminal,args).run().text;
  assert.match(read({}),/Continue with offset 4001/);
  assert.match(read({offset:4001}),/FIRST/);
  assert.match(read({query:'[*].(1) first'}),/Match at 6002/);
  assert.match(read({query:'[*].(1)',offset:6003}),/LAST/);
  assert.match(read({query:'a.*'}),/No match/);
  assert.throws(()=>outputPlan(terminal,{query:'q'.repeat(201)}),/phrase/);
  for(const offset of [0,-1,1.2,output.length+1])assert.throws(()=>read({offset}),/position/);
});

test('installed Python can run a script with spaces and a literal argument in the selected folder',async t=>{
  const {write,plan,trust}=await fixture(t);
  await write('src/compute total.py','import sys\nprint("Total", int(sys.argv[1]) * 7)\n');
  const command=projectRequest('/run python3 -I "src/compute total.py" 11');
  let request;
  try {request=await plan('run',command.args,true)}
  catch(error) {
    if (/Could not find python3/.test(error.message)) return t.skip('Python is not installed');
    throw error;
  }
  trust();
  const result=await request.run();
  assert.equal(result.failed,false,result.text);
  assert.equal(result.artifact.terminal.output.trim(),'Total 77');
});

test('Stop and command timeout terminate a real running program', {timeout:15000},async t=>{
  const {root,write}=await fixture(t);
  await write('wait.cjs','console.log("ready");setInterval(()=>{},1000)');
  const command=await prepareCommand(root,{program:'node',args:['wait.cjs']});
  const control=new AbortController();
  let latest;
  await assert.rejects(command.start(control.signal,event=>{
    latest=event;
    if (event.output.includes('ready')) control.abort();
  },5000),{name:'AbortError'});
  assert.equal(latest.status,'Stopped');
  const result=await command.start(new AbortController().signal,null,400);
  assert.ok(result.failed);
  assert.match(result.summary,/Timed out/);
});

async function stream(url,id,body,choice,key) {
  const post=(route,input)=>fetch(url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json',...(key&&{'X-Jarvis-Muse':key})},body:JSON.stringify(input),signal:AbortSignal.timeout(10000)});
  const response=await post('chat/'+id+'/stream',body);
  if(!response.ok)return {status:response.status};
  const actions=[],events=[];
  let buffer='',done,error;
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    const lines=(buffer+part).split('\n');buffer=lines.pop();
    for(const line of lines.filter(l=>l.startsWith('data: '))){
      const e=JSON.parse(line.slice(6));
      events.push(e);
      if(e.type==='approval'){
        actions.push(e.approval);
        const approved=await choice(e.approval);
        await post('tool-approvals/'+e.approval.id,{approved});
      }
      if(e.type==='error')error=e.error;
      if(e.type==='done')done=e.message;
    }
  }
  return {actions,done,error,events};
}

test('searching an approved command in chat respects permission, chat identity and follow-up expiry without rerunning',async t=>{
  const {root,dataDir,cleanup,write}=await fixture(t);
  await write('check.cjs','console.log("x".repeat(8000)+" NEEDLE: green "+"z".repeat(8000))');
  let launches=0;
  const {url,app,store,close,localModels}=await startServer({port:0,dataDir,confirmTests:async()=>{launches++;return true}});
  cleanup.close=close;
  const chat=await store.createChat(),second=await store.createChat();
  const {id:folderId}=await app.locals.projects.attach(root);
  const expectedModel={type:'gguf',id:'a'.repeat(16)};
  await store.updateSettings({activeModel:expectedModel,toolPolicy:'ask'});
  localModels.resolve=async()=>({name:'Muse-Glimmer.gguf',id:expectedModel.id});
  const ask=(id,message,allow=()=>true)=>stream(url,id,{message,folderId,expectedModel},allow);
  let inspect;
  localModels.streamChat=async opts=>{
    await inspect(opts);
    opts.onDelta('Checked the log');
  };
  const run=()=>ask(chat.id,'/run node check.cjs');
  const search=opts=>opts.executeTool('project_output',{query:'needle'},'log');
  const expired=async opts=>assert.rejects(search(opts),/No command output/);
  await run();
  inspect=expired;
  const other=await ask(second.id,'Explain the check output.');
  assert.equal(other.done?.content,'Checked the log',other.error);
  inspect=async opts=>{
    assert.ok(opts.tools.some(t=>t.function.name==='project_output'));
    assert.doesNotMatch(JSON.stringify(opts.messages),/NEEDLE/);
    assert.match((await search(opts)).text,/NEEDLE: green/);
  };
  const result=await ask(chat.id,'Diagnose that command.');
  assert.equal(result.done?.content,'Checked the log',result.error);
  assert.equal(result.actions[0].name,'project_output');
  assert.equal(result.actions[0].args.command,'node check.cjs');
  assert.doesNotMatch(JSON.stringify(result.actions),/green/);
  inspect=expired;
  assert.equal((await ask(chat.id,'Review it again.')).done?.content,'Checked the log');
  await run();
  inspect=async opts=>assert.ok((await search(opts)).skipped);
  assert.equal((await ask(chat.id,'Review it.',()=>false)).done?.steps[0].status,'skipped');
  await run();
  inspect=async opts=>assert.rejects(search(opts),/no longer available/);
  const revoked=await ask(chat.id,'Review it.',()=>{app.locals.projects.revokeCommands(folderId);return true});
  assert.equal(revoked.done?.steps[0].status,'failed');
  assert.equal(launches,3);
  inspect=async opts=>{
    await opts.executeTool('project_run',{program:'node',args:['check.cjs']},'cmd');
    assert.match((await search(opts)).text,/NEEDLE: green/);
  };
  const same=await ask(second.id,'Run the checker and explain the details.');
  assert.equal(same.done?.content,'Checked the log',same.error);
  assert.deepEqual(same.actions.map(a=>a.name),['project_run','project_output']);
  assert.equal(launches,4);
});

test('trusted commands are exclusive to this Muse session, expire on revocation and keep output local',async t=>{
  const {root,dataDir,cleanup,write}=await fixture(t);
  await write('check.cjs','console.log("output-from-local-check")');
  let prompts=0,accept;
  const {url,app,store,close,localModels}=await startServer({port:0,dataDir,confirmTests:async(display,options)=>{
    assert.equal(display.command,'node check.cjs');
    prompts++;
    return accept(options);
  }});
  cleanup.close=close;
  const chat=await store.createChat();
  const {id:folderId}=await app.locals.projects.attach(root);
  const id='a'.repeat(16);
  const expectedModel={type:'gguf',id};
  await store.updateSettings({activeModel:expectedModel});
  localModels.museSession=()=>id;
  localModels.resolve=async()=>({name:'Muse-Glimmer.gguf',id});
  let modelInput;
  localModels.streamChat=async({messages,onDelta})=>{modelInput=messages;onDelta('Reviewed')};
  const enable=async()=> (await (await fetch(url+'/api/muse-auto',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})})).json()).key;
  const key=await enable();
  assert.ok(key);
  const body={message:'/run node check.cjs',folderId,expectedModel};
  const run=token=>stream(url,chat.id,body,()=>true,token);
  accept=({allowSession})=>allowSession?'session':false;
  const first=await run(key);
  assert.equal(first.actions.length,0);
  assert.equal(first.done.privateTo,'local-command');
  assert.ok(first.events.some(e=>e.type==='command-trust' && e.folderId===folderId));
  assert.equal(first.done.artifacts[0].terminal.exitCode,0);
  assert.ok(!JSON.stringify(first.events).includes(key));
  assert.ok(!JSON.stringify(await store.getChat(chat.id)).includes(folderId));
  assert.equal(modelInput,undefined);
  assert.equal((await run(key)).done.artifacts[0].terminal.exitCode,0);
  assert.equal(prompts,1);
  await stream(url,chat.id,{...body,message:'Explain that output.'},()=>true,key);
  assert.match(JSON.stringify(modelInput),/output-from-local-check/);
  assert.equal((await run()).done.steps[0].status,'skipped');
  assert.equal(prompts,2);
  app.locals.projects.revokeCommands(folderId);
  await run(key);
  assert.equal(prompts,3);
  await store.setToolEnabled('project-files',false);
  await store.setToolEnabled('project-files',true);
  await run(key);
  assert.equal(prompts,4);
  const replacement=await enable();
  assert.equal((await run(key)).status,409);
  accept=async()=>{
    await store.updateSettings({toolPolicy:'ask'});
    return 'session';
  };
  assert.match((await run(replacement)).error,/permissions changed/i);
  assert.equal(prompts,5);
  assert.equal(app.locals.projects.session(folderId).commandTrust,null);
});

test('pasted unified patch keeps chat local, needs Code folders and respects denial before applying',async t=>{
  const {root,dataDir,write,read,cleanup}=await fixture(t);
  const {url,app,store,close,localModels}=await startServer({port:0,dataDir});
  cleanup.close=close;
  await write('src/a.js',repeated);
  const chat=await store.createChat();
  const {id:folderId}=await app.locals.projects.attach(root);
  const activeModel={type:'gguf',id:'b'.repeat(16)};
  await store.updateSettings({activeModel,toolPolicy:'off'});
  localModels.resolve=localModels.streamChat=()=>assert.fail('Patch must stay local');
  const body={message:multiDiff,folderId,expectedModel:activeModel};
  assert.match((await stream(url,chat.id,body)).done.content,/disabled/);
  await store.updateSettings({toolPolicy:'ask'});
  assert.equal((await stream(url,chat.id,{...body,files:[{name:'x.txt'}]})).status,400);
  assert.equal((await stream(url,chat.id,{...body,message:'/patch\nnot a diff'})).status,400);
  const denied=await stream(url,chat.id,body,()=>false);
  assert.match(denied.done.content,/skipped/);
  assert.equal(await read('src/a.js'),repeated);
  const allowed=await stream(url,chat.id,body,()=>true);
  assert.equal(allowed.actions.length,1);
  assert.equal(allowed.actions[0].name,'project_patch');
  assert.match(allowed.actions[0].args.changes,/@@ -4,2 \+5,2 @@/);
  assert.match(allowed.done.content,/verified 2 file/);
  assert.equal(await read('sub/info.txt'),'record\ntrailing  ');
  assert.ok((await store.getChat(chat.id)).messages.every(m=>m.privateTo==='local-command'));
});

test('direct project actions respect selected folder, original destination and revocation in chat',async t=>{
  const {root,dataDir,read,cleanup}=await fixture(t);
  const {url,app,store,close}=await startServer({port:0,dataDir});
  cleanup.close=close;
  const chat=await store.createChat();
  const {id:folderId}=await app.locals.projects.attach(root);
  const message='Replace "count=2" with "count=7" in project file src/a.js';
  assert.equal(projectRequest(message).name,'project_patch');
  const ask=choice=>stream(url,chat.id,{message,folderId},choice);
  assert.equal((await stream(url,chat.id,{message,folderId:root})).status,400);
  assert.match((await stream(url,chat.id,{message})).done.content,/folder/);
  const denied=await ask(()=>false);
  assert.match(denied.done.content,/skipped/);
  assert.match(await read('src/a.js'),/count=2/);
  const allowed=await ask(()=>true);
  assert.equal(allowed.done.privateTo,'local-command');
  assert.equal(allowed.actions.length,1);
  assert.match(allowed.actions[0].args.changes,/\+ count=7/);
  assert.match(await read('src/a.js'),/count=7/);
  const latest=app.locals.projects.latestEdit(folderId);
  assert.equal(latest.count,1);
  assert.match(latest.preview,/count=7/);
  assert.ok(!JSON.stringify(allowed.done).includes(latest.id));
  const stale=await stream(url,chat.id,{message:'Undo last project edit',folderId,editId:'expired'},()=>true);
  assert.equal(stale.status,409);
  assert.match(await read('src/a.js'),/count=7/);
  const undo=await stream(url,chat.id,{message:'Undo last project edit',folderId},async()=>{
    await store.setToolEnabled('project-files',false);
    return true;
  });
  assert.match(undo.error,/blocked/);
  assert.match(await read('src/a.js'),/count=7/);
});

test('model can inspect two files then request a single combined approved edit only in a selected folder',async t=>{
  const {root,dataDir,read,cleanup}=await fixture(t);
  const agent=async({tools,executeTool,onDelta})=>{
    if(!tools.some(t=>t.function.name==='project_patch')){onDelta('Unavailable');return}
    for (const item of edits.slice(0,2))await executeTool('project_read',{path:item.path},item.path);
    const saved=await executeTool('project_patch',{changes_json:JSON.stringify(edits)},'batch');
    onDelta(saved.summary);
  };
  const {url,app,store,close}=await startServer({port:0,dataDir,agent});
  cleanup.close=close;
  const chat=await store.createChat();
  const {id:folderId}=await app.locals.projects.attach(root);
  const expectedModel={type:'agent'};
  await store.updateSettings({activeModel:expectedModel});
  const body={message:'Please update the project',expectedModel};
  assert.equal((await stream(url,chat.id,body)).done.content,'Unavailable');
  const result=await stream(url,chat.id,{...body,folderId},()=>true);
  assert.deepEqual(result.actions.map(a=>a.name),['project_read','project_read','project_patch']);
  assert.match(result.done.content,/verified 3 file/);
  assert.match(await read('src/b.js'),/n=6/);
});
