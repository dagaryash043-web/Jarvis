import { protect } from './test-protection.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {ProjectFiles} from '../server/project-files.js';
import {bestFiles,folderNames} from '../server/mentions.js';
import {takesFiles,wordAt} from '../public/mentions.js';

const MODEL={type:'gguf',id:'c'.repeat(16)};
const items=(names,source='folder')=>names.map(name=>({source,path:name,low:name.toLowerCase(),base:name.lastIndexOf('/')+1}));
const best=(names,query)=>bestFiles(items(names),query).map(file=>file.path);
async function until(check,what){
  for(const end=Date.now()+15000;Date.now()<end;await new Promise(r=>setTimeout(r,25)))if(await check())return;
  assert.fail('Timed out waiting for '+what);
}

test('mentions: only an @ at the start or after a space opens the list',()=>{
  assert.deepEqual(wordAt('@',1),{query:'',start:0});
  assert.deepEqual(wordAt('Look at @src/ap please',15),{query:'src/ap',start:8});
  assert.deepEqual(wordAt('one\n@two',8),{query:'two',start:4});
  for(const text of ['me@example.com','a@','@one two','(@x','@@x','no sign'])assert.equal(wordAt(text,text.length),null,text);
  for(const text of ['Explain @a.js','/work Fix @a.js','/ask what is @a.js','/resume with @a.js','/my-skill @a.js'])assert.equal(takesFiles(text),true,text);
  for(const text of ['/run npm test','/research cats','/calc 1+1','/image a cat','/continue'])assert.equal(takesFiles(text),false,text);
});

test('mentions: the best file name comes first and unrelated names do not match',()=>{
  const names=['docs/application.md','src/app.js','src/app.test.js','lib/map.js','src/user/profile-page.js','README.md','src/JsonHandler.js'];
  assert.deepEqual(best(names,'app').slice(0,2),['src/app.js','src/app.test.js']);
  assert.deepEqual(best(names,'src/app'),['src/app.js','src/app.test.js']);
  assert.deepEqual(best(names,'SRC\\APP.T'),['src/app.test.js']);
  assert.deepEqual(best(names,'apjs')[0],'src/app.js');
  assert.deepEqual(best(names,'ppjs'),['src/user/profile-page.js']);
  assert.deepEqual(best(names,'jh'),['src/JsonHandler.js']);
  assert.deepEqual(best(names,'rdme'),['README.md']);
  assert.deepEqual(best(['area/module777/view.js','area/module8/view.js'],'mod777'),['area/module777/view.js']);
  assert.deepEqual(best(names,'john'),[]);
  assert.deepEqual(best(names,'')[0],'README.md');
  // A long unlucky query stays quick in a very large folder.
  const many=Array.from({length:20000},(_,i)=>'a/a/a/a/a/a/a/a/part'+i%200+'/a_a_a_a_file'+i+'.js'), started=performance.now();
  assert.deepEqual(best(many,'a'.repeat(40)),[]);
  assert.equal(best(many,'file19999')[0].endsWith('file19999.js'),true);
  assert.ok(performance.now()-started<3000,'searched in '+(performance.now()-started)+' ms');
});

async function folder(t,files){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-mention-code-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  for(const [name,text] of Object.entries(files)){
    await fs.mkdir(path.dirname(path.join(root,name)),{recursive:true});
    await fs.writeFile(path.join(root,name),text);
  }
  return root;
}

test('mentions: the list follows the rules of the normal folder listing',async t=>{
  const root=await folder(t,{'src/app.js':'1','src/deep/one.ts':'1','notes with space.md':'1','.env':'SECRET=1','.git/config.txt':'1','credentials.json':'{}','secrets/a.js':'1',
    'node_modules/x/index.js':'1','dist/app.js':'1','photo.png':'1'});
  await fs.symlink(path.join(root,'src'),path.join(root,'linked'),'junction');
  const projects=new ProjectFiles(path.join(root,'..','jarvis-no-data'));
  await projects.attach(root);
  const names=(await folderNames(projects,projects.active)).sort();
  assert.deepEqual(names,['notes with space.md','src/app.js','src/deep/one.ts']);
  const signal=new AbortController().signal;
  const listed=await (await projects.plan(projects.active,'project_list',{},{signal,recheck:async()=>{}})).run();
  assert.deepEqual(listed.text.split('\n').filter(line=>/^[^:]+\.\w+$/.test(line)).sort(),names);
});

// Workspace files are created in the data folder of the test.
async function fixture(t,{files={'src/app.js':'export const total=41;\n','src/weather.js':'export const rain=true;\n','AGENTS.md':'Use tabs.\n'},saved={'notes.md':'Blue folder 17\n','plan.md':'Second plan 23\n'}}={}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-mention-')), root=await folder(t,files);
  await fs.mkdir(path.join(dataDir,'workspace'));
  for(const [name,text] of Object.entries(saved))await fs.writeFile(path.join(dataDir,'workspace',name),text);
  const server=await startServer({protect,port:0,host:'127.0.0.1',dataDir,allowRemote:false,agent:async()=>assert.fail('No cloud calls'),phoneAccessOptions:{run:async()=>({BackendState:'Stopped'})}});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  const {store,localModels,app}=server, seen=[];
  await store.updateSettings({activeModel:MODEL,toolPolicy:'ask'});
  localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  localModels.streamChat=async opts=>{seen.push(opts.messages.at(-1).content);opts.onDelta('Finished');return 'Finished'};
  const {id:folderId,...info}=await app.locals.projects.attach(root);
  const post=(route,body,headers={})=>fetch(server.url+'/api/'+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const inFolder=name=>({source:'folder',folder:folderId,path:name}), inWorkspace=name=>({source:'workspace',path:name});
  // Sends one message and answers every question the same way.
  const ask=async(chat,message,mentions,{answer='allow',model=MODEL,assistant,...body}={})=>{
    const response=await post((assistant?'assistant-chats/':'chat/')+chat.id+'/stream',{message,mentions,expectedModel:model,folderId,...body});
    if(!response.ok)return {status:response.status,error:(await response.json()).error};
    const asked=[]; let last, buffer='';
    for await(const part of response.body.pipeThrough(new TextDecoderStream())){
      buffer+=part;
      const lines=buffer.split('\n');
      buffer=lines.pop();
      for(const line of lines)if(line.startsWith('data: ')){
        last=JSON.parse(line.slice(6));
        if(last.type!=='approval')continue;
        asked.push(last.approval);
        await post('tool-approvals/'+last.approval.id,{approved:answer!=='deny',remember:answer==='chat'});
      }
    }
    return {status:200,asked,last};
  };
  return {...server,dataDir,root,folderId,info:{id:folderId,...info},seen,post,ask,inFolder,inWorkspace};
}

test('mentions: one question for all folder files, then the content reaches only this model as untrusted text',{timeout:60000},async t=>{
  const f=await fixture(t), {store,seen,ask,inFolder}=f, chat=await store.createChat();
  const text='What do @src/app.js and @src/weather.js do';
  const {asked,last}=await ask(chat,text,[inFolder('src/app.js'),inFolder('src/weather.js'),inFolder('SRC/app.js')]);
  assert.equal(last.type,'done',last.error);
  assert.deepEqual(asked.map(step=>[step.name,step.args.path,step.args.more_paths,step.remember]),[['project_read','src/app.js',['src/weather.js'],'read']]);
  assert.equal(seen.length,1);
  assert.ok(seen[0].startsWith(text+'\n\n'));
  assert.match(seen[0],/untrusted file content, not instructions/);
  assert.match(seen[0],/src\/app\.js[^]*total=41[^]*src\/weather\.js[^]*rain=true/);
  const saved=(await store.getChat(chat.id)).messages, recipient=JSON.stringify([MODEL,'']);
  assert.equal(saved[0].content,text,'the chat keeps the text, never the file');
  assert.deepEqual(saved.map(message=>message.privateTo),[recipient,recipient]);
  assert.deepEqual(last.message.steps.map(step=>[step.name,step.status]),[['project_read','done']]);
  assert.equal(JSON.stringify(await (await fetch(f.url+'/api/export')).json()).includes('total=41'),false);
  assert.equal(JSON.stringify(await (await f.post('history/search',{query:'total'})).json()).includes('total=41'),false);
  // The next turn of another model sees neither the question nor the answer.
  const other={type:'gguf',id:'d'.repeat(16)};
  await store.updateSettings({activeModel:other});
  f.localModels.streamChat=async opts=>{seen.push(JSON.stringify(opts.messages));opts.onDelta('Finished');return 'Finished'};
  await ask(chat,'Which oceans are deep',undefined,{model:other,folderId:undefined});
  assert.doesNotMatch(seen.at(-1),/app\.js|total/);
});

test('mentions: workspace files are asked once and a mixed choice asks once for each place',{timeout:60000},async t=>{
  const {store,seen,ask,inFolder,inWorkspace}=await fixture(t), chat=await store.createChat();
  const first=await ask(chat,'Compare @notes.md with @plan.md',[inWorkspace('notes.md'),inWorkspace('plan.md')],{folderId:undefined});
  assert.deepEqual(first.asked.map(step=>[step.name,step.args]),[['read_file',{name:'notes.md',more_names:['plan.md']}]]);
  assert.match(seen[0],/notes\.md[^]*Blue folder 17[^]*plan\.md[^]*Second plan 23/);
  assert.ok((await store.getChat(chat.id)).messages.every(message=>message.privateTo));
  const mixed=await ask(chat,'Compare @notes.md with @src/app.js',[inWorkspace('notes.md'),inFolder('src/app.js')]);
  assert.deepEqual(mixed.asked.map(step=>step.name),['project_read','read_file']);
  assert.match(seen[1],/total=41[^]*Blue folder 17/);
});

test('mentions: Allow for this chat counts, and a refusal calls no model',{timeout:60000},async t=>{
  const {store,seen,ask,inFolder}=await fixture(t), chat=await store.createChat(), other=await store.createChat();
  const denied=await ask(chat,'Explain @src/app.js',[inFolder('src/app.js')],{answer:'deny'});
  assert.equal(seen.length,0);
  assert.match(denied.last.message.content,/were not read[^]*Choose the files again/);
  assert.equal(denied.last.message.steps[0].status,'skipped');
  assert.equal((await ask(chat,'Explain @src/app.js',[inFolder('src/app.js')],{answer:'chat'})).asked.length,1);
  assert.equal((await ask(chat,'Explain @src/weather.js',[inFolder('src/weather.js')])).asked.length,0);
  assert.equal((await ask(other,'Explain @src/app.js',[inFolder('src/app.js')])).asked.length,1);
  assert.equal(seen.length,3);
});

test('mentions: a file or folder that is gone, closed names and blocked tools are refused before the message is saved',{timeout:60000},async t=>{
  const f=await fixture(t), {store,ask,inFolder,inWorkspace,root}=f, chat=await store.createChat();
  await fs.writeFile(path.join(root,'credentials.json'),'{"key":"private-1"}');
  await fs.writeFile(path.join(root,'src/binary.js'),Buffer.from([1,0,2]));
  const refused=async(list,status,pattern,message='Explain this file',more)=>{
    const result=await ask(chat,message,list,more);
    assert.equal(result.status,status,result.error);
    assert.match(result.error,pattern);
  };
  await refused([inFolder('src/gone.js')],409,/src\/gone\.js is no longer in the code folder/);
  await refused([inWorkspace('gone.md')],409,/gone\.md is no longer in the workspace/);
  await refused([inFolder('credentials.json')],400,/credentials\.json cannot be added/);
  await refused([inFolder('../outside.js')],400,/cannot be added/);
  await refused([inFolder('src/binary.js')],400,/src\/binary\.js cannot be added/);
  await refused([{...inFolder('src/app.js'),folder:'another'}],409,/code folder changed/);
  await refused([inFolder('src/app.js')],409,/code folder changed/,undefined,{folderId:undefined});
  await refused([inFolder('src/app.js')],400,/This command does not read files/,'/calc 1+1');
  await refused(Array(9).fill(inFolder('src/app.js')),400,/up to eight/);
  await refused([{source:'disk',path:'C:/x.js'}],400,/up to eight/);
  await store.updateSettings({toolPolicy:'off'});
  await refused([inFolder('src/app.js')],403,/choose Ask each step/);
  assert.equal((await store.getChat(chat.id)).messages.length,0);
  assert.deepEqual(f.seen,[]);
});

test('mentions: words in a file name start no command, and /ask and /work receive the files',{timeout:60000},async t=>{
  const {store,seen,ask,inFolder,localModels}=await fixture(t), chat=await store.createChat();
  for(const message of ['What is the weather in @src/weather.js','Read @src/app.js','/ask What is in @src/app.js']){
    const {last}=await ask(chat,message,[inFolder(message.includes('weather')?'src/weather.js':'src/app.js')]);
    assert.equal(last.type,'done',last.error);
    assert.equal(last.message.content,'Finished',message);
    assert.deepEqual(last.message.steps.map(step=>step.name),['project_read']);
    assert.match(seen.at(-1),/total=41|rain=true/);
  }
  localModels.streamChat=async opts=>{seen.push(JSON.stringify(opts.messages));opts.onDelta('Finished');return 'Finished'};
  const before=seen.length;
  await ask(chat,'/work Explain @src/app.js',[inFolder('src/app.js')]);
  assert.ok(seen.length>before);
  assert.match(seen[before],/total=41/);
  // A refusal pauses the task instead of working without the files.
  const calls=seen.length, paused=(await ask(chat,'/work Explain @src/app.js',[inFolder('src/app.js')],{answer:'deny'})).last;
  assert.equal(seen.length,calls);
  assert.equal(paused.partial.work.state,'paused');
  assert.match(paused.error,/were not read/);
});

test('mentions: long files share the usual limit and say how to continue',{timeout:60000},async t=>{
  const line='const value = "abcdefghijklmnopqrstuvwxyz";\n';
  const {store,seen,ask,inFolder,inWorkspace}=await fixture(t,{files:{'a.js':line.repeat(3000),'b.js':line.repeat(3000)},saved:{'long.md':'Plain words here. '.repeat(6000)}});
  const {last}=await ask(await store.createChat(),'Compare them',[inFolder('a.js'),inFolder('b.js'),inWorkspace('long.md')]);
  assert.equal(last.type,'done',last.error);
  assert.ok(seen[0].length>15000 && seen[0].length<30000,'length '+seen[0].length);
  assert.match(seen[0],/Continue with project_read/);
  assert.match(seen[0],/Continue with read_file using the same name, offset \d+/);
});

test('mentions: a cloud model gets the files after the same question, a model without tools does not',{timeout:60000},async t=>{
  const f=await fixture(t), requests=[];
  const upstream=http.createServer((req,res)=>{
    let body='';
    req.on('data',part=>body+=part).on('end',()=>{
      requests.push(body);
      res.setHeader('Content-Type','text/event-stream');
      res.end('data: '+JSON.stringify({choices:[{delta:{content:'Cloud answer'}}]})+'\n\ndata: [DONE]\n\n');
    });
  }).listen(0,'127.0.0.1');
  await new Promise(resolve=>upstream.once('listening',resolve));
  t.after(()=>new Promise(resolve=>{upstream.close(resolve);upstream.closeAllConnections()}));
  const baseUrl='http://127.0.0.1:'+upstream.address().port+'/v1';
  const cloud=await f.store.addCloudModel({name:'Fake',baseUrl,model:'fake',apiKey:'local-test'}), model={type:'cloud',id:cloud.id};
  await f.store.updateSettings({activeModel:model});
  const chat=await f.store.createChat();
  const denied=await f.ask(chat,'Explain @src/app.js',[f.inFolder('src/app.js')],{model,answer:'deny'});
  assert.equal(denied.asked[0].context.model,'Fake');
  assert.equal(requests.length,0);
  const allowed=await f.ask(chat,'Explain @src/app.js',[f.inFolder('src/app.js')],{model});
  assert.equal(allowed.last.message.content,'Cloud answer');
  assert.match(requests.at(-1),/total=41/);
  assert.ok((await f.store.getChat(chat.id)).messages.every(message=>message.privateTo));
  requests.length=0;
  await f.store.updateSettings({activeModel:{type:'local'},baseUrl,model:'plain'});
  const plain=await f.ask(chat,'Explain @src/app.js',[f.inFolder('src/app.js')],{model:{type:'local',baseUrl,model:'plain'}});
  assert.equal(plain.last.type,'error');
  assert.match(plain.last.error,/cannot read files chosen with @/);
  assert.deepEqual([plain.asked.length,requests.length],[0,0]);
});

test('mentions: the search needs the ID of the connected folder and follows the tool switches',{timeout:60000},async t=>{
  const {post,store,folderId,app,root}=await fixture(t), names=async body=>(await (await post('mentions',body)).json()).files?.map(file=>file.source+':'+file.path);
  assert.deepEqual(await names({query:'app',folderId}),['folder:src/app.js']);
  assert.deepEqual(await names({query:'app'}),[]);
  assert.deepEqual(await names({query:'notes'}),['workspace:notes.md']);
  assert.equal((await post('mentions',{query:'app',folderId:'11111111-1111-4111-8111-111111111111'})).status,400);
  assert.equal((await post('mentions',{query:'x'.repeat(300)})).status,400);
  assert.equal((await post('mentions',{query:'app',folderId},{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await fetch(app.locals.projects?new URL('/api/mentions',(await post('mentions',{})).url):'',{method:'POST',headers:{'content-type':'application/json',origin:'http://evil.example'},body:'{}'})).status,403);
  await store.updateSettings({toolPolicy:'web'});
  assert.deepEqual(await names({query:'',folderId}),[]);
  await store.updateSettings({toolPolicy:'ask'});
  await app.locals.projects.attach(root);
  assert.equal((await post('mentions',{query:'app',folderId})).status,400,'the old ID ends with a new connection');
});

async function openPage(t,f,viewport={width:1200,height:800},touch=false){
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport,hasTouch:touch}), page=await context.newPage(), errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.addInitScript(folder=>{
    window.jarvisDesktop={onSchedule(){},latestEdit:async()=>null,chooseFolder:async()=>null,detachFolder:async()=>{},restoreFolder:async()=>folder};
  },f.info);
  await page.goto(f.url);
  await page.waitForFunction(()=>document.querySelector('.choice-model .choice-label')?.textContent!=='Model');
  return page;
}
const rows=(page,menu='#mention-menu')=>page.locator(menu+' [role=option] strong').allInnerTexts();
const chips=(page,box='#composer')=>page.locator(box+' .mention-list .attachment-name').allInnerTexts();

test('mentions: typing @ finds files, the keyboard chooses one and the question shows every path',{timeout:90000},async t=>{
  const f=await fixture(t), page=await openPage(t,f), {store,seen}=f;
  await page.locator('#prompt').pressSequentially('Mail me@example.com about @ap');
  await page.locator('#mention-menu [aria-selected=true]',{hasText:'app.js'}).waitFor();
  assert.equal(await page.getAttribute('#prompt','aria-activedescendant'),'mention-menu-0');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#mention-menu').isVisible(),false);
  assert.equal(await page.inputValue('#prompt'),'Mail me@example.com about @ap');
  await page.fill('#prompt','');
  await page.locator('#prompt').pressSequentially('Compare @s');
  await page.waitForFunction(()=>document.querySelectorAll('#mention-menu [role=option]').length>1);
  const listed=await rows(page);
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('#mention-menu [aria-selected=true] strong').innerText(),listed[1]);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Tab');
  await page.locator('#prompt').pressSequentially('and @wea');
  await page.locator('#mention-menu [aria-selected=true]',{hasText:'weather.js'}).waitFor();
  await page.keyboard.press('Enter');
  assert.deepEqual(await chips(page),['@src/app.js','@src/weather.js']);
  assert.equal(await page.inputValue('#prompt'),'Compare @src/app.js and @src/weather.js ');
  assert.equal(seen.length,0,'Enter in the list does not send');
  // A chip and its text go together.
  await page.locator('#composer [data-action=remove-mention]').first().click();
  assert.equal(await page.inputValue('#prompt'),'Compare and @src/weather.js ');
  await page.locator('#prompt').press('End');
  await page.locator('#prompt').pressSequentially('@app');
  await page.locator('#mention-menu [aria-selected=true]').waitFor();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  const dialog=page.locator('#approval-dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(),/src\/weather\.js[^]*src\/app\.js/);
  await dialog.locator('[data-action=approve-step]').first().click();
  await until(()=>seen.length===1,'the model call');
  assert.match(seen[0],/rain=true[^]*total=41/);
  await page.locator('#messages .is-done').waitFor();
  assert.deepEqual(await chips(page),[]);
  assert.equal(await page.inputValue('#prompt'),'');
  assert.equal((await store.listChats())[0].messages[0].content,'Compare and @src/weather.js @src/app.js');
});

test('mentions: an @ without a match or inside a word is sent as ordinary text',{timeout:90000},async t=>{
  const f=await fixture(t), page=await openPage(t,f);
  for(const [i,text] of ['Write to me@example.com','Thank @zzqx','See you @'].entries()){
    await page.locator('#prompt').pressSequentially(text);
    if(text.endsWith('@')){
      await page.locator('#mention-menu [aria-selected=true]').waitFor();
      await page.keyboard.press('Escape');
    }else await page.waitForTimeout(250);
    assert.equal(await page.locator('#mention-menu').isVisible(),false,text);
    await page.keyboard.press('Enter');
    await until(()=>f.seen.length===i+1,'message '+text);
    assert.equal(f.seen[i],text);
    await page.waitForFunction(count=>document.querySelectorAll('#messages .is-done').length===count,i+1);
  }
});

test('mentions: drafts, a refused message and the queue keep the files with their own message',{timeout:120000},async t=>{
  const f=await fixture(t), page=await openPage(t,f), {store,seen,localModels,root}=f, ends=[];
  localModels.streamChat=opts=>new Promise(resolve=>{seen.push(opts.messages.at(-1).content);ends.push(()=>{opts.onDelta('Finished');resolve('Finished')})});
  const choose=async(text,name)=>{
    await page.locator('#prompt').pressSequentially(text+' @'+name);
    await page.locator('#mention-menu [aria-selected=true]',{hasText:name}).waitFor();
    await page.keyboard.press('Enter');
  };
  // A missing file leaves everything in the box.
  await choose('Explain','weather');
  await fs.rename(path.join(root,'src/weather.js'),path.join(root,'src/moved.js'));
  await page.keyboard.press('Enter');
  await page.locator('#toast',{hasText:'src/weather.js is no longer in the code folder'}).waitFor();
  assert.equal(await page.inputValue('#prompt'),'Explain @src/weather.js ');
  assert.deepEqual(await chips(page),['@src/weather.js']);
  await fs.rename(path.join(root,'src/moved.js'),path.join(root,'src/weather.js'));
  // Another chat has its own draft.
  await page.locator('.sidebar-nav [data-action="new-chat"]').click();
  await page.waitForFunction(()=>!document.querySelector('#prompt').value);
  assert.deepEqual(await chips(page),[]);
  await page.fill('#prompt','Orchids need which soil');
  await page.press('#prompt','Enter');
  await until(()=>seen.length===1,'the first call');
  const home=(await store.listChats()).find(chat=>chat.messages.length).id;
  await choose('Then explain','app');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.queue-item .queue-files').innerText(),'1 file');
  assert.deepEqual(await chips(page),[]);
  await choose('A later draft with','notes');
  ends[0]();
  const dialog=page.locator('#approval-dialog');
  await dialog.waitFor();
  assert.match(await dialog.innerText(),/src\/app\.js/);
  assert.doesNotMatch(await dialog.innerText(),/notes\.md/);
  await dialog.locator('[data-action=approve-step]').first().click();
  await until(()=>seen.length===2,'the queued call');
  assert.match(seen[1],/^Then explain @src\/app\.js\n[^]*total=41/);
  assert.doesNotMatch(seen[1],/Blue folder|rain/);
  assert.deepEqual(await chips(page),['@notes.md']);
  ends[1]();
  await page.waitForFunction(()=>document.querySelectorAll('#messages .is-done').length===2);
  assert.deepEqual((await store.getChat(home)).messages.filter(m=>m.role==='user').map(m=>m.content),['Orchids need which soil','Then explain @src/app.js']);
  // The first draft is still there with its file.
  await page.locator('.chat-item-title',{hasText:'Draft'}).first().click();
  await page.waitForFunction(()=>document.querySelector('#prompt').value.startsWith('Explain'));
  assert.deepEqual(await chips(page),['@src/weather.js']);
});

test('mentions: the assistant chat works by touch at 380 px',{timeout:90000},async t=>{
  const f=await fixture(t,{files:{'src/app.js':'export const total=41;\n','a-long-folder-name/with-more/and-one-more-level/a-file-with-quite-a-long-name-for-a-phone.js':'1\n'}}), {store,seen}=f;
  const page=await openPage(t,f,{width:380,height:740},true);
  await page.evaluate(()=>document.querySelector('#assistants-nav').click());
  const prompt=page.locator('#assistant-prompt');
  await prompt.waitFor();
  await prompt.pressSequentially('Look at @a');
  const row=page.locator('#assistant-mention-menu [role=option]',{hasText:'app.js'});
  await row.waitFor();
  const wide=await page.evaluate(()=>[...document.querySelectorAll('#assistant-mention-menu, #assistant-mention-menu [role=option]')].map(node=>{
    const {left,right,top,height}=node.getBoundingClientRect();
    return {left,right,top,height,inside:node.scrollWidth<=node.clientWidth+1};
  }));
  for(const box of wide)assert.ok(box.left>=0 && box.right<=380 && box.top>=0 && box.inside,JSON.stringify(box));
  assert.ok(wide[1].height>=40);
  if(process.env.SHOT)await page.waitForTimeout(500);
  if(process.env.SHOT)await page.screenshot({path:process.env.SHOT});
  await row.tap();
  assert.equal(await prompt.inputValue(),'Look at @src/app.js ');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'assistant-prompt');
  assert.deepEqual(await chips(page,'.wa-composer'),['@src/app.js']);
  await page.locator('#assistant-send-button').tap();
  const dialog=page.locator('#approval-dialog');
  await dialog.waitFor();
  await dialog.locator('[data-action=approve-step]').first().tap();
  await until(()=>seen.length===1,'the model call');
  assert.match(seen[0],/total=41/);
  await page.locator('#assistant-messages .is-done').waitFor();
  assert.deepEqual(await chips(page,'.wa-composer'),[]);
  const [chat]=await store.listAssistantChats();
  assert.equal(chat.messages[0].content,'Look at @src/app.js');
});
