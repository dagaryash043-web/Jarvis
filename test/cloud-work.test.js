import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {TaskConsent} from '../server/task-consent.js';
import {checkTaskTarget,findJson,strictSchema,taskModel,TaskMeter} from '../server/work-models.js';
import {runsTasks,spentText,taskProblem} from '../public/cloud-tasks.js';
import {localCalls} from './local-calls.js';

const KEY='sk-test-SECRETSECRET1234', PHONE={host:'my-pc.example.ts.net'}, LOCAL={type:'gguf',id:'c'.repeat(16)};
const protect={available:()=>true,encrypt:text=>Buffer.from(text).reverse().toString('base64'),decrypt:data=>Buffer.from(data,'base64').reverse().toString()};
const review=(decision='review',next='')=>({text:JSON.stringify({decision,summary:'Checked the work',next})});
const body=async req=>{let text='';for await(const part of req)text+=part;return text};

// How each protocol writes the same answer.
const speak={
  openai:({text='',tool})=>({choices:[{finish_reason:tool?'tool_calls':'stop',message:{content:text,...(tool && {tool_calls:[{id:'t1',type:'function',function:{name:tool[0],arguments:JSON.stringify(tool[1])}}]})}}],usage:{prompt_tokens:1000,completion_tokens:100}}),
  anthropic:({text='',tool})=>({stop_reason:tool?'tool_use':'end_turn',usage:{input_tokens:1000,output_tokens:100},
    content:[...(text?[{type:'text',text}]:[]),...(tool?[{type:'tool_use',id:'t1',name:tool[0],input:tool[1]}]:[])]}),
  responses:({text='',tool})=>({status:'completed',usage:{input_tokens:1000,output_tokens:100},
    output:[...(text?[{type:'message',content:[{type:'output_text',text}]}]:[]),...(tool?[{type:'function_call',id:'f1',call_id:'t1',name:tool[0],arguments:JSON.stringify(tool[1])}]:[])]})
};
const format=request=>request.response_format?.json_schema || request.text?.format || request.output_config?.format;

async function fixture(t){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-cloud-work-')), root=path.join(tmp,'shop'), calls=[], closed=[];
  await fs.mkdir(root);
  await fs.writeFile(path.join(root,'total.js'),'export const taxRate=0.21; // FOLDERTEXT\n');
  let reply=()=>review();
  const fake=http.createServer(async(req,res)=>{
    if(req.method==='GET')return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:[]}));
    const request=JSON.parse(await body(req)), kind=req.url.endsWith('/messages')?'anthropic':req.url.endsWith('/responses')?'responses':'openai';
    const call={kind,url:req.url,request,text:JSON.stringify(request),checks:/Review the result of a local task/.test(JSON.stringify(request))};
    calls.push(call);
    res.on('close',()=>{if(!res.writableEnded)closed.push(call)});
    const answer=await reply(call,calls.length);
    if(!answer)return;
    res.writeHead(answer.status||200,{'Content-Type':'application/json',...answer.headers}).end(JSON.stringify(answer.status?answer.body||{error:{message:'Refused'}}:speak[kind](answer)));
  });
  await new Promise(resolve=>fake.listen(0,'127.0.0.1',resolve));
  const real=globalThis.fetch, own='http://127.0.0.1:'+fake.address().port;
  const reach=(address,init)=>String(address).startsWith('https://192.0.2.31/')?Promise.resolve(new Response('<title>Oak</title><p>The Oak Library counted 372 visitors in May.</p>',{headers:{'Content-Type':'text/html'}})):
    String(address).startsWith('https://')?real(own+'/'+String(address).slice(8),init):real(address,init);
  t.mock.method(globalThis,'fetch',reach);
  const server=await startServer({port:0,host:'127.0.0.1',dataDir:path.join(tmp,'data'),allowRemote:false,preloadModel:false,protect,confirmTests:async()=>true,
    sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})},phoneAccessOptions:{run:async()=>({BackendState:'Stopped'})},
    providerOptions:{fetchImpl:reach,env:{},lookup:async()=>[{address:'93.184.216.34',family:4}],program:{find:()=>null}},agent:async()=>assert.fail('No agent')});
  t.after(async()=>{fake.closeAllConnections();fake.close();await server.close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:6})});
  const {store,localModels,app}=server;
  localModels.resolve=async id=>({id,name:'local.gguf'});
  localModels.streamChat=async()=>assert.fail('No local call');
  const call=(route,{method='POST',body:data,headers={},onEvent,signal}={})=>new Promise((resolve,reject)=>{
    const text=data===undefined?undefined:JSON.stringify(data);
    const req=http.request({host:'127.0.0.1',port:server.port,path:'/api/'+route,method,agent:false,signal,headers:{...(text&&{'content-type':'application/json','content-length':Buffer.byteLength(text)}),...headers}},res=>{
      let rest='';
      res.setEncoding('utf8').on('data',part=>{
        rest+=part;
        if(!onEvent)return;
        const lines=rest.split('\n');
        rest=lines.pop();
        for(const line of lines)if(line.startsWith('data: '))onEvent(JSON.parse(line.slice(6)));
      }).on('end',()=>{let json;try{json=JSON.parse(rest)}catch{}resolve({status:res.statusCode,json,headers:res.headers})}).on('error',reject);
    });
    req.on('error',reject);
    req.end(text);
  });
  for(const provider of ['openai','anthropic'])assert.equal((await call('providers/'+provider+'/connect',{body:{method:'key',fields:{key:KEY}}})).status,200);
  const plain=await store.addCloudModel({name:'Plain chat',baseUrl:'https://chat.example/v1',model:'plain-1',apiKey:KEY});
  const models={openai:{type:'cloud',id:plain.id},anthropic:{type:'cloud',id:'p:anthropic/claude-opus-5-6'},responses:{type:'cloud',id:'p:openai/gpt-5.5'}};
  const use=async kind=>{const activeModel=models[kind]||kind;await store.updateSettings({activeModel,toolPolicy:'ask'});return activeModel};
  let expected=await use('openai');
  const f={...server,calls,closed,root,models,call,chat:await store.createChat(),folder:await app.locals.projects.attach(root),
    use:async kind=>{expected=await use(kind)},answer:fn=>{reply=fn},
    // Returns every event. `start` and `more` answer the two questions.
    async send(message,{start=()=>true,more=()=>true,allow=()=>true,chat=f.chat,headers,signal,onEvent,...rest}={}){
      const events=[], answered=await call('chat/'+chat.id+'/stream',{headers,signal,body:{message,expectedModel:expected,folderId:f.folder?.id,...rest},onEvent:event=>{
        events.push(event);
        onEvent?.(event);
        if(event.type==='approval')void call('tool-approvals/'+event.approval.id,{headers,body:{approved:allow(event.approval)}});
        if(event.type!=='question')return;
        const choice=(event.question.kind==='start'?start:more)(event.question);
        if(choice!==undefined)void call('task-questions/'+event.question.id,{headers,body:typeof choice==='boolean'?{approved:choice}:choice});
      }});
      const last=events.at(-1), of=type=>events.filter(event=>event.type===type);
      return {status:answered.status,error:answered.json?.error||last?.error,events,last,message:last?.message||last?.partial,questions:of('question').map(event=>event.question),approvals:of('approval').map(event=>event.approval)};
    }};
  return f;
}

for(const kind of ['openai','anthropic','responses'])test('/work and /resume run over the '+kind+' protocol after one question',{timeout:60000},async t=>{
  const f=await fixture(t);
  await f.use(kind);
  let before;
  f.answer(({checks,text})=>checks?review(/first pass/.test(text)?'continue':/Say it shorter/.test(text)?'review':'ask','Shorter?'):
    /FOLDERTEXT/.test(text)?{text:'The tax rate is 21 percent.'}:{tool:['project_read',{path:'total.js'}]});
  const {message,questions,approvals,events}=await f.send('/work Read total.js and tell me the tax rate',{start:question=>{before=f.calls.length;return question.kind==='start'}});
  assert.equal(before,0,'Nothing is sent before the answer');
  assert.equal(questions.length,1);
  assert.equal(questions[0].command,'work');
  assert.equal(questions[0].folder,'shop');
  assert.equal(questions[0].provider,{openai:'chat.example',anthropic:'Anthropic',responses:'OpenAI'}[kind]);
  assert.equal(questions[0].cost,kind==='openai'?undefined:2,'A cost limit needs known prices');
  assert.deepEqual(approvals.map(step=>step.name),['project_read'],'The step still asks on its own');
  assert.deepEqual(f.calls.map(call=>call.kind),[kind,kind,kind]);
  assert.equal(message.work.state,'input');
  assert.equal(message.work.note,'Shorter?');
  assert.equal(message.content,'The tax rate is 21 percent.');
  assert.equal(message.privateTo,JSON.stringify([f.models[kind],'']));
  assert.deepEqual([message.spent.requests,message.spent.input,message.spent.output],[3,3000,300]);
  assert.equal(message.spent.cost>0,kind!=='openai');
  assert.ok(events.filter(event=>event.type==='spent').length>=3,'The count is visible while it runs');
  // The check without tools asks for a strict format each provider takes.
  const check=f.calls[2].request, schema=format(check).schema;
  assert.equal(check.tools,undefined);
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.properties.decision,{type:'string',enum:['continue','review','ask']});
  assert.equal(format(f.calls[0].request),undefined);
  if(kind==='responses')assert.equal(f.calls.every(call=>call.request.store===false),true);
  const resumed=await f.send('/resume Say it shorter');
  assert.equal(resumed.message.work.state,'review',resumed.error);
  assert.equal(resumed.message.work.previous,message.work.id);
  assert.equal((await f.call('usage?days=1',{method:'GET'})).status,200);
  assert.ok(!JSON.stringify([events,resumed.events]).includes(KEY));
});

test('Cancel sends nothing, and an answer that never comes means no',{timeout:60000},async t=>{
  const f=await fixture(t);
  f.app.locals.taskConsent.wait=300;
  f.answer(({checks})=>checks?review('ask','Which file?'):{text:'I need the file.'});
  const first=await f.send('/work Count the files');
  const sent=f.calls.length;
  const no=await f.send('/resume All of them',{start:()=>false});
  assert.match(no.message.content,/Not started\. Nothing was sent/);
  assert.equal(no.message.work,undefined);
  const late=await f.send('/resume All of them',{start:()=>undefined});
  assert.match(late.message.content,/Not started/);
  assert.equal(late.events.some(event=>event.type==='withdraw-question'),true);
  assert.equal(f.calls.length,sent);
  assert.equal((await f.call('task-questions/'+late.questions[0].id,{body:{approved:true}})).json.expired,true);
  assert.equal((await f.call('task-questions/unknown',{body:{approved:'yes'}})).status,400);
  // The cancelled question did not hide the saved task.
  assert.equal((await f.send('/resume All of them')).message.work.previous,first.message.work.id);
});

test('"Don’t ask again" ends with another chat, model, folder or permission mode',{timeout:60000},async t=>{
  const f=await fixture(t), yes={start:()=>({approved:true,remember:true})}, asked=async options=>(await f.send('/work Say hello',options)).questions.length;
  f.answer(({checks})=>checks?review():{text:'Hello'});
  assert.equal(await asked(),1);
  assert.equal(await asked(yes),1,'Start alone asks again next time');
  assert.equal(await asked(),0);
  assert.equal(await asked({chat:await f.store.createChat()}),1);
  await f.use('anthropic');
  assert.equal(await asked(),1,'Another model');
  await f.use('openai');
  assert.equal(await asked(yes),1,'Going back asks again');
  assert.equal(await asked({folderId:undefined}),1,'Without the folder');
  assert.equal(await asked(yes),1);
  const root=path.join(f.root,'..','other');
  await fs.mkdir(root);
  f.folder=await f.app.locals.projects.attach(root);
  assert.equal(await asked(yes),1,'Another folder');
  assert.equal(await asked(),0);
  await f.store.updateSettings({toolPolicy:'web'});
  assert.equal(await asked({folderId:undefined}),1,'Other permissions');
});

test('Private messages of another model stay here and a task resumes only with its own model',{timeout:60000},async t=>{
  const f=await fixture(t), chat=await f.store.getChat(f.chat.id), mine=JSON.stringify([LOCAL,'']);
  const add=(role,content,extra={})=>chat.messages.push({id:crypto.randomUUID(),role,content,createdAt:new Date().toISOString(),...extra});
  add('user','LOCALSECRET question',{privateTo:mine});
  add('assistant','LOCALSECRET answer',{privateTo:mine,model:'local.gguf',work:{id:crypto.randomUUID(),objective:'LOCALSECRET task',rounds:[],state:'paused',workspace:null,folderName:''}});
  add('user','/time',{privateTo:'local-command'});
  add('assistant','COMMANDSECRET',{privateTo:'local-command'});
  await f.store.saveChat(chat);
  f.answer(({checks})=>checks?review():{text:'Hello'});
  const refused=await f.send('/resume Go on',{folderId:undefined});
  assert.equal(refused.status,409);
  assert.match(refused.error,/ran with local\.gguf\. Select that model/);
  assert.equal(f.calls.length,0);
  assert.equal((await f.send('/work Say hello')).message.work.state,'review');
  assert.doesNotMatch(f.calls.map(call=>call.text).join(),/LOCALSECRET|COMMANDSECRET/);
  // Another cloud model may not continue it either.
  await f.use('responses');
  assert.equal((await f.send('/resume Shorter')).status,409);
});

test('Connections that cannot run tasks say so before anything is sent',{timeout:60000},async t=>{
  for(const [kind,pattern] of [['agent',/Codex agent plans/],['program',/Claude Code on this PC/],['codex',/ChatGPT sign-in cannot use tools/]])
    assert.throws(()=>checkTaskTarget({kind}),pattern);
  assert.throws(()=>checkTaskTarget({kind:'openai',supportsTools:false}),/cannot use tools/);
  checkTaskTarget({kind:'openai',supportsTools:false},{tools:false});
  const f=await fixture(t), {providers}={providers:f.store.providerModels}, target=providers.target.bind(providers);
  await f.use('responses');
  for(const [kind,pattern] of [['program',/Claude Code on this PC/],['codex',/ChatGPT sign-in/]]){
    providers.target=async id=>({...await target(id),kind});
    for(const command of ['/work Go','/research Oak?','/code Where is taxRate?']){
      const {status,error}=await f.send(command);
      assert.equal(status,409,command);
      assert.match(error,pattern);
    }
  }
  providers.target=target;
  assert.equal((await f.send('/work Go',{expectedModel:undefined})).status,409,'An old page must name the model');
  assert.equal((await f.send('/work Go',{expectedModel:f.models.openai})).status,409,'The model changed');
  await f.use({type:'local'});
  assert.match((await f.send('/work Go',{expectedModel:{type:'local',baseUrl:(await f.store.getRawSettings()).baseUrl,model:''}})).error,/local GGUF or a connected cloud model/);
  assert.equal((await f.store.getChat(f.chat.id)).messages.length,0);
  assert.equal(f.calls.length,0);
  assert.match(taskProblem({type:'agent'},'/work'),/Codex agent/);
  assert.match(taskProblem({type:'local'},'/work'),/GGUF or a connected cloud/);
  for(const type of ['gguf','cloud','account'])assert.equal(taskProblem({type},'/work'),'');
  // "Start this plan" runs as a task, except where the model plans itself or has no tools.
  assert.deepEqual(['gguf','cloud','account','agent','local'].map(type=>runsTasks({type})),[true,true,false,false,false]);
});

test('Muse auto-approval never reaches a cloud task',{timeout:60000},async t=>{
  const f=await fixture(t);
  f.answer(({checks,text})=>checks?review():/taxRate/.test(text)?{text:'Done'}:{tool:['project_patch',{changes_json:JSON.stringify([{path:'new.js',find:'',replacement:'x'}])}]});
  const keyed=await f.send('/work Add a file',{headers:{'x-jarvis-muse':crypto.randomUUID()}});
  assert.equal(keyed.status,409);
  assert.match(keyed.error,/Muse auto-approval ended/);
  const denied=await f.send('/work Add a file',{start:()=>({approved:true,remember:true}),allow:()=>false});
  assert.deepEqual(denied.approvals.map(step=>step.name),['project_patch'],'Agreeing to the task approves no step');
  assert.equal(denied.message.work.state,'paused');
  await assert.rejects(fs.access(path.join(f.root,'new.js')));
});

test('A long task asks after 60 requests and goes on only with a yes',{timeout:120000},async t=>{
  const f=await fixture(t);
  // One pass that never stops asking for new sums.
  f.answer((_call,count)=>count<64?{tool:['calculate',{expression:count+'+1'}]}:f.calls.at(-1).checks?review():{text:'All sums are done.'});
  const paused=await f.send('/work Add numbers',{more:()=>false});
  assert.equal(paused.last.type,'done',paused.error);
  assert.deepEqual(paused.questions.map(question=>question.kind),['start','limit']);
  assert.equal(paused.questions[1].spent.requests,60);
  assert.equal(f.calls.length,60);
  assert.equal(paused.message.work.state,'paused');
  assert.match(paused.message.content,/Paused after 60 requests/);
  f.calls.length=0;
  const done=await f.send('/work Add numbers');
  assert.deepEqual(done.questions.map(question=>question.kind),['start','limit']);
  assert.equal(done.message.work.state,'review');
  assert.equal(done.message.spent.requests,65);
});

test('The meter stops at about 2 dollars, knows free plans and adds the cost a provider reports',async()=>{
  const asked=[], meter=new TaskMeter({target:{price:[5,25]},ask:async spent=>{asked.push(spent);return asked.length<2}});
  const step=async(part={input:100000,output:20000})=>{await meter.beforeRequest();meter.onRound(part)};
  await step();await step();
  assert.equal(asked.length,0);
  await step();
  assert.deepEqual([asked[0].reason,asked[0].requests,asked[0].cost],['cost',2,2]);
  await step();
  await assert.rejects(step(),error=>error.paused===true && /Paused after 4 requests/.test(error.message));
  assert.equal(meter.spent.requests,4);
  for(const target of [{price:[5,25],plan:true},{price:[5,25],local:true},{}]){
    const quiet=new TaskMeter({target,ask:async()=>assert.fail('no cost is known')});
    for(let i=0;i<20;i++){await quiet.beforeRequest();quiet.onRound({input:1e6,output:1e6})}
    assert.equal(quiet.spent.cost,null);
  }
  const told=new TaskMeter({target:{},ask:async()=>true});
  told.onRound({input:5,output:5,cost:0.5});
  assert.equal(told.spent.cost,0.5);
  assert.equal(spentText({requests:1,input:1200,output:34,cost:0.001}),'1 request · 1,234 tokens · less than $0.01');
  assert.equal(spentText({requests:12,input:0,output:0,cost:null}),'12 requests');
});

test('Refused keys, credit and rights stop at once, a rate limit after two more tries',{timeout:60000},async t=>{
  const f=await fixture(t), start=()=>({approved:true,remember:true});
  await f.use('anthropic');
  for(const [status,times,pattern] of [[401,1,/did not accept the API key/],[402,1,/no credit left/],[403,1,/does not allow this request/],[429,3,/limiting requests/]]){
    f.calls.length=0;
    f.answer(()=>({status,headers:{'retry-after-ms':'5'}}));
    const {last,message}=await f.send('/work Say hello',{start});
    assert.equal(last.type,'error');
    assert.match(last.error,pattern);
    assert.doesNotMatch(last.error,/SECRET/);
    assert.equal(f.calls.length,times,String(status));
    assert.equal(message.work.state,'paused');
    assert.equal(message.spent.requests,times);
  }
});

test('Stop ends the running request and an open question',{timeout:60000},async t=>{
  const f=await fixture(t);
  const stopped=async(message,when,ready)=>{
    const controller=new AbortController();
    const running=f.send(message,{signal:controller.signal,start:question=>when==='question'?void controller.abort():true}).catch(error=>error);
    if(ready){await ready();controller.abort()}
    assert.equal((await running).name,'AbortError');
  };
  const until=async check=>{for(let i=0;i<200 && !await check();i++)await new Promise(resolve=>setTimeout(resolve,20));assert.ok(await check())};
  await stopped('/work Wait','question');
  await until(async()=>(await f.store.getChat(f.chat.id)).messages.at(-1)?.content?.startsWith('Not started'));
  assert.equal(f.calls.length,0);
  f.answer(()=>null);
  await stopped('/work Wait','request',()=>until(()=>f.calls.length===1));
  await until(()=>f.closed.length===1);
  await until(async()=>(await f.store.getChat(f.chat.id)).messages.at(-1)?.work?.state==='paused');
  assert.equal(f.calls.length,1,'No further try after Stop');
});

test('A provider without strict answers gets a tolerant reader and one retry',{timeout:60000},async t=>{
  const f=await fixture(t);
  const fenced='Sure. {not json}\n```json\n{"decision":"review","summary":"Braces } in \\" text","next":""}\n```\nAnything else?';
  f.answer(({checks,request})=>!checks?{text:'Hello'}:format(request)?{status:400,body:{error:{message:'This response_format type is unavailable now'}}}:{text:fenced});
  assert.equal((await f.send('/work Say hello')).message.work.state,'review');
  assert.equal(f.calls.length,3);
  f.calls.length=0;
  // The refusal is remembered, and a broken answer is asked for once more only.
  f.answer(({checks})=>({text:checks?'I think it is fine.':'Hello'}));
  const unclear=await f.send('/work Say hello');
  assert.match(unclear.message.work.note,/inconclusive/);
  assert.equal(f.calls.length,3);
  assert.equal(f.calls.some(call=>format(call.request)),false);
  assert.match(f.calls[2].text,/I think it is fine[^]*not the requested JSON object/);
  const schema={type:'object',properties:{list:{type:'array',maxItems:2,items:{type:'object',properties:{n:{type:'integer'}},required:['n']}}},required:['list']};
  assert.equal(findJson('x {"list":[{"n":1.5}]} {"list":[{"n":2}]}',schema),'{"list":[{"n":2}]}');
  assert.equal(findJson('{"list":[{"n":1}',schema),null);
  assert.deepEqual(strictSchema(schema),{type:'object',properties:{list:{type:'array',items:{type:'object',properties:{n:{type:'integer'}},required:['n'],additionalProperties:false}}},required:['list'],additionalProperties:false});
});

test('The connection is looked up again for each pass and a changed one ends the task',async t=>{
  const seen=[], target={kind:'openai',baseUrl:'https://chat.example/v1',model:'m-pass',apiKey:'first',supportsTools:true};
  t.mock.method(globalThis,'fetch',async(_url,init)=>{seen.push(new Headers(init.headers).get('authorization'));return Response.json(speak.openai({text:'Hi'}))});
  let current={...target,apiKey:'second'};
  const stream=taskModel({target,refresh:async()=>current});
  assert.equal(await stream({messages:[{role:'user',content:'Hi'}],systemPrompt:'Be short'}),'Hi');
  current={...current,baseUrl:'https://other.example/v1'};
  await assert.rejects(stream({messages:[{role:'user',content:'Hi'}]}),/connection changed/);
  assert.deepEqual(seen,['Bearer second']);
});

test('/research, /doc and /code ask first and send only what they need',{timeout:60000},async t=>{
  const f=await fixture(t), chat=await f.store.getChat(f.chat.id), other=JSON.stringify([LOCAL,'']);
  chat.messages.push({id:crypto.randomUUID(),role:'user',content:'EARLIERCHAT',createdAt:new Date().toISOString()},{id:crypto.randomUUID(),role:'assistant',content:'EARLIERCHAT reply',createdAt:new Date().toISOString()},
    {id:crypto.randomUUID(),role:'user',content:'Read this',documents:[{name:'visits.txt',text:'372 visitors came in May.'}],recipient:other,createdAt:new Date().toISOString()},{id:crypto.randomUUID(),role:'assistant',content:'Read',createdAt:new Date().toISOString()});
  await f.store.saveChat(chat);
  const finding=value=>({text:JSON.stringify({findings:[value]})}), start=()=>({approved:true,remember:true});
  f.answer(()=>finding({answer:'Oak counted 372 visitors in May.',evidence:[{source:1,quote:'The Oak Library counted 372 visitors in May.'}]}));
  const read=await f.send('/research How many visitors? https://192.0.2.31/oak',{start});
  assert.match(read.message.content,/372 visitors in May\. \[1\]/,read.error);
  assert.deepEqual([read.questions[0].command,f.calls.length,read.message.spent.requests],['research',1,1]);
  assert.equal(read.message.lookup?.modelId,f.models.openai.id);
  f.answer(()=>finding({source:1,line:1,answer:'taxRate is 0.21.'}));
  const code=await f.send('/code What is taxRate?');
  assert.equal(code.questions.length,0,'Remembered for this chat and model');
  assert.match(code.message.content,/taxRate is 0\.21\. \[1 · line 1\]/,code.error);
  assert.equal(code.message.privateTo,'local-command');
  // The document belonged to a local model, so it gets its own question.
  f.answer(()=>({text:'372 visitors came in May [1].'}));
  const doc=await f.send('/doc How many visitors came?',{start});
  assert.deepEqual(doc.questions.map(question=>question.files),[['visits.txt']]);
  assert.match(doc.message.content,/372 visitors came in May \[1\]/,doc.error);
  assert.equal((await f.send('/doc How many visitors came in May?')).questions.length,0);
  const nothing=await f.send('/doc Any giraffes?');
  assert.deepEqual([nothing.questions.length,/No matching keywords/.test(nothing.message.content)],[0,true]);
  assert.equal(f.calls.length,4);
  assert.doesNotMatch(f.calls.map(call=>call.text).join(),/EARLIERCHAT/);
});

test('A code task in a copy uses the same adapter',{timeout:60000},async t=>{
  const f=await fixture(t);
  await f.use('anthropic');
  f.answer(({checks,text})=>checks?review():/FOLDERTEXT/.test(text)?{text:'It holds the tax rate.'}:{tool:['project_read',{path:'total.js'}]});
  const task=await f.call('agent/tasks',{body:{objective:'Describe total.js',code:{folderId:f.folder.id,command:''},wait:true,timeoutSeconds:50}});
  assert.equal(task.status,200,JSON.stringify(task.json));
  assert.match(JSON.stringify(task.json),/It holds the tax rate/);
  assert.deepEqual(f.calls.map(call=>!!format(call.request)),[false,false,true]);
});

test('A paired phone answers its own question',{timeout:60000},async t=>{
  const f=await fixture(t);
  await f.call('agent/phone-access',{method:'PUT',body:{enabled:true}});
  const {json:{code}}=await f.call('agent/devices/pairing',{body:{}});
  const paired=await f.call('web/pair',{body:{code,deviceName:'Phone'},headers:PHONE});
  const headers={...PHONE,cookie:String(paired.headers['set-cookie']).split(';')[0]};
  f.answer(({checks})=>checks?review():{text:'Hello'});
  const {message,questions}=await f.send('/work Say hello',{headers});
  assert.equal(questions.length,1);
  assert.equal(message.work.state,'review');
  assert.equal((await f.call('task-questions/'+questions[0].id,{body:{approved:true},headers:PHONE})).status,401,'Not without pairing');
});

test('Questions are limited, single use and leave with their chat',async()=>{
  const consent=new TaskConsent(), seen=[];
  const pending=consent.ask({kind:'start'},{notify:question=>{seen.push(question)}});
  assert.deepEqual(consent.answer(seen[0].id,true,true),{approved:true});
  assert.deepEqual(await pending,{approved:true,remember:true});
  assert.equal(consent.answer(seen[0].id,true).expired,true);
  assert.deepEqual(await consent.ask({},{notify:()=>false}),{approved:false,remember:false},'A closed page means no');
  consent.remember('chat','model');
  assert.equal(consent.allows('chat','model'),true);
  assert.equal(consent.allows('chat','model','a.txt'),false);
  consent.forget('chat');
  assert.equal(consent.allows('chat','model'),false);
});

// Recorded with the version before cloud tasks. The digests cover every prompt,
// message and option of ten local calls. Record again only for an intended change.
const BEFORE={calls:'/work /work /work /work /resume /resume /doc /doc /research /code',digest:'0fe9a6063bb12901b34b7b1bf729357504e324bb4e16dd1edb866cc1b33ece36'};
test('A local GGUF gets the same calls as before',{timeout:60000},async t=>{
  const calls=(await localCalls(startServer,t)).map(({tools,...call})=>({...call,tools:tools.map(tool=>tool.function.name)}));
  assert.equal(calls.map(call=>call.command).join(' '),BEFORE.calls);
  assert.equal(createHash('sha256').update(JSON.stringify(calls)).digest('hex'),BEFORE.digest);
});

test('The page asks, remembers, counts and says why on a phone-sized screen',{timeout:90000},async t=>{
  const f=await fixture(t);
  // A pending card can render before its request reaches the mock provider.
  // Give each request its own gate so an early click cannot release the old one.
  const gates=[Promise.withResolvers(),Promise.withResolvers()];
  let next=0;
  f.answer(({checks})=>checks?review():gates[next++].promise);
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:800}}), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(f.url);
  const type=async text=>{await page.locator('#prompt').fill(text);await page.locator('#prompt').press('Enter')};
  const dialog=page.locator('#task-question');
  await type('/work Say hello');
  await dialog.waitFor();
  assert.match(await dialog.innerText(),/Start with Plain chat\?[^]*chat\.example receives[^]*paid allowance[^]*after 60 requests/);
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Cancel');
  const box=await dialog.boundingBox();
  assert.ok(box.x>=0 && box.x+box.width<=380,JSON.stringify(box));
  await page.keyboard.press('Escape');
  await page.locator('#messages .assistant',{hasText:'Nothing was sent to the model'}).waitFor();
  assert.equal(f.calls.length,0);
  await type('/work Say hello');
  await dialog.getByLabel('Don’t ask again for this model in this chat').check();
  await dialog.getByRole('button',{name:'Start'}).click();
  await page.locator('.work-card .activity-count',{hasText:'1 request'}).waitFor();
  gates[0].resolve({text:'Hello there'});
  await page.locator('.work-card[data-status="review"] .work-spent',{hasText:'2 requests · 2,200 tokens'}).waitFor({state:'attached'});
  await type('/work Again');
  await page.waitForFunction(()=>document.querySelectorAll('.work-card').length===2);
  assert.equal(await dialog.isVisible(),false);
  gates[1].resolve({text:'Hello there'});
  await page.locator('.work-card[data-status="review"]').nth(1).waitFor();
  const saved=(await f.store.listChats()).flatMap(chat=>chat.messages).filter(message=>message.work);
  assert.deepEqual(saved.map(message=>message.spent.requests),[2,2],'The count stays with the message');
  assert.deepEqual(errors,[]);
});
