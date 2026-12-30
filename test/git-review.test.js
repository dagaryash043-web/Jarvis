import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {ProjectFiles} from '../server/project-files.js';
import {checkFindings,readChanges,readFindings,reviewParts} from '../server/git-review.js';

const exec=promisify(execFile);
const numbered=count=>Array.from({length:count},(_,i)=>'line '+(i+1)).join('\n')+'\n';

async function repository(t,{init=true}={}) {
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-review-'))), root=path.join(tmp,'shop');
  // What uses the folder closes before it is removed.
  const closers=[];
  t.after(async()=>{for(const close of closers.reverse())await close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:100})});
  await fs.mkdir(root);
  const write=async(name,text,at=root)=>{const file=path.join(at,name);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text)};
  // Resolve the fixture's real Git outside the sample project. The project
  // deliberately contains dummy executables to test the production reader.
  const git=async(...args)=>(await exec('git',['-C',root,...args],{cwd:tmp,windowsHide:true})).stdout.trim();
  const commit=async message=>{await git('add','-A');await git('commit','-qm',message)};
  if(init) {
    await git('init','-q','-b','main');
    for(const [key,value] of [['user.name','Test'],['user.email','test@example.test'],['core.autocrlf','false'],['commit.gpgsign','false']])await git('config',key,value);
  }
  const projects=new ProjectFiles(path.join(tmp,'data'));
  closers.push(()=>projects.stopApps());
  const read=async(options,dir=root)=>{await projects.attach(dir);return readChanges(projects,projects.active,options)};
  return {tmp,root,write,git,commit,projects,read,closers};
}
const byPath=({files})=>Object.fromEntries(files.map(file=>[file.path,file]));
const changed=file=>file.hunks.flatMap(hunk=>hunk.lines.filter(line=>line[0]!==' '));

test('changes cover staged, unstaged, new, deleted and renamed files, with lines and counts',async t=>{
  const f=await repository(t);
  await f.write('src/a.js',numbered(60));
  // Before the first commit everything is new.
  let changes=await f.read();
  assert.match(changes.label,/nothing is committed yet/);
  assert.deepEqual([changes.files[0].kind,changes.added],['new',60]);
  await f.git('add','.');
  assert.equal((await f.read()).files[0].state,'Staged');
  await f.write('gone.js','one\ntwo\n');
  await f.write('old name.md',numbered(12));
  await f.write('both.js','a\n');
  await f.write('undone.js','same\n');
  await f.commit('first');
  assert.deepEqual((await f.read()).files,[]);
  await f.write('src/a.js',numbered(60).replace('line 30\n','changed\nmore\n').replace('line 58\n',''));
  await f.write('both.js','b\n');
  await f.write('undone.js','other\n');
  await f.git('mv','old name.md','new näme.md');
  await f.git('add','both.js','undone.js');
  await f.write('both.js','c\n');
  await f.write('undone.js','same\n');
  await fs.rm(path.join(f.root,'gone.js'));
  await f.write('src/new file.ts','\uFEFFfirst\r\nlast');
  await f.write('diff --git.md','--- a/x\n+++ b/x\n@@ -1 +1 @@\n');
  await f.write('empty.js','');
  changes=await f.read();
  const files=byPath(changes);
  assert.deepEqual(Object.fromEntries(Object.entries(files).map(([name,file])=>[name,[file.kind,file.state,file.added,file.removed]])),{
    'both.js':['changed','Staged and changed again',1,1],'diff --git.md':['new','New file',3,0],'empty.js':['new','New file',0,0],
    'gone.js':['deleted','Not staged',0,2],'new näme.md':['renamed','Staged',0,0],'src/a.js':['changed','Not staged',2,2],
    'src/new file.ts':['new','New file',2,0],'undone.js':['changed','Staged and changed again',0,0]});
  assert.deepEqual(changed(files['src/a.js']),['-line 30','+changed','+more','-line 58']);
  assert.deepEqual(changed(files['src/new file.ts']),['+first','+last']);
  assert.deepEqual(changed(files['diff --git.md']),['+--- a/x','++++ b/x','+@@ -1 +1 @@']);
  assert.equal(files['new näme.md'].from,'old name.md');
  assert.match(files['undone.js'].note,/staged version has changes/);
  assert.equal(changes.label,'Changes since the last commit');
});

test('a branch or commit is compared from where the work split off, and a name is never an option',async t=>{
  const f=await repository(t);
  await f.write('a.js','one\n');
  await f.commit('first');
  await f.git('checkout','-qb','feature/x');
  await f.write('a.js','one\ntwo\n');
  await f.commit('second');
  await f.git('checkout','-q','main');
  await f.write('theirs.js','later\n');
  await f.commit('on main');
  await f.git('checkout','-q','feature/x');
  await f.write('b.js','new\n');
  const main=await f.read({argument:'main'});
  assert.deepEqual(main.files.map(file=>[file.path,file.state]),[['a.js','Committed'],['b.js','New file']],'Later work on main is not a change here');
  assert.match(main.label,/^Compared with main, from where this work split off \([a-f0-9]{8}\)$/);
  assert.deepEqual((await f.read({argument:'HEAD~1'})).files.map(file=>file.path),['a.js','b.js']);
  assert.deepEqual((await f.read({argument:(await f.git('rev-parse','HEAD')).slice(0,9)})).files.map(file=>file.path),['b.js']);
  const output=path.join(f.tmp,'written');
  for(const bad of ['nope','--output='+output,'-O'+output,'main..HEAD',':/first','HEAD:a.js','main extra','@{u}'])
    await assert.rejects(f.read({argument:bad}),/No branch or commit named/,bad);
  await assert.rejects(fs.access(output));
  // A review takes a branch first, then what to look for.
  for(const [argument,label,focus] of [['main security','Compared with main','security'],['security','Changes since','security'],['--output=x','Changes since','--output=x']]) {
    const changes=await f.read({argument,focus:true});
    assert.ok(changes.label.startsWith(label));
    assert.equal(changes.focus,focus);
  }
});

test('hidden, credential, dependency, linked and binary files stay closed and pasted keys are hidden',async t=>{
  const f=await repository(t);
  await f.write('ok.js','const a=1;\n');
  await f.write('secrets.json','{"was":"TOPSECRET"}\n');
  await f.write('.env','A=TOPSECRET\n');
  await f.commit('first');
  await f.git('mv','secrets.json','settings.json');
  for(const name of ['.env','credentials.json','config/.npmrc','node_modules/x/index.js','data.bin','id_rsa'])await f.write(name,'TOPSECRET\n');
  await f.write('zero.js','a\0TOPSECRET');
  const outside=path.join(f.tmp,'outside');
  await f.write('private.js','TOPSECRET',outside);
  await fs.symlink(outside,path.join(f.root,'linked'),'junction');
  await fs.link(path.join(outside,'private.js'),path.join(f.root,'hard.js'));
  await f.write('ok.js','const key="sk-'+'a1'.repeat(20)+'";\n-----BEGIN PRIVATE KEY-----\nTOPSECRET\n-----END PRIVATE KEY-----\nlast\n');
  const changes=await f.read();
  assert.doesNotMatch(JSON.stringify(changes),/TOPSECRET|a1a1/);
  assert.deepEqual(changes.files.map(file=>file.path),['ok.js']);
  assert.deepEqual(changed(changes.files[0]).slice(1),['+const key="[hidden key]";','+[hidden key]','+[hidden key]','+[hidden key]','+last']);
  assert.ok(changes.closedCount>=8);
  assert.ok(changes.closed.every(item=>item.reason));
});

test('a folder inside a repository shows only itself, and an ignored one is not part of it',async t=>{
  const f=await repository(t);
  await f.write('outer.js','1\n');
  await f.write('app/in.js','1\n');
  await f.write('.gitignore','copies/\n');
  await f.commit('first');
  for(const name of ['outer.js','app/in.js','app/new.js','copies/x/a.js'])await f.write(name,'2\n');
  assert.deepEqual((await f.read({},path.join(f.root,'app'))).files.map(file=>[file.path,file.kind]),[['in.js','changed'],['new.js','new']]);
  const copy=await f.read({},path.join(f.root,'copies','x'));
  assert.match(copy.label,/no Git repository/);
});

test('settings of a hostile repository start nothing, reach nothing and show nothing else',{timeout:120000},async t=>{
  const f=await repository(t), marks=path.join(f.tmp,'marks'), outside=path.join(f.tmp,'outside');
  await fs.mkdir(marks);
  await f.write('private.js','OUTSIDE\n',outside);
  const mark=name=>'touch "'+path.join(marks,name).replaceAll('\\','/')+'"', ran=()=>fs.readdir(marks);
  const names=['evil','a=b.c'];
  await f.write('a.js','one\n');
  for(const [i,name] of names.entries())await f.write('f'+i+'.js','one\n');
  for(const name of ['hidden.js','plain.md','conv.md'])await f.write(name,'one\n');
  await f.commit('first');
  await f.write('.gitattributes','*.js diff=evil\nf0.js filter=evil\nf1.js filter=a=b.c\nconv.md diff=conv\nhidden.js -diff\n');
  const hooks=path.join(f.tmp,'hooks');
  await f.write('post-index-change','#!/bin/sh\n'+mark('hook')+'\n',hooks);
  await f.write('post-index-change','#!/bin/sh\n'+mark('own-hook')+'\n',path.join(f.root,'.git','hooks'));
  const set=(key,value)=>f.git('config',key,value);
  await set('core.fsmonitor',mark('fsmonitor')+' #');
  await set('core.hooksPath',hooks.replaceAll('\\','/'));
  await set('core.pager',mark('pager'));
  await set('diff.external',mark('external')+' #');
  await set('diff.evil.command',mark('driver')+' #');
  await set('diff.conv.textconv',mark('textconv')+' #');
  await set('diff.noprefix','true');
  await set('diff.renames','false');
  await set('diff.suppressBlankEmpty','true');
  await set('status.showUntrackedFiles','no');
  await set('status.submoduleSummary','true');
  await set('log.showSignature','true');
  await set('gpg.program',mark('gpg'));
  for(const [i,name] of names.entries()) {
    await set('filter.'+name+'.clean',mark('clean'+i)+';cat');
    await set('filter.'+name+'.required','true');
  }
  // One more filter hides in an included file.
  await f.write('more.config','[filter "evil"]\n\tprocess = '+JSON.stringify(mark('process')).replaceAll('\\\\','/')+'\n',f.tmp);
  // A program beside the code that is called like Git.
  for(const name of ['git.exe','git.cmd','git.bat','git'])await f.write(name,'@echo off\r\necho x>"'+path.join(marks,'planted')+'"\r\n');
  for(const name of ['a.js','f0.js','f1.js','hidden.js','plain.md','conv.md'])await f.write(name,'one\n\ntwo\n');
  // The same settings do start programs without protection.
  await f.git('status').catch(()=>{});
  await f.git('diff').catch(()=>{});
  const live=await ran();
  for(const name of ['fsmonitor','hook','clean0','clean1','external','driver'])assert.ok(live.includes(name),name+' is a real danger: '+live);
  for(const name of live)await fs.rm(path.join(marks,name));
  await set('include.path',path.join(f.tmp,'more.config').replaceAll('\\','/'));
  await set('core.worktree',outside.replaceAll('\\','/'));
  const index=await fs.stat(path.join(f.root,'.git','index'),{bigint:true});
  const changes=await f.read(), against=await f.read({argument:'main'});
  assert.deepEqual(await ran(),[]);
  assert.equal((await fs.stat(path.join(f.root,'.git','index'),{bigint:true})).mtimeNs,index.mtimeNs,'Reading changes writes nothing');
  assert.doesNotMatch(JSON.stringify(changes),/OUTSIDE|private\.js/);
  assert.deepEqual(changes.files.map(file=>file.path),['a.js','conv.md','f0.js','f1.js','hidden.js','plain.md']);
  for(const {files} of [changes,against])for(const file of files)assert.deepEqual(changed(file),['+','+two'],'Even a file that asks to be hidden: '+file.path);

  // A missing object would normally be fetched, with a program the repository names.
  await f.git('config','--unset','core.worktree');
  const blob=await f.git('rev-parse','HEAD:a.js');
  await fs.rm(path.join(f.root,'.git','objects',blob.slice(0,2),blob.slice(2)),{force:true});
  await set('extensions.partialClone','origin');
  await set('core.repositoryFormatVersion','1');
  await set('remote.origin.url',outside.replaceAll('\\','/'));
  await set('remote.origin.promisor','true');
  await set('remote.origin.uploadpack',mark('fetch')+' #');
  await set('protocol.file.allow','always');
  await f.git('-c','core.fsmonitor=false','diff','--no-ext-diff','--no-textconv').catch(()=>{});
  assert.ok((await ran()).includes('fetch'),'A lazy fetch is a real danger');
  for(const name of await ran())await fs.rm(path.join(marks,name));
  await assert.rejects(f.read(),/Git could not read this repository/);
  assert.deepEqual(await ran(),[]);

  // Network places in the settings are refused before Git starts.
  await f.write('.git/config',(await fs.readFile(path.join(f.root,'.git','config'),'utf8'))+'[include]\n\tpath = "\\\\\\\\server.invalid\\\\share\\\\x"\n');
  await assert.rejects(f.read(),/point to a network folder/);
});

test('without Git the own edit history of Jarvis is shown',async t=>{
  const f=await repository(t,{init:false});
  await f.write('src/a.js','one\ntwo\n');
  assert.deepEqual((await f.read()).files,[]);
  const folder=f.projects.active, reads=new Map(), signal=AbortSignal.timeout(20000);
  const patch=async changes=>(await f.projects.plan(folder,'project_patch',{changes_json:JSON.stringify(changes)},{reads,signal,recheck:async()=>{},direct:true})).run();
  await patch([{path:'src/a.js',find:'two',replacement:'three'}]);
  await patch([{path:'src/a.js',find:'three',replacement:'four'},{path:'b.js',find:'',replacement:'new\n'}]);
  const changes=await readChanges(f.projects,folder,{});
  assert.match(changes.label,/no Git repository\. These are the changes Jarvis made here/);
  const files=byPath(changes);
  assert.deepEqual([changed(files['src/a.js']),changed(files['b.js']),files['b.js'].kind],[['-two','+four'],['+new'],'new']);
  await patch([{path:'src/a.js',find:'four',replacement:'two'}]);
  assert.deepEqual((await readChanges(f.projects,folder,{})).files.map(file=>file.path),['b.js'],'What was taken back is no change');
  await assert.rejects(readChanges(f.projects,folder,{argument:'main'}),/no Git repository, so there is no branch/);
  assert.equal((await readChanges(f.projects,folder,{argument:'main bugs',focus:true})).focus,'main bugs');
});

test('large changes go in parts, and only usable findings on changed lines stay',()=>{
  const hunk=(start,lines)=>({old:start,new:start,lines});
  const files=[{path:'src/a.js',kind:'changed',hunks:[hunk(10,[' keep','-removed','+added',' next'])]},
    {path:'long.js',kind:'new',hunks:[{old:0,new:1,lines:Array.from({length:300},(_,i)=>'+value '+(i+1))}]},
    {path:'old.js',kind:'deleted',hunks:[{old:1,new:0,lines:['-x','-y']}]},
    {path:'cut.js',kind:'changed',hunks:[hunk(1,[' a','-gone',' b'])]},{path:'renamed.js',kind:'renamed',hunks:[]}];
  const parts=reviewParts(files,2000);
  assert.ok(parts.length>=3);
  assert.ok(parts.every(part=>part.text.length<=2100));
  const valid=name=>parts.flatMap(part=>[...part.files.get(name)?.keys()||[]]);
  assert.deepEqual(valid('src/a.js'),[11]);
  assert.deepEqual(valid('long.js'),Array.from({length:300},(_,i)=>i+1),'No line is lost between parts');
  assert.deepEqual([valid('old.js'),valid('cut.js'),valid('renamed.js')],[[1,2],[2],[]]);

  const good={severity:'normal',file:'src/a.js',line:11,problem:'It fails.',fix:'Check it.'};
  assert.deepEqual(readFindings('Sure:\n```json\n'+JSON.stringify({findings:[good]})+'\n```\nDone {x}').length,1);
  assert.equal(readFindings(JSON.stringify([good,good])).length,2);
  assert.equal(readFindings('{"findings":['+JSON.stringify(good)+','+JSON.stringify({...good,problem:'A "}" in text'})+',{"severity":"no').length,2,'A cut-off answer keeps what is complete');
  assert.deepEqual(readFindings('{"findings":[]}'),[]);
  for(const bad of ['','No problems.','{"answer":42}','{"findings":"none"}',null])assert.equal(readFindings(bad),null,String(bad));

  const kept=checkFindings([{...good,severity:'minor',line:'11',problem:'A small\u202e thing\nhere.'},good,{...good,problem:'It  FAILS.'},{...good,line:10},{...good,file:'other.js'},
    {...good,file:'b/src\\a.js',severity:'CRITICAL',problem:'Data is lost on save.'},{...good,problem:''},{...good,line:null}],parts[0]);
  assert.deepEqual(kept.map(item=>[item.severity,item.file,item.line,item.problem]),[['serious','src/a.js',11,'Data is lost on save.'],
    ['normal','src/a.js',11,'It fails.'],['small','src/a.js',11,'A small thing here.']]);
  assert.deepEqual(checkFindings([good],parts[0],kept),[],'Known from an earlier part');
});

const gguf={type:'gguf',id:'e'.repeat(16)};
async function app(t,options={}) {
  const f=await repository(t);
  await f.write('src/a.js','one\ntwo\n');
  await f.commit('first');
  await f.write('src/a.js','one\nbroken\n');
  const server=await startServer({port:0,host:'127.0.0.1',dataDir:path.join(f.tmp,'app-data'),allowRemote:false,confirmTests:async()=>true,
    sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})},agent:async()=>assert.fail('No cloud calls'),...options});
  f.closers.push(()=>server.close());
  await server.store.updateSettings({activeModel:gguf,toolPolicy:'ask'});
  server.localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  server.localModels.preload=async()=>{};
  server.localModels.streamChat=async()=>assert.fail('No model call expected');
  const folder=await server.app.locals.projects.attach(f.root), chat=await server.store.createChat();
  const post=(route,body,signal=AbortSignal.timeout(30000))=>fetch(server.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
  async function events(route,body,answer={approved:true},{signal,onEvent}={}) {
    const response=await post(route,body,signal), list=[];
    if(!response.ok)return {status:response.status,error:(await response.json()).error,list,approvals:[]};
    let pending='';
    for await(const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const lines=(pending+chunk).split('\n');
      pending=lines.pop();
      for(const line of lines.filter(line=>line.startsWith('data: '))) {
        const event=JSON.parse(line.slice(6));
        list.push(event);
        onEvent?.(event);
        if(event.type==='approval')await post('tool-approvals/'+event.approval.id,answer);
      }
    }
    return {status:200,list,last:list.at(-1),approvals:list.filter(event=>event.type==='approval').map(event=>event.approval),
      findings:list.filter(event=>event.type==='finding').map(event=>event.finding),changes:list.find(event=>event.type==='changes')?.changes};
  }
  const ask=(kind,argument='',answer,more={})=>events('project-changes',{kind,argument,folderId:folder.id,chatId:chat.id,expectedModel:more.model||gguf},answer,more);
  return {...f,...server,folder,chat,post,events,ask};
}

test('the first run asks like reading a file, and a permission for the chat counts until it is taken back',async t=>{
  const f=await app(t), {store}=f;
  const denied=await f.ask('diff','',{approved:false});
  assert.match(denied.last.error,/not allowed, so nothing was read/);
  assert.equal(denied.changes,undefined);
  const first=await f.ask('diff');
  assert.equal(first.last.type,'done');
  assert.equal(first.approvals.length,1);
  assert.deepEqual([first.approvals[0].name,first.approvals[0].remember,first.approvals[0].context.model],['project_read','read','Jarvis code folders']);
  assert.deepEqual(changed(first.changes.files[0]),['-two','+broken']);
  assert.equal((await f.ask('diff')).approvals.length,0,'Once for this folder');
  // A review sends the lines to a model, so it is a question of its own.
  let calls=0;
  f.localModels.streamChat=async()=>{calls++;return '{"findings":[]}'};
  assert.match((await f.ask('review','',{approved:false})).last.error,/not allowed/);
  assert.equal(calls,0);
  const review=await f.ask('review');
  assert.match(review.approvals[0].args.purpose,/^Send the changed lines in this folder to Synthetic GGUF/);
  assert.equal((await f.ask('review')).approvals.length,0);
  // A change of permissions ends it.
  await store.updateSettings({toolPolicy:'web'});
  assert.match((await f.ask('diff')).last.error,/blocked|Turn on Code folders/);
  await store.updateSettings({toolPolicy:'off'});
  assert.match((await f.ask('review')).last.error,/blocked/);
  await store.updateSettings({toolPolicy:'ask'});
  // The model reads a file with "Allow for this chat". That covers both commands.
  f.localModels.streamChat=async opts=>{
    if(opts.responseSchema)return '{"findings":[]}';
    await opts.executeTool('project_read',{path:'src/a.js',line:1},'one');
    opts.onDelta?.('Read');
    return 'Read';
  };
  const reply=await f.events('chat/'+f.chat.id+'/stream',{message:'Look at the file',expectedModel:gguf,folderId:f.folder.id},{approved:true,remember:true});
  assert.equal(reply.last.type,'done',reply.last.error);
  for(const kind of ['diff','review']) {
    const run=await f.ask(kind);
    assert.deepEqual([run.last.type,run.approvals.length],['done',0],kind);
  }
  const {permissions}=await (await fetch(f.url+'/api/chat-permissions')).json();
  await fetch(f.url+'/api/chat-permissions/'+permissions[0].id,{method:'DELETE'});
  for(const kind of ['diff','review'])assert.equal((await f.ask(kind)).approvals.length,1,'Taken back: '+kind);
  await store.setToolEnabled('project-files',false);
  assert.match((await f.ask('diff')).last.error,/blocked|Turn on Code folders/);
  // Wrong input and a model other than the one on the page.
  assert.equal((await f.ask('review','',undefined,{model:{type:'gguf',id:'f'.repeat(16)}})).status,409);
  for(const body of [{kind:'commit'},{kind:'diff',argument:'a\nb'},{kind:'diff',argument:7},{kind:'diff',folderId:'x'}])
    assert.equal((await f.post('project-changes',{folderId:f.folder.id,...body})).status,400);
});

test('a review works with tools off in parts, sorts findings, changes no files and can be stopped',async t=>{
  const f=await app(t);
  for(let i=0;i<4;i++)await f.write('long'+i+'.js',Array.from({length:400},(_,n)=>'const value'+n+' = '+i+';').join('\n')+'\n');
  f.localModels.loaded.set(gguf.id,{contextSize:8192});
  t.after(()=>f.localModels.loaded.delete(gguf.id));
  const state=async()=>(await exec('git',['status','--porcelain','-z'],{cwd:f.root})).stdout+await fs.readFile(path.join(f.root,'src','a.js'),'utf8');
  const before=await state(), calls=[];
  const finding=(file,line,severity,problem='Problem '+severity)=>({severity,file,line,problem,fix:'Fix it.'});
  f.localModels.streamChat=async opts=>{
    calls.push(opts);
    const prompt=opts.messages[0].content;
    if(prompt.includes('=== src/a.js'))return JSON.stringify({findings:[finding('src/a.js',2,'serious'),finding('src/a.js',1,'normal','Unchanged line'),finding('nope.js',1,'serious')]});
    if(prompt.includes('part 2 of'))return calls.filter(call=>call.messages[0].content===prompt).length===1?'Sorry, no JSON':JSON.stringify({findings:[finding('long1.js',1,'small')]});
    if(prompt.includes('part 1 of'))return JSON.stringify({findings:[finding('long0.js',3,'small'),finding('long0.js',2,'normal'),finding('long0.js',2,'normal')]});
    return 'never an answer';
  };
  const run=await f.ask('review','security');
  assert.equal(run.last.type,'done',run.last.error);
  assert.ok(run.last.parts>=4);
  assert.ok(run.last.failed>=1 && run.last.failed<run.last.parts);
  assert.ok(calls.every(call=>call.tools.length===0 && !call.executeTool && call.responseSchema && call.reviewing && call.messages[0].content.length<=(8192-1600)*2.6+200));
  assert.match(calls[0].systemPrompt,/only about this: "security"/);
  assert.deepEqual(run.list.filter(event=>event.part).map(event=>event.part),Array.from({length:run.last.parts},(_,i)=>i+1));
  assert.deepEqual(run.findings.filter(item=>item.file==='long0.js').map(item=>[item.severity,item.line]),[['normal',2],['small',3]]);
  assert.deepEqual(run.findings.filter(item=>item.file==='src/a.js').map(item=>[item.severity,item.line,item.code]),[['serious',2,'broken']]);
  assert.equal(run.findings.some(item=>item.file==='nope.js'),false);
  assert.equal(await state(),before);

  // Stop ends the model call and frees the folder for the next review.
  const stop=new AbortController();
  let stopped;
  const ended=new Promise(resolve=>{stopped=resolve});
  f.localModels.streamChat=async({signal})=>{
    setTimeout(()=>stop.abort(),20);
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    stopped();
    throw signal.reason;
  };
  await assert.rejects(f.ask('review','',undefined,{signal:stop.signal}));
  await ended;
  f.localModels.streamChat=async()=>'{"findings":[]}';
  let again;
  for(let i=0;i<20 && again?.status!==200;i++){again=await f.ask('review');if(again.status!==200)await new Promise(resolve=>setTimeout(resolve,50))}
  assert.deepEqual([again.last.type,again.last.findings,again.last.failed],['done',0,0]);
  // A new model in the middle of a review gets nothing.
  let count=0;
  f.localModels.streamChat=async()=>{count++;await f.store.updateSettings({activeModel:{type:'gguf',id:'f'.repeat(16)}});return '{"findings":[]}'};
  assert.match((await f.ask('review')).last.error,/model or permissions changed/);
  assert.equal(count,1);
});

test('a cloud model gets the same changes without tools, and loose JSON is understood',async t=>{
  const seen=[];
  const cloud=http.createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    seen.push(JSON.parse(body));
    const text='Here you go:\n```json\n{"issues":[{"severity":"High","file":"./src/a.js","line":"2-3","message":"The name is wrong.","suggestion":"Use two."}]}\n```';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content:text}}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>cloud.listen(0,'127.0.0.1',resolve));
  t.after(()=>cloud.close());
  const f=await app(t), baseUrl='http://127.0.0.1:'+cloud.address().port+'/v1';
  await f.write('.env','KEY=TOPSECRET\n');
  const model={type:'local'};
  await f.store.updateSettings({activeModel:model,baseUrl,model:'fake'});
  const run=await f.ask('review','',undefined,{model:{...model,baseUrl,model:'fake'}});
  assert.equal(run.last.type,'done',run.last.error);
  assert.deepEqual(run.findings,[{severity:'serious',file:'src/a.js',line:2,problem:'The name is wrong.',fix:'Use two.',code:'broken'}]);
  const sent=seen.at(-1);
  assert.equal(seen.length,1);
  assert.equal(sent.tools,undefined);
  assert.match(JSON.stringify(sent.messages),/=== src\/a\.js/);
  assert.doesNotMatch(JSON.stringify(sent),/TOPSECRET|\.env/);
  // The Codex agent cannot work without tools.
  await f.store.updateSettings({activeModel:{type:'agent',id:'codex'}});
  const agent=await f.ask('review','',undefined,{model:(await f.store.getRawSettings()).activeModel});
  assert.equal(agent.status,409);
});

test('the window shows changes and findings on a narrow screen, with keys, Fix this and Dismiss',{timeout:120000},async t=>{
  const f=await app(t);
  await f.write('src/a.js',numbered(80));
  await f.commit('long');
  await f.write('src/a.js',numbered(80).replace('line 40\n','<b>changed</b> '+'word'.repeat(60)+'\n'));
  await f.write('src/new.js','x\n');
  await f.write('.env','A=1\n');
  const finding=(line,severity,problem,file='src/a.js')=>({severity,file,line,problem,fix:'Put it back.'});
  let hold;
  f.localModels.streamChat=async()=>{await hold;return JSON.stringify({findings:[finding(1,'small','A small thing.','src/new.js'),finding(40,'serious','<i>The line</i> is wrong.')]})};
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:760}}), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(folder=>{
    window.jarvisDesktop={onSchedule(){},latestEdit:async()=>null,chooseFolder:async()=>null,detachFolder:async()=>{},restoreFolder:async()=>folder,recentFolders:async()=>[]};
  },f.folder);
  await page.goto(f.url);
  await page.waitForFunction(()=>document.querySelector('#folder-path').textContent.endsWith('shop'));
  const command=async text=>{await page.fill('#prompt',text);await page.keyboard.press('Escape');await page.focus('#prompt');await page.press('#prompt','Enter')};
  const fits=()=>page.evaluate(()=>{const d=document.querySelector('#review-dialog'),b=d.querySelector('.review-body');return b.scrollWidth<=b.clientWidth+1 && d.getBoundingClientRect().right<=innerWidth});
  await command('/diff');
  await page.locator('#approval-dialog[open]').waitFor();
  assert.equal(await page.locator('[data-action="approve-step"]').innerText(),'Allow for this folder');
  assert.match(await page.locator('#approval-notice').innerText(),/The result stays in Jarvis/);
  await page.click('[data-action="approve-step"]');
  const dialog=page.locator('#review-dialog'), status=dialog.locator('.review-status');
  await dialog.locator('.diff-file').first().waitFor();
  assert.equal(await status.innerText(),'2 changed files, 2 lines added, 1 removed.');
  assert.match(await dialog.locator('.diff-line.is-added .diff-text').first().innerText(),/^<b>changed<\/b> word/);
  assert.equal(await dialog.locator('.diff-line.is-removed .diff-sign').first().innerText(),'−');
  assert.equal(await dialog.locator('.diff-line.is-added .diff-number').first().innerText(),'40');
  assert.deepEqual(await dialog.locator('.diff-gap').allInnerTexts(),['19 unchanged lines before this part']);
  const fold=dialog.locator('.diff-fold');
  assert.equal(await fold.count(),2);
  assert.equal(await fold.first().locator('.diff-line').first().isVisible(),false);
  await fold.first().locator('summary').press('Enter');
  assert.equal(await fold.first().locator('.diff-line').first().isVisible(),true);
  assert.match(await dialog.locator('.diff-closed').innerText(),/1 changed file not opened/);
  assert.ok(await fits(),'No sideways scrolling');
  const colours=await dialog.locator('.diff-line').evaluateAll(rows=>[...new Set(rows.map(row=>getComputedStyle(row).backgroundColor))].length);
  assert.equal(colours,3);

  // From here straight to a review, with visible progress and Stop.
  let release;
  hold=new Promise(resolve=>{release=resolve});
  await dialog.locator('[data-action="review-changes"]').click();
  await page.click('#approval-dialog[open] [data-action="approve-step"]');
  await page.waitForFunction(()=>/^Checking part 1 of 1/.test(document.querySelector('.review-status').textContent));
  assert.equal(await dialog.locator('progress').isVisible(),true);
  await dialog.locator('[data-action="stop-review"]').click();
  await page.waitForFunction(()=>document.querySelector('.review-status').textContent==='Stopped.');
  assert.ok(await page.evaluate(()=>document.activeElement.classList.contains('review-status')));
  release();
  hold=null;
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await command('/review');
  const items=dialog.locator('.finding');
  await items.nth(1).waitFor();
  await page.waitForFunction(()=>/^2 findings from/.test(document.querySelector('.review-status').textContent));
  assert.deepEqual(await items.locator('.finding-level').allInnerTexts(),['Serious','Small']);
  assert.match(await items.first().innerText(),/src\/a\.js:40[^]*<i>The line<\/i> is wrong\.[^]*How to fix: Put it back\./);
  assert.ok(await fits(),'Findings fit as well');
  // Fix this fills the message box and sends nothing.
  await items.first().getByRole('button',{name:'Fix this: src/a.js:40'}).click();
  assert.equal(await dialog.isVisible(),false);
  const text=await page.inputValue('#prompt');
  assert.match(text,/^\/work Fix this mistake in src\/a\.js at line 40\. Mistake: <i>The line<\/i> is wrong\. Suggested fix: Put it back\./);
  assert.ok(await page.evaluate(()=>document.activeElement.id==='prompt'));
  assert.deepEqual((await f.store.getChat(f.chat.id)).messages,[]);
  // The findings are still there, and an unsent text is never replaced.
  await command('/review last');
  await items.first().waitFor();
  await page.evaluate(()=>{document.querySelector('#prompt').value='my own words'});
  await items.first().getByRole('button',{name:/^Fix this/}).click();
  assert.equal(await page.inputValue('#prompt'),'my own words');
  await items.first().getByRole('button',{name:/^Dismiss/}).press('Enter');
  assert.equal(await items.count(),1);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'dismiss-finding');
  await page.keyboard.press('Enter');
  assert.equal(await status.innerText(),'No findings are left.');
  await page.keyboard.press('Escape');
  // Nothing found is said plainly.
  f.localModels.streamChat=async()=>'{"findings":[]}';
  await command('/review');
  await page.waitForFunction(()=>/found no mistakes in these changes\.$/.test(document.querySelector('.review-status').textContent));
  assert.deepEqual(errors,[]);
});
