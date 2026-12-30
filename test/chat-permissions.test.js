import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {createApprovals} from '../server/approvals.js';
import {ChatPermissions,READ_TOOLS} from '../server/chat-permissions.js';
import {buildToolDefinitions} from '../server/tools.js';

const MODEL={type:'gguf',id:'c'.repeat(16)}, OTHER={type:'gguf',id:'d'.repeat(16)};
const PHONE={host:'my-pc.example.ts.net'};
const everything=Object.fromEntries(JSON.parse(await fs.readFile(new URL('../server/tools.json',import.meta.url),'utf8')).map(tool=>[tool.id,true]));

function gate({ttl,tools=everything,folder='folder-1'}={}){
  const store={permissionRevision:0,settings:{toolPolicy:'ask'},getRawSettings:async()=>store.settings,getEnabledToolMap:async()=>({...tools})};
  const live={folder}, chats=new ChatPermissions({revision:()=>store.permissionRevision,folder:()=>live.folder});
  const approvals=createApprovals(store,ttl,undefined,undefined,chats);
  const scope={chat:'chat-1',model:'model-1',folder,remote:false,labels:{chat:'Notes',model:'Model'}};
  // answer is what the owner does when asked: 'once', 'chat' or 'deny'.
  const step=async(name,args={},{answer='deny',permit=scope,...more}={})=>{
    let asked=null, refused=null;
    const result=await approvals.modelStep({name,args,signal:new AbortController().signal,permit,...more,notify:request=>{
      asked=request;
      try{approvals.decide(request.id,answer!=='deny',{remember:answer==='chat',remote:permit?.remote})}
      catch(error){refused=error;approvals.decide(request.id,false)}
      return true;
    }},()=>({text:'Ran'}));
    return {asked,refused,ran:result.text==='Ran'};
  };
  return {store,live,chats,approvals,scope,step};
}

test('A chat permission stops the question for that tool, chat, model and folder only',async()=>{
  const {step,scope,chats}=gate();
  const first=await step('project_read',{path:'a.js'},{answer:'chat'});
  assert.equal(first.asked.remember,'read');
  assert.ok(first.ran);
  assert.deepEqual(await step('project_read',{path:'b.js'}),{asked:null,refused:null,ran:true});
  // Several files in one call are still the same tool.
  assert.equal((await step('project_read',{path:'b.js',paths:['c.js','d.js'],more_paths:['c.js']})).asked,null);
  assert.ok((await step('project_search',{query:'x'})).asked);
  assert.ok((await step('project_patch',{changes:'x'})).asked);
  assert.ok((await step('project_read',{},{permit:{...scope,chat:'chat-2'}})).asked);
  assert.ok((await step('project_read',{},{permit:null})).asked,'a step without a chat always asks');
  assert.equal(chats.list().length,1);
  for(const changed of [{model:'model-2'},{folder:null}]){
    await step('project_read',{},{answer:'chat'});
    assert.ok((await step('project_read',{},{permit:{...scope,...changed}})).asked);
    assert.ok((await step('project_read')).asked,'going back does not bring it back');
  }
});

test('Only the fixed harmless tools and folder edits can be allowed for a chat',async()=>{
  const {step,chats,scope}=gate();
  const names=buildToolDefinitions({...everything,mcpTools:[{type:'function',function:{name:'mcp__shop__buy'}}],appLinks:[{id:'mail',name:'Mail'}]}).map(def=>def.function.name);
  assert.ok(names.includes('call_app_action') && names.includes('mcp__shop__buy') && names.includes('project_shell'));
  assert.deepEqual(names.filter(name=>chats.offer(name,{},scope)).sort(),[...READ_TOOLS,'project_patch'].sort());
  for(const name of ['project_run','project_shell','project_test','project_app','project_preview','project_jobs','project_output','sandbox_exec','run_javascript','computer_windows',
    'computer_control','browser_action','create_file','edit_file','create_schedule','update_schedule','remember','recall','forget','spawn_subagent','generate_image','analyze_table']){
    const {asked,refused,ran}=await step(name,{},{answer:'chat'});
    assert.equal(asked.remember,undefined,name);
    assert.equal(refused?.status,400,name);
    assert.equal(ran,false,name);
  }
  assert.deepEqual(chats.list(),[]);
  assert.equal((await step('project_patch',{changes:'x'},{answer:'chat'})).asked.remember,'edit');
  assert.equal((await step('project_patch',{changes:'y'})).asked,null);
  assert.equal(chats.offer('project_patch',{},{...scope,folder:null}),null);
});

test('requireConfirm, switched-off tools and long web inputs still ask or stop',async()=>{
  const tools={...everything}, {step,store}=gate({tools});
  await step('fetch_page',{url:'https://example.com'},{answer:'chat'});
  const strict=await step('fetch_page',{url:'https://example.com'},{requireConfirm:true,answer:'chat'});
  assert.equal(strict.asked.remember,undefined);
  assert.equal(strict.refused.status,400);
  const long=await step('fetch_page',{url:'https://example.com/?q='+'x'.repeat(400)});
  assert.ok(long.asked && !long.asked.remember);
  tools['web-search']=false;
  await assert.rejects(step('fetch_page',{url:'https://example.com'}),{status:403});
  tools['web-search']=true;
  store.settings.toolPolicy='off';
  await assert.rejects(step('fetch_page',{url:'https://example.com'}),{status:403});
});

test('Changed permissions, a disconnected folder, a deleted chat and Ask again end it',async()=>{
  const {step,store,live,chats}=gate();
  const allow=()=>step('project_list',{},{answer:'chat'});
  const ends=async change=>{
    await allow();
    assert.equal((await step('project_list')).asked,null);
    change();
    assert.ok((await step('project_list')).asked);
  };
  await ends(()=>{store.permissionRevision++});
  await ends(()=>{chats.forget('chat-1')});
  await ends(()=>{assert.equal(chats.revoke('unknown'),false);assert.equal(chats.revoke(chats.list()[0].id),true)});
  await allow();
  live.folder=null;
  assert.deepEqual(chats.list(),[]);
});

test('A permission that ends while a step starts, or was asked under old rules, is not used',async()=>{
  const {step,store,chats,approvals,scope}=gate();
  await step('list_files',{},{answer:'chat'});
  const enabled=store.getEnabledToolMap;
  let checks=0;
  store.getEnabledToolMap=async()=>{if(++checks===2)chats.clear();return enabled()};
  assert.equal((await step('list_files')).ran,false);
  store.getEnabledToolMap=enabled;
  let request;
  const waiting=approvals.modelStep({name:'list_files',args:{},signal:new AbortController().signal,permit:scope,notify:r=>{request=r;return true}},()=>({text:'Ran'}));
  while(!request)await new Promise(setImmediate);
  store.permissionRevision++;
  approvals.decide(request.id,true,{remember:true});
  await waiting;
  assert.deepEqual(chats.list(),[]);
});

test('A phone can only allow steps it can see in full, and not steps of the PC',async()=>{
  const {step,scope,approvals,chats}=gate(), phone={...scope,remote:true};
  const long=await step('project_read',{path:'a.js',more_paths:Array(60).fill('some/long/folder/file.js')},{permit:phone,answer:'chat'});
  assert.equal(long.asked.remember,undefined);
  assert.equal(long.refused.status,400);
  let request;
  const waiting=approvals.modelStep({name:'project_list',args:{},signal:new AbortController().signal,permit:scope,notify:r=>{request=r;return true}},()=>({text:'Ran'}));
  while(!request)await new Promise(setImmediate);
  assert.throws(()=>approvals.decide(request.id,true,{remember:true,remote:true}),{status:403});
  assert.deepEqual(chats.list(),[]);
  assert.equal(approvals.decide(request.id,true,{remote:true}).approved,true,'the step itself still waits for an answer');
  await waiting;
  const short=await step('project_list',{},{permit:phone,answer:'chat'});
  assert.equal(short.asked.showAll,true);
  assert.equal((await step('project_list',{},{permit:phone})).asked,null);
});

test('A request waits ten minutes, desktop and messaging steps two',async()=>{
  const {step}=gate(), minutes=async(name,more)=>Math.round((await step(name,{},more)).asked.expiresIn/60000);
  assert.equal(await minutes('web_search'),10);
  assert.equal(await minutes('computer_windows'),2);
  assert.equal(await minutes('web_search',{wait:120000}),2);
  assert.ok(Math.abs((await step('web_search')).asked.expiresAt-Date.now()-600000)<2000);
});

async function fixture(t){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-permits-')), root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-permit-code-'));
  await fs.writeFile(path.join(root,'a.js'),'export const a=1;\n');
  await fs.writeFile(path.join(root,'b.js'),'export const b=2;\n');
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,agent:async()=>assert.fail('No cloud calls'),phoneAccessOptions:{run:async()=>({BackendState:'Stopped'})}});
  t.after(async()=>{
    await server.close();
    for(const dir of [dataDir,root])await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  const {store,localModels}=server;
  await store.updateSettings({activeModel:MODEL,toolPolicy:'ask'});
  localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  const live={calls:[]};
  localModels.streamChat=async opts=>{
    let n=0;
    for(const [name,args] of live.calls)live.last=await opts.executeTool(name,args,'call-'+(++n));
    opts.onDelta('Finished');
    return 'Finished';
  };
  const call=(route,{method='GET',body,headers={},onEvent}={})=>new Promise((resolve,reject)=>{
    const data=body===undefined?undefined:JSON.stringify(body);
    const req=http.request({host:'127.0.0.1',port:server.port,path:'/api/'+route,method,agent:false,headers:{...(data&&{'content-type':'application/json','content-length':Buffer.byteLength(data)}),...headers}},res=>{
      let text='';
      res.setEncoding('utf8').on('data',part=>{
        text+=part;
        if(!onEvent)return;
        const lines=text.split('\n');
        text=lines.pop();
        for(const line of lines)if(line.startsWith('data: '))onEvent(JSON.parse(line.slice(6)));
      }).on('end',()=>{let json;try{json=JSON.parse(text)}catch{}resolve({status:res.statusCode,json,headers:res.headers})}).on('error',reject);
    });
    req.on('error',reject);
    req.end(data);
  });
  // Sends a message whose reply makes these tool calls. Returns the requests.
  const ask=async(chat,calls,{answer='deny',headers,model=MODEL,folderId}={})=>{
    live.calls=calls;
    const asked=[], answers=[];
    let last;
    const answered=await call('chat/'+chat.id+'/stream',{method:'POST',headers,body:{message:'Tell me about this, please',expectedModel:model,folderId},onEvent:event=>{
      last=event;
      if(event.type!=='approval')return;
      asked.push(event.approval);
      const send=body=>call('tool-approvals/'+event.approval.id,{method:'POST',headers,body});
      // A refused answer leaves the step waiting, so deny it afterwards.
      answers.push(send({approved:answer!=='deny',remember:answer==='chat'}).then(async result=>{if(result.status!==200)await send({approved:false});return result}));
    }});
    assert.equal(answered.status,200,JSON.stringify(answered.json));
    assert.equal(last.type,'done',last.error);
    return {asked,answers:await Promise.all(answers),steps:last.message.steps};
  };
  return {...server,dataDir,root,live,call,ask};
}
const kept=async call=>(await call('chat-permissions')).json.permissions;

test('Reads and edits can be allowed for one chat, are listed and end with Ask again or another model',{timeout:60000},async t=>{
  const {call,ask,store,app,root,dataDir}=await fixture(t);
  const {id:folderId}=await app.locals.projects.attach(root), chat=await store.createChat(), other=await store.createChat();
  const read=[['project_read',{path:'a.js'}]];
  const first=await ask(chat,read,{answer:'chat',folderId});
  assert.equal(first.asked[0].remember,'read');
  assert.deepEqual((await ask(chat,[...read,['project_read',{path:'b.js'}]],{folderId})).asked,[]);
  assert.deepEqual((await ask(chat,[['project_read',{path:'a.js',paths:['b.js']}]],{folderId})).asked,[],'several files in one call');
  assert.equal((await ask(other,read,{folderId})).asked.length,1);
  const edit=(from,to)=>[...read,['project_patch',{changes_json:JSON.stringify([{path:'a.js',find:from,replacement:to}])}]];
  const patch=await ask(chat,edit('a=1','a=5'),{answer:'chat',folderId});
  assert.deepEqual(patch.asked.map(step=>[step.name,step.remember]),[['project_patch','edit']]);
  assert.deepEqual((await ask(chat,edit('a=5','a=7'),{folderId})).asked,[]);
  assert.match(await fs.readFile(path.join(root,'a.js'),'utf8'),/a=7/);
  const rows=await kept(call);
  assert.deepEqual(rows.map(row=>[row.tool,row.kind,row.folder]),[['project_patch','edit',path.basename(root)],['project_read','read',path.basename(root)]]);
  assert.ok(!JSON.stringify(rows).includes(folderId) && !JSON.stringify(rows).includes(MODEL.id));
  for(const file of await fs.readdir(dataDir))if(file.endsWith('.json'))assert.doesNotMatch(await fs.readFile(path.join(dataDir,file),'utf8'),/project_patch/);
  await call('chat-permissions/'+rows[0].id,{method:'DELETE'});
  assert.equal((await ask(chat,edit('a=7','a=9'),{folderId})).asked.length,1);
  await store.updateSettings({activeModel:OTHER});
  await store.updateSettings({activeModel:MODEL});
  assert.deepEqual(await kept(call),[]);
  assert.equal((await ask(chat,read,{folderId})).asked.length,1);
});

test('Switching a tool, changing the policy, another folder and deleting the chat end permissions',{timeout:60000},async t=>{
  const {call,ask,store,app,root}=await fixture(t), chat=await store.createChat();
  const allow=async()=>{await ask(chat,[['calculate',{expression:'1+1'}]],{answer:'chat'});assert.equal((await kept(call)).length,1)};
  await allow();
  await call('tools/browser',{method:'PATCH',body:{enabled:false}});
  assert.deepEqual(await kept(call),[]);
  await allow();
  await call('settings',{method:'PUT',body:{toolPolicy:'ask'}});
  assert.deepEqual(await kept(call),[]);
  await allow();
  const {id:folderId}=await app.locals.projects.attach(root);
  assert.equal((await ask(chat,[['calculate',{expression:'1+1'}]],{folderId})).asked.length,1);
  assert.deepEqual(await kept(call),[]);
  await allow();
  await call('chats/'+chat.id,{method:'DELETE'});
  assert.deepEqual(await kept(call),[]);
});

test('Choosing another account provider or local server model counts as a changed model',async t=>{
  const {store}=await fixture(t), revision=async patch=>{const before=store.permissionRevision;await store.updateSettings(patch);return store.permissionRevision>before};
  assert.ok(await revision({activeModel:{type:'account',provider:'chatgpt'}}));
  assert.ok(await revision({activeModel:{type:'account',provider:'claude'}}));
  assert.ok(await revision({activeModel:{type:'local'}}));
  assert.ok(await revision({model:'another-model'}));
  assert.equal(await revision({temperature:0.4}),false);
});

test('A paired phone uses existing permissions and can add short ones only',{timeout:60000},async t=>{
  const {call,ask,store}=await fixture(t), chat=await store.createChat();
  await call('agent/phone-access',{method:'PUT',body:{enabled:true}});
  const {json:{code}}=await call('agent/devices/pairing',{method:'POST',body:{}});
  const paired=await call('web/pair',{method:'POST',body:{code,deviceName:'Phone'},headers:PHONE});
  const headers={...PHONE,cookie:String(paired.headers['set-cookie']).split(';')[0]};
  const sum=[['calculate',{expression:'2+3'}]];
  await ask(chat,sum,{answer:'chat'});
  assert.deepEqual((await ask(chat,sum,{headers})).asked,[]);
  const long=await ask(chat,[['load_skill',{slug:'x'.repeat(1200)}]],{headers,answer:'chat'});
  assert.equal(long.asked[0].remember,undefined);
  assert.equal(long.answers[0].status,400);
  // The refused answer left the step waiting. Nothing ran without a decision.
  assert.equal(long.steps[0].status,'skipped');
});

test('The dialog offers the chat, shows the last minute and the menu asks again',{timeout:90000},async t=>{
  const {ask,store,url,live}=await fixture(t);
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:760}}), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  const send=async text=>{await page.fill('#prompt',text);await page.press('#prompt','Enter')};
  live.calls=[['calculate',{expression:'4*5'}]];
  await send('Please explain this result');
  await page.locator('#approval-dialog[open]').waitFor();
  assert.equal(await page.locator('#approval-expiry').isVisible(),false);
  assert.match(await page.innerText('#approval-chat-note'),/Calculate locally.*change the model, folder or permissions/s);
  const box=await page.locator('#approval-chat-button').boundingBox();
  assert.ok(box.x>=0 && box.x+box.width<=380);
  await page.click('#approval-chat-button');
  await page.getByText('Finished',{exact:true}).first().waitFor();
  await page.locator('.composer .choice-permissions').click();
  await page.locator('.permit-row').waitFor();
  assert.match(await page.innerText('.permit-row'),/Calculate locally[\s\S]*Synthetic GGUF/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.click('[data-action="ask-again"]');
  await page.locator('.permit-row').waitFor({state:'detached'});
  await page.keyboard.press('Escape');
  // A step for a phone unlocks the choice at the end of the text, and a wrong
  // clock on the device does not matter.
  await page.route('**/api/search?*',route=>route.fulfill({json:{approval:{id:'fixture',expiresAt:0,expiresIn:45000,name:'project_read',remember:'read',showAll:true,
    args:{path:'a.js',more_paths:Array.from({length:60},(_,i)=>'src/file-'+i+'.js')}}}}));
  let sent;
  await page.route('**/api/tool-approvals/fixture',route=>{sent=route.request().postDataJSON();return route.fulfill({json:{approved:true,result:{text:'Fixture'}}})});
  await send('/search fixture');
  await page.locator('#approval-dialog[open]').waitFor();
  assert.match(await page.innerText('#approval-expiry'),/expires in 4\d seconds/);
  assert.equal(await page.locator('#approval-chat-button').isDisabled(),true);
  await page.locator('#approval-args').evaluate(node=>{node.scrollTop=node.scrollHeight});
  await page.locator('#approval-chat-button:not([disabled])').click();
  await page.locator('#result-body').getByText('Fixture').waitFor();
  assert.deepEqual(sent,{approved:true,remember:true});
  assert.deepEqual(errors,[]);
});
