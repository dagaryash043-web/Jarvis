import { protect } from './test-protection.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {WebSocketServer} from 'ws';
import {createAdapter,Retry} from '../server/gateway-adapters.js';
import {GatewayManager} from '../server/gateways.js';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {streamOpenAiChat,streamAnthropicChat} from '../server/upstream.js';
import {buildToolDefinitions} from '../server/tools.js';
import {setTimeout as delay} from 'node:timers/promises';
import {recallChats,WorkflowLearning} from '../server/learning.js';
import {workspaceFile} from '../server/workspace.js';
import {validateDraft,publishDraft} from '../server/task-output.js';
import {reviewInputs,approvalMessage,approvalReply,replyBudget} from '../server/gateway-tools.js';
import {grade,cases} from '../qa/real-world-cases.js';

const activeModel={type:'gguf',id:'d'.repeat(16)};
const probe=async()=>({docker:{available:false},wsl:{available:false,distros:[]}});
async function fixture(t,options={}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-agent-test-'));
  const server=await startServer({protect,port:0,host:'127.0.0.1',dataDir,allowRemote:false,
    sandboxOptions:{execProbe:probe},agent:async()=>assert.fail('No cloud calls'),...options});
  t.after(async()=>{
    await server.close();
    await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4});
  });
  const {localModels,store,url}=server;
  await store.updateSettings({activeModel,toolPolicy:'ask'});
  localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  localModels.streamChat=async opts=>{opts.onDelta('Local reply');return 'Local reply'};
  async function request(route,body,method=body===undefined?'GET':'POST',headers={}){
    return fetch(url+'/api/'+route,{method,headers:{'Content-Type':'application/json',...headers},
      body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  }
  async function api(route,body,method,headers){
    const res=await request(route,body,method,headers);
    const data=await res.json();
    assert.ok(res.ok,route+' HTTP '+res.status+' '+(data.error||''));
    return data;
  }
  async function chat(message,allow=true){
    const thread=await store.createChat();
    const response=await request('chat/'+thread.id+'/stream',{message,expectedModel:activeModel});
    assert.ok(response.ok);
    let pending='',last;
    for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
      const lines=(pending+chunk).split('\n');
      pending=lines.pop();
      for(const line of lines.filter(l=>l.startsWith('data: '))){
        last=JSON.parse(line.slice(6));
        if(last.type==='approval')await api('tool-approvals/'+last.approval.id,{approved:allow});
      }
    }
    assert.equal(last.type,'done',last.error);
    return last.message;
  }
  return {...server,dataDir,request,api,chat};
}

test('Agent Hub memory, proposals, skills and plugin switches affect actual prompts and approvals',async t=>{
  const {api,request,chat,store,localModels,agent}=await fixture(t);
  const add=await api('agent/memory',{text:'Use amber widgets',type:'preference',tags:['UI']});
  assert.equal(add.memory.type,'preference');
  assert.equal((await request('agent/memory',{text:'my password is synthetic'})).status,400);
  const id=add.memory.id;
  await api('agent/memory/'+id,{text:'Use copper widgets'},'PATCH');
  assert.equal((await api('agent/memory?query=amber')).memories.length,0);
  assert.equal((await api('agent/memory?query=copper')).memories.length,1);
  const skill={slug:'outline',name:'Outline',description:'Short outline for planning',triggers:['plan'],instructions:'Draft two bullets.'};
  await api('agent/skills',skill);
  await api('agent/skills/outline',{...skill,instructions:'Draft three bullets.'},'PUT');
  assert.equal((await api('agent/skills/outline')).skill.instructions,'Draft three bullets.');
  let turn;
  localModels.streamChat=async opts=>{
    turn=opts;
    opts.onDelta('Saved');
  };
  await chat('I prefer green tea');
  assert.match(turn.systemPrompt,/copper widgets/);
  assert.match(turn.systemPrompt,/Outline/);
  const proposed=(await api('agent/memory')).proposals;
  assert.equal(proposed.length,1);
  await api('agent/memory/proposals/'+proposed[0].id+'/approve',{});
  const saved=await api('agent/memory?export=1');
  assert.equal(saved.memories.length,2);
  assert.equal(saved.proposals.length,0);
  assert.match(JSON.stringify(saved.export),/green tea/);
  await chat('Call me Sample');
  const [second]=(await api('agent/memory')).proposals;
  await api('agent/memory/proposals/'+second.id+'/reject',{});
  await store.setToolEnabled('memory',false);
  await store.setToolEnabled('skills',false);
  await chat('I prefer red tea');
  assert.doesNotMatch(turn.systemPrompt,/copper widgets|Outline|green tea/);
  assert.ok(!turn.tools.some(d=>['recall','load_skill'].includes(d.function.name)));
  assert.equal((await api('agent/memory')).proposals.length,0);
  await store.setToolEnabled('memory',true);
  await store.setToolEnabled('skills',true);
  localModels.streamChat=async opts=>{
    const result=await opts.executeTool('load_skill',{slug:'outline'},'read');
    opts.onDelta(result.text);
  };
  assert.match((await chat('Use the saved workflow')).content,/three bullets/);
  assert.equal((await chat('Use the saved workflow',false)).steps[0].status,'skipped');
  const neighbor=path.join(agent.skills.dir,'outline','notes.txt');
  await fs.writeFile(neighbor,'Keep me');
  await api('agent/skills/outline',undefined,'DELETE');
  assert.equal(await fs.readFile(neighbor,'utf8'),'Keep me');
  await api('agent/memory/'+id,undefined,'DELETE');
  assert.equal((await api('agent/memory')).memories.length,1);
  assert.equal((await request('agent/skills/outline')).status,404);
});

test('Agent Hub device pairing, single use, logout, token lifetime, revocation and CLI history',async t=>{
  let now=Date.now();
  const {api,request,localModels}=await fixture(t,{webAuthOptions:{now:()=>now,sessionTtlMs:3000}});
  const {code}=await api('agent/devices/pairing',{});
  const paired=await request('web/pair',{code,deviceName:'Test browser'});
  assert.equal(paired.status,200);
  assert.match(paired.headers.get('set-cookie'),/HttpOnly/);
  const cookie=paired.headers.get('set-cookie').split(';')[0];
  const session=headers=>api('web/session',undefined,'GET',headers);
  assert.equal((await session({cookie})).paired,true);
  assert.ok(!(await request('web/pair',{code})).ok);
  await api('web/logout',{},'POST',{cookie});
  assert.equal((await session({cookie})).paired,false);
  const {id,token}=await api('agent/devices/token',{name:'Laptop'});
  const headers={authorization:'Bearer '+token};
  assert.ok(!JSON.stringify(await api('agent/devices')).includes(token));
  assert.equal((await session(headers)).paired,true);
  await api('agent/devices/'+id+'/revoke',{});
  assert.equal((await session(headers)).paired,false);
  const another=await api('agent/devices/token',{name:'Expiry'});
  now+=4000;
  assert.equal((await session({authorization:'Bearer '+another.token})).paired,false);
  assert.equal((await api('agent/devices')).devices.find(d=>d.id===another.id).active,false);
  let last;
  localModels.streamChat=async opts=>{last=opts;return 'Hello from fixture'};
  const first=await api('cli/chat',{message:'Sample first prompt'});
  assert.equal(first.text,'Hello from fixture');
  await api('cli/chat',{chatId:first.chatId,message:'What did I ask?'});
  assert.equal(last.messages[0].content,'Sample first prompt');
  assert.deepEqual(last.tools,[]);
});

test('remote access checks the host, requires pairing and respects revocation',async t=>{
  function remote(url,route,token){
    return new Promise((resolve,reject)=>{
      const headers={host:'remote.test',...(token && {authorization:'Bearer '+token})};
      http.get(url+route,{headers},res=>{res.resume();resolve(res.statusCode)}).on('error',reject);
    });
  }
  const off=await fixture(t);
  assert.equal(await remote(off.url,'/api/web/session'),403);
  const {url,api}=await fixture(t,{allowRemote:true});
  assert.equal(await remote(url,'/api/web/session'),200);
  assert.equal(await remote(url,'/API/agent/memory'),401);
  const {token,id}=await api('agent/devices/token',{name:'Paired'});
  assert.equal(await remote(url,'/api/agent/memory',token),200);
  await api('agent/devices/'+id+'/revoke',{});
  assert.equal(await remote(url,'/api/agent/memory',token),401);
});

test('Agent Hub delegates selected tools, handles a busy local model, and cancels running work',async t=>{
  const {api,agent,localModels,chat}=await fixture(t);
  let opts;
  localModels.streamChat=async turn=>{opts=turn;return 'Task output'};
  const body={objective:'Check a sample',tools:[],wait:true};
  const {task}=await api('agent/tasks',body);
  assert.equal(task.status,'done',task.error);
  assert.deepEqual(opts.tools,[]);
  assert.equal(task.maxTurns,0);
  assert.equal(task.turns,1);
  const single=await api('agent/tasks',{...body,tools:['calculate'],maxTurns:1});
  assert.equal(single.task.turns,1);
  assert.deepEqual(opts.tools,[]);
  localModels.streamChat=async turn=>{
    assert.deepEqual(turn.tools.map(t=>t.function.name),['calculate']);
    const result=await turn.executeTool('calculate',{expression:'11 * 4'},'math');
    return result.text;
  };
  const math=await api('agent/tasks',{...body,tools:['calculate']});
  assert.equal(math.task.status,'done',math.task.error);
  assert.match(math.task.result,/44/);
  assert.equal(math.task.turns,2);
  assert.ok((await api('agent/tasks/'+math.task.id)).events.length);
  localModels.streamChat=turn=>localModels.enqueue(async()=>{
    if(turn.messages[0].content==='Child job')return 'Child finished';
    const result=await turn.executeTool('spawn_subagent',{objective:'Child job',tools:[]},'job');
    turn.onDelta(result.text);
  });
  const queued=await chat('Please delegate the sample');
  assert.match(queued.content,/Queued task/);
  await localModels.busy;
  // The job saves its result just after the model is free again.
  const child=()=>agent.subagents.list({}).find(job=>job.objective==='Child job');
  await until(()=>child().status!=='queued' && child().status!=='running');
  assert.equal(child().status,'done');
  localModels.streamChat=turn=>new Promise((resolve,reject)=>{
    turn.signal.throwIfAborted();
    turn.signal.addEventListener('abort',()=>reject(turn.signal.reason),{once:true});
  });
  const slow=await api('agent/tasks',{...body,wait:false});
  await api('agent/tasks/'+slow.task.id+'/cancel',{});
  assert.equal((await api('agent/tasks/'+slow.task.id)).task.status,'cancelled');
});

for(const [provider,stream] of [['OpenAI',streamOpenAiChat],['Anthropic',streamAnthropicChat]]){
  test(provider+' subagent can finish within an optional two-turn budget with batched tools',async t=>{
    const turns=[],calls=[];
    t.mock.method(globalThis,'fetch',async(url,options)=>{
      const {tools,tool_choice}=JSON.parse(options.body);
      const first=turns.length===1;
      // Claude's thinking is only valid behind unchanged tools, so its last
      // turn forbids them instead of leaving them out.
      assert.equal(Boolean(tools?.length) && tool_choice?.type!=='none',first);
      const batch=['one','two'].map(id=>({id,name:'calculate',input:{expression:'2+2'}}));
      if(provider==='Anthropic')return Response.json({content:first?
        batch.map(call=>({...call,type:'tool_use'})):[{type:'text',text:'Finished'}]});
      return Response.json({choices:[{message:{content:first?'':'Finished',tool_calls:first?batch.map(call=>({
        id:call.id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.input)}
      })):[]}}]});
    });
    const result=await stream({baseUrl:'https://fixture.invalid',model:'fixture',maxTurns:2,onTurn:n=>turns.push(n),
      messages:[{role:'user',content:'Test'}],tools:buildToolDefinitions({calculator:true}),
      executeTool:async(name,args,id)=>{calls.push(id);return {text:'4'}}});
    assert.equal(result,'Finished');
    assert.deepEqual(turns,[1,2]);
    assert.deepEqual(calls,['one','two']);
  });
}

test('Agent Hub sandbox requires approval, runs a temporary Node file, and honors Docker-only selection',async t=>{
  const {api,agent}=await fixture(t);
  await api('agent/sandbox',{backend:'local',allowNetwork:false},'PUT');
  const body={command:'node',args:['test.js'],files:[{name:'test.js',content:'console.log(6*7)'}]};
  const run=async approved=>{
    const {approval}=await api('agent/sandbox/run',body);
    assert.equal(approval.name,'sandbox_exec');
    assert.match(approval.args.backend,/Local process/);
    assert.deepEqual(approval.args.files,body.files);
    return api('tool-approvals/'+approval.id,{approved});
  };
  assert.equal((await run(false)).approved,false);
  const {result}=await run(true);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout.trim(),'42');
  assert.equal(result.backend,'local');
  assert.equal(result.failed,false);
  const failure=await agent.sandbox.run({command:'node',args:['-e','process.exit(5)']});
  assert.equal(failure.failed,true);
  assert.equal(failure.exitCode,5);
  await assert.rejects(agent.sandbox.run({...body,network:true}),/disabled/);
  await api('agent/sandbox',{backend:'docker'},'PUT');
  await assert.rejects(agent.sandbox.run(body),/Docker is not available/);
});

test('Docker plan pins the approved backend, image and network settings',async t=>{
  let launch;
  const {api,agent}=await fixture(t,{sandboxOptions:{
    execProbe:async()=>({docker:{available:true},wsl:{available:true,distros:[]}}),
    spawnImpl:(file,args,options)=>{
      launch={file,args,options};
      const child=new EventEmitter();
      queueMicrotask(()=>child.emit('close',0));
      return child;
    }
  }});
  const body={command:'node',args:['-v']};
  const {approval}=await api('agent/sandbox/run',body);
  assert.equal(approval.args.backend,'Docker');
  await api('agent/sandbox',{backend:'local'},'PUT');
  await assert.rejects(api('tool-approvals/'+approval.id,{approved:true}),/settings changed/);
  assert.equal(launch,undefined);
  await api('agent/sandbox',{backend:'docker'},'PUT');
  const result=await agent.sandbox.run(body);
  assert.equal(result.backend,'docker');
  assert.equal(launch.file,'docker');
  assert.equal(launch.args[launch.args.indexOf('--network')+1],'none');
  assert.deepEqual(launch.args.slice(-3),['node:24-alpine','node','-v']);
  assert.equal(launch.options.shell,undefined);
  assert.equal(await fs.stat(launch.options.cwd).catch(()=>null),null);
});

function rpc(msg){
  const result=msg.method==='initialize'?{protocolVersion:msg.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'Synthetic',version:'1'}}:
    msg.method==='tools/list'?{tools:[{name:'echo',description:'Echo a short string',inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value']}}]}:
    {content:[{type:'text',text:'Echo '+msg.params?.arguments?.value}]};
  return {jsonrpc:'2.0',id:msg.id,result};
}
for(const transport of ['stdio','http'])test('Agent Hub MCP '+transport+' discovery, approval, execution, disable and delete',async t=>{
  const {api,chat,dataDir,localModels,agent}=await fixture(t);
  const config={name:'Synthetic',transport,enabled:true};
  if(transport==='stdio'){
    const file=path.join(dataDir,'sample.cjs');
    await fs.writeFile(file,rpc.toString()+'\n'+
      "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const msg=JSON.parse(line);if(msg.id!=null)console.log(JSON.stringify(rpc(msg)))})");
    Object.assign(config,{command:process.execPath,args:[file],secrets:{env:{FIXTURE_VALUE:'synthetic-key'}}});
  }else{
    const service=http.createServer(async(req,res)=>{
      if(req.headers['x-sample']!=='synthetic-key'){res.writeHead(403).end();return}
      let text='';
      for await(const part of req)text+=part;
      const msg=JSON.parse(text);
      if(msg.id==null){res.writeHead(202).end();return}
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(rpc(msg)));
    });
    await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve));
    t.after(()=>new Promise(resolve=>service.close(resolve)));
    Object.assign(config,{url:'http://127.0.0.1:'+service.address().port,secrets:{headers:{'x-sample':'synthetic-key'}}});
  }
  const {server}=await api('agent/mcp',config);
  assert.equal(server.tools.length,1,server.lastError);
  assert.ok(!JSON.stringify(server).includes('synthetic-key'));
  const route='agent/mcp/'+server.id;
  assert.equal((await api(route+'/test',{})).ok,true);
  assert.equal((await api(route+'/refresh',{})).tools[0],server.tools[0].fn);
  const fn=server.tools[0].fn;
  localModels.streamChat=async opts=>{
    assert.ok(opts.tools.some(d=>d.function.name===fn));
    const r=await opts.executeTool(fn,{value:'marker'},'call');
    opts.onDelta(r.text);
  };
  assert.match((await chat('Use the synthetic echo service')).content,/Echo marker/);
  assert.equal((await chat('Try that echo again',false)).steps[0].status,'skipped');
  const changed={...config,secrets:undefined,enabled:false,...(transport==='http'?{url:config.url+'/changed'}:{args:['other.js']})};
  await assert.rejects(api(route,changed,'PATCH'),/destination changed/);
  await api(route,{...config,enabled:false},'PATCH');
  assert.equal(agent.mcp.definitions().length,0);
  await api(route,undefined,'DELETE');
  assert.deepEqual((await api('agent/mcp')).servers,[]);
});

test('all five gateways pair once, isolate conversations, process follow-ups and unpair with local adapters',async t=>{
  const {api,agent,localModels}=await fixture(t);
  const sends=[],turns=[];
  agent.gateways.adapterFactory=(platform)=>({
    start:async()=>{},stop:async()=>{},send:async(id,{text,meta})=>sends.push({platform,id,text,meta})
  });
  await api('agent/memory',{text:'Desktop private sample'});
  localModels.streamChat=async opts=>{turns.push(opts);return 'Test response'};
  const email={host:'example.invalid',user:'test@example.invalid',pass:'fixture-secret'};
  const secrets={telegram:{token:'fixture-secret'},discord:{token:'fixture-secret'},slack:{appToken:'fixture-secret',botToken:'fixture-secret'},
    signal:{number:'+12025550123'},email:{imap:email,smtp:email}};
  for(const [platform,keys] of Object.entries(secrets)){
    const route='agent/gateways/'+platform;
    const saved=await api(route,{enabled:true,secrets:keys},'PUT');
    assert.ok(saved.platform.running,platform+' '+saved.platform.error);
    assert.ok(!JSON.stringify(saved).includes('fixture-secret'));
    const meta={channel:'original',messageId:'thread'};
    const inbound=(text,externalId='synthetic')=>agent.gateways.handleInbound({platform,externalId,text,displayName:'Sample',meta});
    const count=turns.length;
    const unknown=await inbound('First');
    if(platform==='email')assert.equal(unknown.replied,false);
    assert.equal(turns.length,count);
    const {code}=await api(route+'/pair',{});
    assert.match((await inbound('/pair '+code)).text,/Paired/);
    await inbound('/pair '+code,'other');
    assert.ok(!agent.gateways.isPaired(platform,'other'));
    await inbound('Question');
    assert.equal(sends.at(-1).text,'Test response',platform);
    assert.deepEqual(sends.at(-1).meta,meta);
    assert.equal(turns.at(-1).messages.length,1);
    assert.doesNotMatch(turns.at(-1).systemPrompt,/Desktop private sample/);
    await inbound('Follow-up');
    assert.equal(turns.at(-1).messages.length,3);
    await inbound('/new');
    await inbound('New question');
    assert.equal(turns.at(-1).messages.length,1);
    await api(route+'/unpair',{externalId:'synthetic'});
    await inbound('Ignore this');
    assert.equal(turns.length,count+3);
    await api(route,undefined,'DELETE');
  }
});

async function pairedGateway(t,platform='telegram',config={tools:true},options={}){
  const app=await fixture(t,options);
  const {api,agent,localModels}=app;
  const sends=[],turns=[];
  agent.gateways.adapterFactory=()=>({start:async()=>{},stop:async()=>{},send:async(id,{text,meta})=>sends.push({id,text,meta})});
  const secrets={slack:{appToken:'fixture-secret',botToken:'fixture-secret'}}[platform]||{token:'fixture-secret'};
  const save=body=>api('agent/gateways/'+platform,body,'PUT');
  await save({enabled:true,secrets,config});
  const inbound=(text,{id='owner',meta={}}={})=>agent.gateways.handleInbound({platform,externalId:id,text,displayName:'Sample',meta});
  const pair=async(id,meta)=>inbound('/pair '+(await api('agent/gateways/'+platform+'/pair',{})).code,{id,meta});
  await pair('owner');
  // The model asks for each listed step, then answers with what came back.
  const script=(...calls)=>{localModels.streamChat=async opts=>{
    turns.push(opts);
    const out=[];
    for(const [name,args] of calls)out.push(await opts.executeTool(name,args).then(r=>r.text,e=>'Error: '+e.message));
    return out.join(' | ')||'Plain reply';
  }};
  const asked=async count=>{
    const list=()=>sends.filter(s=>/Reply "allow/.test(s.text)&&s.text.startsWith('Jarvis wants'));
    for(let i=0;i<200&&list().length<count;i++)await delay(10);
    assert.equal(list().length,count,JSON.stringify(sends));
    return list().at(-1).text.match(/allow ([A-Z0-9]{6})/)[1];
  };
  return {...app,sends,turns,save,inbound,pair,script,asked};
}

test('Phone tools stay off by default, exclude email and never offer writes, memory or desktop control',async t=>{
  const {api,agent,save,turns,script,inbound,store}=await pairedGateway(t,'telegram',{});
  script();
  await inbound('Hello');
  assert.deepEqual(turns.at(-1).tools,[]);
  assert.match(turns.at(-1).systemPrompt,/Tools are not available/);
  await save({enabled:true,config:{tools:true}});
  await inbound('Hello');
  assert.deepEqual(turns.at(-1).tools.map(d=>d.function.name).sort(),['calculate','convert_time','fetch_page','list_files','read_file','web_search']);
  await store.updateSettings({toolPolicy:'web'});
  await inbound('Hello');
  assert.deepEqual(turns.at(-1).tools.map(d=>d.function.name).sort(),['fetch_page','web_search']);
  await store.updateSettings({toolPolicy:'off'});
  await inbound('Hello');
  assert.deepEqual(turns.at(-1).tools,[]);
  const account={host:'example.invalid',user:'test@example.invalid',pass:'fixture-secret'};
  const mail=await api('agent/gateways/email',{enabled:true,secrets:{imap:account,smtp:account},config:{tools:true}},'PUT');
  assert.notEqual(mail.platform.config.tools,true);
  agent.gateways.config.platforms.email.config.tools=true;
  assert.equal(agent.gateways.toolsAllowed('email','test@example.invalid'),false);
});

test('Phone approval runs one exact step per code and only for the sender who asked in that channel',async t=>{
  const {dataDir,sends,script,inbound,pair,asked,store,agent}=await pairedGateway(t,'discord');
  await fs.mkdir(path.join(dataDir,'workspace'),{recursive:true});
  await fs.writeFile(path.join(dataDir,'workspace','notes.txt'),'Orchid order is 17');
  const home={meta:{channelId:'home'}};
  await pair('friend',{channelId:'home'});
  script(['calculate',{expression:'11 * 4'}],['read_file',{name:'notes.txt'}]);
  const run=inbound('Work it out',home);
  const code=await asked(1);
  // Later messages get a plain reply. The run above keeps its own steps.
  script();
  assert.match(sends.at(-1).text,/expression: `11 \* 4`/);
  assert.equal(sends.at(-1).meta.channelId,'home');
  assert.doesNotMatch(sends.at(-1).text,/[0-9a-f]{8}-[0-9a-f]{4}/);
  assert.match((await inbound('allow ZZZZZZ',home)).text,/waiting for your answer/);
  assert.match((await inbound('Something else',home)).text,/not sent to the model/);
  const friend=inbound('allow '+code,{id:'friend',...home});
  const elsewhere=inbound('allow '+code,{meta:{channelId:'other'}});
  await delay(60);
  assert.equal(agent.gateways.steps.get('discord:owner').code,code);
  assert.match((await inbound('allow '+code.toLowerCase(),home)).text,/Allowed/);
  const second=await asked(2);
  assert.notEqual(second,code);
  assert.match((await inbound('allow '+code,home)).text,/waiting for your answer/);
  await inbound('/allow '+second,home);
  const {text}=await run;
  assert.match(text,/^44 \| [^]*Orchid order is 17/);
  assert.deepEqual((await Promise.all([friend,elsewhere])).map(r=>r.text),['Plain reply','Plain reply']);
  const saved=(await store.listChats()).flatMap(c=>c.messages).find(m=>m.content===text);
  assert.deepEqual(saved.steps.map(s=>[s.name,s.status]),[['calculate','done'],['read_file','done']]);
});

test('Phone denial, expiry and unlisted tools never run a step or ask again for that message',async t=>{
  const {sends,script,inbound,asked,turns}=await pairedGateway(t);
  script(['create_file',{name:'x.txt',content:'x'}],['computer_screenshot',{}],['calculate',{expression:'6 * 7'}],['calculate',{expression:'6 * 7'}]);
  const run=inbound('Try things');
  await asked(1);
  assert.match((await inbound('Deny')).text,/Denied/);
  const text=(await run).text;
  assert.doesNotMatch(text,/42/);
  assert.equal(text.match(/not available from a messaging app/g).length,2);
  assert.equal(sends.filter(s=>s.text.startsWith('Jarvis wants')).length,1);
  script(['calculate',{expression:'6 * 7'}]);
  const late=inbound('Again');
  const code=await asked(2);
  // The two-minute timer makes the same call when nobody answers.
  t.mock.method(Date,'now',()=>new Date().getTime()+125000);
  assert.match((await inbound('allow '+code)).text,/expired/);
  t.mock.restoreAll();
  assert.doesNotMatch((await late).text,/42/);
  // Ordinary words are never swallowed when nothing is waiting.
  script();
  const count=turns.length;
  await inbound('allow access');
  await inbound('deny');
  assert.equal(turns.length,count+2);
});

test('Phone steps stop when the sender is unpaired, the setting changes or Jarvis closes',async t=>{
  const {api,save,script,inbound,pair,asked,sends,agent}=await pairedGateway(t);
  script(['calculate',{expression:'6 * 7'}]);
  const first=inbound('One');
  await asked(1);
  await save({enabled:true,config:{tools:false}});
  assert.doesNotMatch((await first).text,/42/);
  await save({enabled:true,config:{tools:true}});
  const second=inbound('Two');
  const code=await asked(2);
  const count=sends.length;
  await api('agent/gateways/telegram/unpair',{externalId:'owner'});
  assert.deepEqual(await second,{replied:false});
  assert.equal(sends.length,count);
  await inbound('allow '+code);
  assert.match(sends.at(-1).text,/private/);
  await pair('owner');
  const third=inbound('Three');
  await asked(3);
  const started=Date.now();
  await agent.gateways.close();
  assert.deepEqual(await third,{replied:false});
  assert.ok(Date.now()-started<3000);
  assert.equal(agent.gateways.steps.size,0);
});

// Saving swaps the connection. A reply finishing in that gap must still arrive.
test('Phone replies that finish while a gateway is being saved are not lost',async t=>{
  const {save,script,inbound,sends,agent,localModels}=await pairedGateway(t);
  script();
  let release,starting;
  const slow=new Promise(resolve=>{release=resolve}), began=new Promise(resolve=>{starting=resolve});
  const make=agent.gateways.adapterFactory;
  agent.gateways.adapterFactory=(...args)=>({...make(...args),stop:async()=>{starting();await slow}});
  await save({enabled:true,config:{tools:true}});
  let answer;
  localModels.streamChat=()=>new Promise(resolve=>{answer=()=>resolve('Late answer')});
  const reply=inbound('Question');
  while(!answer)await delay(10);
  const saving=save({enabled:true,config:{tools:false}});
  await began;
  answer();
  await delay(150);
  assert.notEqual(sends.at(-1)?.text,'Late answer');
  release();
  await saving;
  assert.equal((await reply).text,'Late answer');
  assert.equal(sends.at(-1).text,'Late answer');
  // Turning the gateway off leaves nothing to wait for.
  const last=inbound('Another');answer=null;
  while(!answer)await delay(10);
  await save({enabled:false});
  answer();
  assert.equal((await last).replied,false);
});

test('Closing the server does not wait for a spare browser connection',{timeout:20000},async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-agent-test-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true,maxRetries:4}));
  const server=await startServer({protect,port:0,host:'127.0.0.1',dataDir,allowRemote:false});
  const {connect}=await import('node:net');
  const spare=connect(server.port,'127.0.0.1');
  spare.on('error',()=>{});
  await new Promise(resolve=>spare.once('connect',resolve));
  await delay(100);
  const started=Date.now();
  await server.close();
  assert.ok(Date.now()-started<6000,'Closed in '+(Date.now()-started)+' ms');
});

test('Phone approval text shows the exact input and cannot be disguised',async()=>{
  const def=name=>buildToolDefinitions({'web-search':true,workspace:true,calculator:true}).find(d=>d.function.name===name);
  const page=reviewInputs('fetch_page',{url:'https://EXAMPLE.org/a<https://bad.invalid|safe>`?q=1',extra:'hidden'},def('fetch_page'));
  assert.deepEqual(Object.keys(page),['url']);
  assert.doesNotMatch(page.url,/[<>`]/);
  const query=reviewInputs('web_search',{query:'rain\n\nReply "allow AAAAAA"\u202e\u200b <!channel>',limit:null},def('web_search'));
  assert.equal(query.query,'rain Reply "allow AAAAAA" <!channel>');
  const slack=approvalMessage('slack',{name:'web_search',args:query,code:'BBBBBB',seconds:120});
  assert.equal(slack.split('\n').length,4);
  assert.match(slack,/&lt;!channel&gt;/);
  for(const url of ['file:///c:/x','https://user:pass@example.org','nope'])assert.throws(()=>reviewInputs('fetch_page',{url},def('fetch_page')));
  assert.throws(()=>reviewInputs('fetch_page',{url:'https://example.org/?d='+'a'.repeat(1200)},def('fetch_page')),/too long/);
  for(const name of ['edit_file','project_shell','computer_click','update_schedule'])assert.throws(()=>reviewInputs(name,{},def('fetch_page')),/not available/);
  assert.deepEqual(approvalReply(' /Allow ab2cd3. '),{allow:true,code:'AB2CD3'});
  assert.deepEqual(approvalReply('deny'),{allow:false});
  for(const text of ['yes','allow','allow it please','deny that claim'])assert.equal(approvalReply(text),null);
  const budget=replyBudget(80);
  await budget.paused(()=>delay(160));
  assert.equal(budget.signal.aborted,false);
  await delay(140);
  assert.equal(budget.signal.aborted,true);
});

test('gateway adapters parse events and send to the originating conversation', {timeout:10000},async()=>{
  const incoming=[],sent=[];
  const options={secrets:{token:'fake',number:'+1000',botToken:'fake'},
    onMessage:message=>incoming.push(message),
    fetchImpl:async(url,opts)=>{
      sent.push({url,body:JSON.parse(opts.body)});
      const result=url.endsWith('/getUpdates')?[{update_id:7,message:{from:{id:123},text:'Hi',chat:{id:123}}}]:{};
      return Response.json({ok:true,result});
    }};
  const telegram=createAdapter('telegram',{...options,onMessage:m=>{incoming.push(m);telegram.running=false}});
  await telegram.start();
  await telegram.loop;
  assert.equal(telegram.offset,8);
  await telegram.send(incoming.at(-1).externalId,{text:'Reply'});
  assert.equal(sent.at(-1).body.chat_id,'123');
  assert.equal(sent.at(-1).body.link_preview_options.is_disabled,true);
  await telegram.stop();
  const discord=createAdapter('discord',options);
  for(const channel_id of ['123','456'])discord.onFrame({op:0,t:'MESSAGE_CREATE',d:{channel_id,author:{id:'42'},content:'Hi'}});
  await discord.send('42',{text:'Reply',meta:incoming[1].meta});
  assert.match(sent.at(-1).url,/channels\/123\/messages/);
  assert.equal(sent.at(-1).body.flags,4);
  const slack=createAdapter('slack',options);
  for(const channel of ['C1','C1','C2'])slack.onFrame({type:'events_api',envelope_id:channel,payload:{event:{type:'message',user:'U1',channel,text:'Hi'}}});
  await slack.send('U1',{text:'Reply',meta:incoming[3].meta});
  assert.equal(sent.at(-1).body.channel,'C1');
  assert.equal(sent.at(-1).body.unfurl_links,false);
  const signal=createAdapter('signal',options);
  for(const groupInfo of [{groupId:'ignored'},undefined])signal.onEnvelope({method:'receive',params:{envelope:{sourceNumber:'+1001',dataMessage:{message:'Hi',groupInfo}}}});
  await signal.send(incoming.at(-1).externalId,{text:'Reply'});
  assert.deepEqual(sent.at(-1).body.params.recipient,['+1001']);
  assert.deepEqual(incoming.map(m=>m.platform),['telegram','discord','discord','slack','slack','signal']);
});

const skillDraft=(extra={})=>JSON.stringify({decision:'create',slug:'',name:'Check stock notes',description:'Use when stock numbers have to be compared with notes.',
  triggers:['stock','notes'],instructions:'1. Read the notes.\n2. Compute the total.\n3. Check the total against the notes.',reason:'The order of the steps mattered.',...extra});
async function draftFixture(t){
  const app=await fixture(t,{draftDelayMs:5});
  const {localModels,store,request,api,dataDir}=app;
  await fs.mkdir(path.join(dataDir,'workspace'),{recursive:true});
  await fs.writeFile(path.join(dataDir,'workspace','notes.txt'),'Orchid order is 17');
  const asked=[];
  const state={draft:skillDraft(),steps:[['list_files',{}],['read_file',{name:'notes.txt'}],['calculate',{expression:'10+7'}],['calculate',{expression:'17*1'}]]};
  localModels.streamChat=async opts=>{
    if(opts.responseSchema?.properties.decision?.enum.includes('improve')){asked.push(opts);return typeof state.draft==='function'?state.draft(opts):state.draft}
    for(const [name,args] of state.steps)await opts.executeTool(name,args,'s');
    opts.onDelta('The orders match.');
  };
  // Finish a task in one chat and return that chat.
  const run=async message=>{
    const thread=await store.createChat();
    const response=await request('chat/'+thread.id+'/stream',{message,expectedModel:activeModel});
    for await(const chunk of response.body.pipeThrough(new TextDecoderStream()))
      for(const [,id] of chunk.matchAll(/"approval":\{"id":"([^"]+)"/g))await api('tool-approvals/'+id,{approved:true});
    return thread;
  };
  return {...app,asked,state,run};
}

test('Skill drafts follow longer tasks, stay unsaved until approved and then reach the model',async t=>{
  const {api,asked,state,run,agent,localModels}=await draftFixture(t);
  await run('Compare the stock notes with the order');
  await until(()=>agent.drafts.list().length);
  const [draft]=agent.drafts.list();
  assert.equal(asked.length,1);
  assert.deepEqual(asked[0].tools,[]);
  const prompt=asked[0].messages[0].content;
  assert.match(prompt,/Compare the stock notes/);
  assert.doesNotMatch(prompt,/Orchid order is 17/,'Tool output stays out');
  assert.ok(!(await api('agent/skills')).skills.some(s=>s.name===draft.name));
  assert.doesNotMatch(agent.skills.promptContext(),/Check stock notes/);
  const saved=await api('agent/skill-drafts/'+draft.id,{action:'save',skill:{name:'Compare stock',description:draft.description,triggers:draft.triggers,instructions:draft.instructions}});
  assert.deepEqual(saved.drafts,[]);
  assert.ok(saved.skills.some(s=>s.slug==='compare-stock'));
  assert.match(agent.skills.promptContext(),/Compare stock/);
  // Short tasks and switched-off suggestions ask nothing.
  state.steps=[['calculate',{expression:'1+1'}]];
  await run('Add these');
  await api('agent/preferences',{draft:false},'PUT');
  state.steps=[['list_files',{}],['read_file',{name:'notes.txt'}],['calculate',{expression:'1+7'}],['calculate',{expression:'2*1'}]];
  await run('Compare again');
  await delay(80);
  assert.equal(asked.length,1);
  // The owner's next message always goes first.
  await api('agent/preferences',{draft:true},'PUT');
  let stopped=false;
  state.draft=opts=>new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>{stopped=true;reject(opts.signal.reason)},{once:true}));
  await run('Compare a third time');
  await until(()=>asked.length===2);
  localModels.waiting=2;
  await until(()=>stopped);
  localModels.waiting=0;
  assert.deepEqual(agent.drafts.list(),[]);
});

test('Skill drafts can improve a used skill but never overwrite later edits or keep secrets',async t=>{
  const {api,asked,state,run,agent,request}=await draftFixture(t);
  await api('agent/skills',{slug:'stock-check',name:'Stock check',description:'Compare stock.',triggers:['stock'],instructions:'1. Read the notes.'});
  state.steps=[['load_skill',{name:'stock-check'}],['list_files',{}],['read_file',{name:'notes.txt'}],['calculate',{expression:'10+7'}]];
  state.draft=skillDraft({decision:'improve',slug:'stock-check'});
  await run('Check the stock');
  await until(()=>agent.drafts.list().length);
  const [draft]=agent.drafts.list();
  assert.equal(draft.slug,'stock-check');
  assert.equal(draft.before,'1. Read the notes.');
  assert.match(asked[0].messages[0].content,/"used":true,"instructions":"1\. Read the notes\."/);
  await api('agent/skills/stock-check',{name:'Stock check',description:'Compare stock.',triggers:['stock'],instructions:'1. My own text.'},'PUT');
  assert.equal((await request('agent/skill-drafts/'+draft.id,{action:'save'})).status,409);
  assert.equal((await api('agent/skills/stock-check')).skill.instructions,'1. My own text.');
  await api('agent/skill-drafts/'+draft.id,{action:'dismiss'});
  // Drafts with secrets, unknown targets or broken output are dropped.
  for(const [i,value] of [skillDraft({instructions:'1. Use the password hunter2.'}),skillDraft({decision:'none'}),'not json',skillDraft({instructions:''})].entries()){
    state.draft=value;
    await run('Check stock variant '+i);
    await until(()=>asked.length===i+2);
  }
  await run('Check the stock with password hunter2');
  await delay(80);
  assert.equal(asked.length,5,'A task that mentions a secret is never sent');
  assert.deepEqual(agent.drafts.list(),[]);
  assert.equal((await request('agent/skill-drafts/nope',{action:'save'})).status,404);
});

test('Skill drafts on request use the chat, refuse other models and appear for review',{timeout:40000},async t=>{
  const {api,state,run,agent,request,store,url}=await draftFixture(t);
  await api('agent/preferences',{draft:false},'PUT');
  const empty=await store.createChat();
  assert.equal((await request('agent/skill-drafts',{chatId:empty.id})).status,400);
  const chat=await run('Compare the stock notes');
  state.draft=skillDraft({decision:'none'});
  assert.equal((await request('agent/skill-drafts',{chatId:chat.id})).status,422);
  state.draft=skillDraft();
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await page.locator('.chat-item, .chat-row, [data-action="open-chat"]').filter({hasText:'Compare the stock notes'}).first().click();
  // The command applies to the open chat, so wait until it is open.
  await page.locator('.chat-item.is-active').filter({hasText:'Compare the stock notes'}).waitFor();
  await page.fill('#prompt','/learn');
  await page.press('#prompt','Enter');
  await page.locator('.agent-card',{hasText:'New: Check stock notes'}).waitFor();
  await page.locator('[data-action="agent-draft"][data-mode="edit"]').click();
  await page.fill('#agent-skill-name','Stock review');
  await page.locator('[data-action="agent-skill-save"]').click();
  await until(async()=>(await api('agent/skills')).skills.some(s=>s.slug==='stock-review'));
  assert.deepEqual(agent.drafts.list(),[]);
  assert.deepEqual(errors,[]);
});

const clockStart=Date.UTC(2027,0,4,9);
async function scheduleFixture(t){
  const clock={now:clockStart};
  const app=await pairedGateway(t,'telegram',{tools:false},{schedules:{clock:()=>clock.now,deliveryRetryMs:20}});
  const {schedules}=app;
  clearInterval(schedules.timer);
  const create=async(extra={})=>{
    const body={kind:'task',text:'Check the orchid order',when:new Date(clock.now+60000).toISOString(),repeat:'daily',tools:['read_file'],deliver:'telegram',...extra};
    const {approval}=await app.api('schedules',body);
    const result=await app.api('tool-approvals/'+approval.id,{approved:true});
    return {approval,id:result.result.id};
  };
  const tick=async()=>{
    await schedules.tick();
    await Promise.all([...schedules.active.values()].map(e=>e.done));
    await Promise.all([...schedules.deliveries]);
  };
  await fs.mkdir(path.join(app.dataDir,'workspace'),{recursive:true});
  await fs.writeFile(path.join(app.dataDir,'workspace','notes.txt'),'Orchid order is 17');
  return {...app,clock,create,tick};
}

test('Schedule tasks use only the chosen tools without asking, then send the result to the paired chat',async t=>{
  const {api,clock,create,tick,sends,localModels,schedules,agent,inbound,request}=await scheduleFixture(t);
  const seen=[];
  localModels.streamChat=async opts=>{
    seen.push(opts);
    if(!opts.tools.length)return 'Follow-up answer';
    const blocked=await opts.executeTool('create_file',{name:'x.txt',content:'x'}).then(()=>'ran',e=>e.message);
    assert.match(blocked,/not allowed/);
    return 'never';
  };
  const {approval,id}=await create();
  assert.match(approval.args.access,/without asking again/);
  assert.equal(approval.args.tools,'read_file');
  assert.match(approval.args.send_results_to,/Telegram · Sample/);
  clock.now+=61000;
  await tick();
  assert.equal(schedules.results(id)[0].failed,1,'A tool outside the list stops the run');
  assert.match(sends.at(-1).text,/^This scheduled run failed: Check the orchid order/);
  localModels.streamChat=async opts=>{
    seen.push(opts);
    if(!opts.tools.length)return 'Follow-up answer';
    return 'Result: '+(await opts.executeTool('read_file',{name:'notes.txt'})).text;
  };
  clock.now+=24*3600000;
  await tick();
  const [run]=schedules.results(id);
  assert.equal(run.failed,0,run.output.text);
  assert.match(run.output.text,/Orchid order is 17/);
  assert.equal(run.output.delivery.to,'Telegram · Sample');
  assert.equal(run.output.delivery.error,undefined);
  assert.match(sends.at(-1).text,/^Scheduled result: Check the orchid order\n\nResult: [^]*17/);
  assert.deepEqual(seen.at(-1).tools.map(d=>d.function.name),['read_file']);
  // A reply in the chat can refer to what was sent.
  await inbound('How many was that?');
  assert.match(JSON.stringify(seen.at(-1).messages),/Orchid order is 17/);
  // The pinned model stays in use after the chat model changes.
  const other='e'.repeat(16);
  await api('settings',{activeModel:{type:'gguf',id:other}},'PUT');
  clock.now+=24*3600000;
  await tick();
  assert.equal(seen.at(-1).id,activeModel.id);
  assert.equal(schedules.results(id)[0].failed,0);
  // Unpairing also stops saved deliveries. The result stays in Jarvis.
  await api('agent/gateways/telegram/unpair',{externalId:'owner'});
  const count=sends.length;
  clock.now+=24*3600000;
  await tick();
  assert.equal(sends.length,count);
  assert.match(schedules.results(id)[0].output.delivery.error,/no longer paired/);
  for(const body of [{tools:['create_file']},{tools:['project_run']},{deliver:'slack'},{deliver:'telegram'},{text:'x'.repeat(2001)}]){
    const response=await request('schedules',{kind:'task',text:'Test',when:new Date(clock.now+60000).toISOString(),tools:[],...body});
    assert.equal(response.status,400,JSON.stringify(body));
  }
  assert.equal(agent.gateways.adapters.get('telegram').connected,undefined);
});

test('Schedule delivery waits for a reconnecting app, records failures and never holds up closing',async t=>{
  const {clock,create,tick,sends,localModels,schedules,agent}=await scheduleFixture(t);
  localModels.streamChat=async()=>'Ready';
  const adapter=agent.gateways.adapters.get('telegram');
  adapter.connected=false;
  const {id}=await create();
  setTimeout(()=>{adapter.connected=true},50);
  clock.now+=61000;
  await tick();
  assert.match(sends.at(-1).text,/Ready$/);
  assert.equal(schedules.results(id)[0].output.delivery.error,undefined);
  adapter.connected=false;
  const count=sends.length;
  clock.now+=24*3600000;
  await tick();
  assert.equal(sends.length,count);
  assert.match(schedules.results(id)[0].output.delivery.error,/Telegram is not connected/);
  schedules.deliveryRetryMs=60000;
  clock.now+=24*3600000;
  await schedules.tick();
  await until(()=>schedules.deliveries.size);
  const started=Date.now();
  await schedules.close();
  assert.ok(Date.now()-started<2000);
});

test('Schedule runs missed while closed can be skipped or caught up once, and reminders reach the phone',async t=>{
  const {clock,create,tick,sends,localModels,schedules}=await scheduleFixture(t);
  let runs=0;
  localModels.streamChat=async()=>{runs++;return 'Done'};
  const skipped=await create({catchUp:false});
  const caught=await create();
  assert.match(skipped.approval.args.if_missed,/Skip/);
  clock.now+=3*24*3600000;
  await tick();
  assert.equal(runs,1);
  assert.match(schedules.results(skipped.id)[0].output.text,/^Skipped\. Jarvis was closed/);
  assert.equal(schedules.results(caught.id).length,1);
  assert.ok(schedules.get(skipped.id).due>clock.now);
  // Slightly late still counts as on time.
  clock.now=schedules.get(skipped.id).due+60000;
  await tick();
  assert.equal(schedules.results(skipped.id)[0].output.text,'Done');
  await create({kind:'reminder',text:'Call Alex',repeat:'once',tools:undefined});
  clock.now+=61000;
  await tick();
  assert.ok(sends.some(s=>s.text==='Reminder\n\nCall Alex'));
});

test('Schedule editor saves a task with its tools, chat and missed-run choice',{timeout:40000},async t=>{
  const {url,schedules,create}=await scheduleFixture(t);
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await page.locator('#more-options').click();
  await page.locator('#schedules-nav').click();
  await page.locator('[data-action="new-schedule"]').click();
  assert.equal(await page.locator('#schedule-tools').isVisible(),false);
  await page.selectOption('#schedule-kind','task');
  await page.locator('#schedule-tools').waitFor();
  assert.deepEqual(await page.locator('#schedule-tools input:checked').evaluateAll(list=>list.map(x=>x.value)),['web_search','fetch_page','calculate','convert_time']);
  await page.uncheck('#schedule-tools input[value="web_search"]');
  await page.check('#schedule-tools input[value="read_file"]');
  await page.fill('#schedule-text','Summarise my notes');
  await page.fill('#schedule-when','2027-02-01T09:00');
  await page.selectOption('#schedule-deliver',{label:'Telegram · Sample'});
  await page.selectOption('#schedule-missed','skip');
  await page.locator('#schedule-review').click();
  await page.locator('#approval-dialog[open]').waitFor();
  assert.match(await page.innerText('#approval-args'),/fetch_page, calculate, convert_time, read_file/);
  await page.locator('[data-action="approve-step"]').click();
  await page.locator('.task-card',{hasText:'Summarise my notes'}).waitFor();
  const [task]=schedules.list();
  assert.deepEqual(task.tools.sort(),['calculate','convert_time','fetch_page','read_file']);
  assert.equal(task.deliver.externalId,'owner');
  assert.equal(task.catchUp,false);
  await page.locator('.task-card [data-operation="edit"]').click();
  await page.waitForFunction(()=>document.querySelector('#schedule-deliver').value==='telegram|owner');
  assert.equal(await page.inputValue('#schedule-missed'),'skip');
  assert.equal(await page.isChecked('#schedule-tools input[value="web_search"]'),false);
  assert.deepEqual(errors,[]);
});

const timing={base:20,max:80,stable:60,greeting:500,ping:120};
async function socketFixture(t,onConnect,options={}){
  const wss=new WebSocketServer({port:0,host:'127.0.0.1',...options});
  await new Promise(resolve=>wss.on('listening',resolve));
  const peers=[];
  wss.on('connection',(ws,req)=>{peers.push(ws);ws.frames=[];ws.path=req.url;
    ws.on('message',data=>{const frame=JSON.parse(data);ws.frames.push(frame);onConnect.frame?.(ws,frame)});
    ws.on('close',code=>{ws.closedWith=code});
    onConnect.open?.(ws,peers.length)});
  t.after(()=>{for(const ws of wss.clients)ws.terminate();wss.close()});
  return {peers,url:'ws://127.0.0.1:'+wss.address().port};
}
const tell=(ws,frame)=>ws.send(JSON.stringify(frame));

test('Reconnect waits grow, reset only after a stable connection and stop on request',async()=>{
  let calls=0;
  const retry=new Retry(async()=>{calls++;throw new Error('Still down')},{base:10,max:40,stable:50});
  retry.later({soon:true});
  await until(()=>calls>=5);
  assert.ok(retry.attempt>=5);
  retry.stop();
  const count=calls;
  retry.later();
  await delay(100);
  assert.equal(calls,count);
  const waits=[];
  const timed=new Retry(()=>{},{base:1000,max:60000,stable:60000});
  for(let i=0;i<12;i++){timed.later();waits.push(timed.timer._idleTimeout);clearTimeout(timed.timer);timed.timer=null}
  assert.ok(waits[0]>=500&&waits[0]<=1000,waits);
  assert.ok(waits.every(ms=>ms<=60000)&&waits.at(-1)>=30000,waits);
  // A connection that drops right after opening keeps the longer wait.
  timed.up();timed.later();
  assert.ok(timed.timer._idleTimeout>=30000);
  clearTimeout(timed.timer);timed.timer=null;
  timed.since=Date.now()-61000;timed.later();
  assert.ok(timed.timer._idleTimeout<=1000);
  timed.stop();
});

test('Reconnect Discord resumes missed messages, detects silence and protects the token', {timeout:20000}, async t=>{
  let mute=false,resumable=true;
  const {peers,url}=await socketFixture(t,{
    open:ws=>tell(ws,{op:10,d:{heartbeat_interval:1000}}),
    frame:(ws,f)=>{
      if(f.op===1&&!mute)tell(ws,{op:11});
      if(f.op===2)tell(ws,{op:0,s:1,t:'READY',d:{session_id:'s'+peers.length,resume_gateway_url:url+'/resume',user:{id:'9',username:'bot'}}});
      if(f.op===6&&resumable){
        tell(ws,{op:0,s:f.d.seq+1,t:'MESSAGE_CREATE',d:{channel_id:'1',author:{id:'42'},content:'Sent while offline'}});
        tell(ws,{op:0,s:f.d.seq+2,t:'RESUMED',d:{}});
      }
      if(f.op===6&&!resumable)tell(ws,{op:9,d:false});
    }});
  const incoming=[];
  const discord=createAdapter('discord',{timing,secrets:{token:'fake'},onMessage:m=>incoming.push(m.text),
    fetchImpl:async link=>Response.json(link.endsWith('/gateway/bot')?{url}:{id:'9',username:'bot'})});
  t.after(()=>discord.stop());
  await discord.start();
  await until(()=>discord.connected);
  peers[0].terminate();
  await until(()=>peers.length===2&&discord.connected);
  assert.deepEqual(peers[1].frames.find(f=>f.op===6).d,{token:'fake',session_id:'s1',seq:1});
  assert.match(peers[1].path,/^\/resume/);
  assert.deepEqual(incoming,['Sent while offline']);
  assert.equal(discord.error,'');
  tell(peers[1],{op:7});
  await until(()=>peers.length===3&&discord.connected);
  // The close code must keep the session, or missed messages are lost.
  await until(()=>peers[1].closedWith);
  assert.equal(peers[1].closedWith,4000);
  mute=true;
  await until(()=>peers.length===4,6000);
  mute=false;
  await until(()=>discord.connected);
  resumable=false;
  peers[3].terminate();
  await until(()=>peers.length===6&&discord.connected);
  assert.ok(peers[5].frames.some(f=>f.op===2));
  assert.doesNotMatch(peers[5].path,/resume/);
  // Fresh sessions are capped far below the limit that resets the bot token.
  discord.identified=Array(400).fill(Date.now());
  discord.session=null;
  peers[5].terminate();
  await until(()=>/protect the bot token/.test(discord.error));
  assert.ok(discord.retry.timer._idleTimeout>=15*60*1000);
  assert.ok(!peers[6].frames.some(f=>f.op===2));
  discord.identified=[];
  clearTimeout(discord.retry.timer);discord.retry.timer=null;
  discord.connect();
  await until(()=>discord.connected);
  peers[7].close(4004);
  await until(()=>discord.failed);
  assert.match(discord.error,/rejected the bot token/);
  await delay(250);
  assert.equal(peers.length,8);
});

test('Reconnect Slack replaces refreshed and silent sockets, handles repeats and stops on a bad token', {timeout:15000}, async t=>{
  const {peers,url}=await socketFixture(t,{open:(ws,n)=>{if(n===3)ws._receiver.removeAllListeners('ping');tell(ws,{type:'hello'})}},{autoPong:true});
  const incoming=[],replies=[];
  let opens=0;
  const slack=createAdapter('slack',{timing,secrets:{botToken:'fake',appToken:'fake-app'},onMessage:m=>incoming.push(m.text),
    fetchImpl:async link=>{
      if(!link.endsWith('connections.open'))return Response.json({ok:true,user_id:'B1',user:'bot'});
      opens++;
      return Response.json(replies.shift()||{ok:true,url:url+'/?ticket='+opens});
    }});
  t.after(()=>slack.stop());
  await slack.start();
  await until(()=>slack.connected);
  const say=(ws,envelope_id)=>tell(ws,{type:'events_api',envelope_id,payload:{event:{type:'message',user:'U1',channel:'C1',ts:'17.1',text:'Hi'}}});
  say(peers[0],'first');
  await until(()=>incoming.length===1);
  replies.push({ok:false,error:'ratelimited'});
  tell(peers[0],{type:'disconnect',reason:'refresh_requested'});
  await until(()=>peers.length===2&&slack.connected);
  assert.equal(opens,3);
  assert.notEqual(peers[1].path,peers[0].path);
  // Slack repeats a message in a new envelope when an answer got lost.
  say(peers[1],'second');
  await until(()=>peers[1].frames.some(f=>f.envelope_id==='second'));
  assert.equal(incoming.length,1);
  // Answered pings keep a quiet connection open.
  await delay(400);
  assert.equal(peers.length,2);
  peers[1].terminate();
  await until(()=>peers.length===3);
  // The third server ignores pings, like a connection that died silently.
  await until(()=>peers.length===4&&slack.connected);
  replies.push({ok:false,error:'invalid_auth'});
  peers[3].terminate();
  await until(()=>slack.failed);
  const count=opens;
  await delay(250);
  assert.equal(opens,count);
  assert.match(slack.error,/rejected the app token/);
  assert.doesNotMatch(slack.error,/ticket/);
});

test('Reconnect Signal reopens an ended stream and stays closed after stop',async t=>{
  const streams=[];
  let down=0;
  const server=http.createServer((req,res)=>{
    if(down){down--;res.writeHead(503).end();return}
    res.writeHead(200,{'content-type':'text/event-stream'}).flushHeaders();
    streams.push(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close()});
  const incoming=[];
  const signal=createAdapter('signal',{timing,config:{apiBase:'http://127.0.0.1:'+server.address().port},secrets:{number:'+1000'},onMessage:m=>incoming.push(m.text)});
  t.after(()=>signal.stop());
  await signal.start();
  down=2;
  streams[0].end();
  await until(()=>streams.length===2&&signal.connected);
  assert.equal(down,0);
  assert.equal(signal.error,'');
  streams[1].write('data: '+JSON.stringify({method:'receive',params:{envelope:{sourceNumber:'+1001',dataMessage:{message:'Back'}}}})+'\n\n');
  await until(()=>incoming.length===1);
  // Hold the next try back, so that stop always arrives while one is waiting.
  signal.retry.base=signal.retry.max=200;
  streams[1].destroy();
  await until(()=>!signal.connected&&signal.retry.timer);
  await signal.stop();
  await delay(350);
  assert.equal(streams.length,2);
});

test('Reconnect email survives a reset, never answers twice and slows down after a rejected sign-in',async t=>{
  const account={host:'example.invalid',user:'self@example.invalid',pass:'fake'};
  const clients=[],unread=new Set([1]),answered=[];
  let reject=false,hold;
  const imapFactory=()=>{
    const client=Object.assign(new EventEmitter(),{usable:true,connect:async()=>{if(reject)throw Object.assign(new Error('No'),{authenticationFailed:true})},
      mailboxOpen:async()=>{},logout:async()=>{},close:()=>{},
      search:async()=>[...unread],
      fetchOne:async uid=>({envelope:{from:[{address:'sender@example.invalid'}],subject:'Q',messageId:'<'+uid+'>'},source:Buffer.from('Content-Type: text/plain\r\n\r\nHello')}),
      messageFlagsAdd:async uid=>{if(!client.usable)throw new Error('Connection not available');unread.delete(uid);return true}});
    clients.push(client);
    return client;
  };
  const email=createAdapter('email',{timing,secrets:{imap:account,smtp:account},imapFactory,smtpFactory:()=>({}),
    onMessage:async m=>{answered.push(m.meta.messageId);await hold?.promise;return {replied:true}}});
  t.after(()=>email.stop());
  hold=Promise.withResolvers();
  await email.start();
  await until(()=>answered.length===1);
  // The connection resets while the model is still writing this answer.
  clients[0].usable=false;
  clients[0].emit('error',new Error('read ECONNRESET'));
  clients[0].emit('close');
  assert.equal(email.connected,false);
  await until(()=>email.connected&&clients.length===2);
  hold.resolve();
  await email.poll();
  await email.poll();
  assert.deepEqual(answered,['<1>']);
  assert.equal(unread.size,0);
  reject=true;
  clients[1].emit('close');
  await until(()=>clients.length===3&&email.retry.timer);
  assert.ok(email.retry.timer._idleTimeout>=15*60*1000);
  assert.match(email.error,/connection failed/);
});

test('Reconnect starts a gateway that was offline at launch and ignores one replaced meanwhile',async t=>{
  const {dataDir,agent}=await fixture(t);
  await agent.gateways.close();
  const starts=[];
  let online=false;
  const manager=new GatewayManager({protect,db:agent.db,dataDir,startRetryMs:15,adapterFactory:(platform,{secrets})=>({connected:true,
    start:async()=>{starts.push(secrets.token);if(!online)throw new Error('Network is down')},stop:async()=>{}})});
  await manager.init();
  await manager.start();
  const saved=await manager.savePlatform('telegram',{enabled:true,secrets:{token:'one'}});
  assert.match(saved.error,/Network is down/);
  await until(()=>starts.length>=3);
  online=true;
  await until(()=>manager.adapters.has('telegram')&&!manager.startRetries.size);
  const count=starts.length;
  await delay(120);
  assert.equal(starts.length,count);
  online=false;
  await manager.savePlatform('telegram',{enabled:true});
  await manager.savePlatform('telegram',{enabled:false});
  const off=starts.length;
  await delay(120);
  assert.equal(starts.length,off);
  await manager.close();
  assert.equal(manager.startRetries.size,0);
});

test('email polling preserves unrelated unread mail and threads replies',async t=>{
  const seen=[],sent=[],inbound=[];
  const account={host:'example.invalid',user:'self@example.invalid',pass:'fake'};
  const client={connect:async()=>{},mailboxOpen:async()=>{},logout:async()=>{},
    search:async()=>Array.from({length:12},(_,i)=>i+1),
    fetchOne:async uid=>({
      envelope:{from:[{address:uid===1?account.user:'sender'+uid+'@example.invalid'}],subject:'Question',messageId:'<'+uid+'>'},
      source:Buffer.from((uid===2?'Auto-Submitted: auto-generated\r\n':'')+'Content-Type: text/plain\r\n\r\nHello')
    }),messageFlagsAdd:async uid=>seen.push(uid)};
  const email=createAdapter('email',{secrets:{imap:account,smtp:account},imapFactory:()=>client,
    smtpFactory:()=>({sendMail:async data=>sent.push(data)}),onMessage:async m=>{
      inbound.push(m);
      if(m.meta.messageId!=='<12>')return {replied:false};
      await email.send(m.externalId,{text:'Reply',meta:m.meta});
      return {replied:true};
    }});
  t.after(()=>email.stop());
  await email.start();
  await email.poll();
  await email.poll();
  assert.equal(inbound.length,10);
  assert.deepEqual(seen,[12]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].subject,'Re: Question');
  assert.equal(sent[0].headers['In-Reply-To'],'<12>');
});

test('Workflow history retrieval stays local, respects deleted chats and learns only successful procedures',async t=>{
  const {api,localModels,chat,store}=await fixture(t);
  const prompts=[];
  localModels.streamChat=async opts=>{
    prompts.push(opts.systemPrompt);
    opts.onDelta('Use the codename northern lighthouse.');
  };
  await chat('How many washers are left? Reply with only the number.');
  await chat('What is the codename for the sequoia launch? Reply with only the label.');
  assert.doesNotMatch(prompts.at(-1),/northern lighthouse/);
  const original=(await store.listChats()).find(c=>c.messages[0].content.includes('sequoia'));
  assert.equal(original.messages.at(-1).recallModel,activeModel.id,JSON.stringify(original.messages));
  await chat('Remind me about the sequoia launch');
  assert.equal(prompts.length,3);
  assert.match(prompts.at(-1),/northern lighthouse/);
  await api('agent/preferences',{recall:false},'PUT');
  await chat('Which name did we pick for the sequoia launch?');
  assert.doesNotMatch(prompts.at(-1),/northern lighthouse/);
  await store.deleteChat(original.id);
  await api('agent/preferences',{recall:true},'PUT');
  const chats=await store.listChats();
  await Promise.all(chats.map(item=>store.deleteChat(item.id)));
  await chat('What was our sequoia launch codename?');
  assert.doesNotMatch(prompts.at(-1),/northern lighthouse/);
  localModels.streamChat=async opts=>{
    prompts.push(opts.systemPrompt);
    const result=await opts.executeTool('list_files',{},'list');
    if(!result.skipped)await opts.executeTool('calculate',{expression:'37+18'},'math');
    opts.onDelta('Finished');
  };
  await chat('Review my file and calculate its total',false);
  assert.equal((await api('agent/skills')).learned.length,0);
  await chat('Review my file and calculate its total');
  const [recipe]=(await api('agent/skills')).learned;
  assert.deepEqual(recipe.names,['list_files','calculate']);
  assert.doesNotMatch(JSON.stringify(recipe),/37\+18|northern lighthouse/);
  await chat('Calculate a new total');
  assert.match(prompts.at(-1),/successful previous workflow/);
  assert.equal((await api('agent/skills')).learned[0].successes,2);
  await api('agent/preferences',{learn:false},'PUT');
  await chat('Calculate a new total');
  assert.doesNotMatch(prompts.at(-1),/successful previous workflow/);
  await api('agent/learned/forget',{id:recipe.id});
  assert.equal((await api('agent/skills')).learned.length,0);
});

async function until(check,timeout=6000) {
  const end=Date.now()+timeout;
  while(Date.now()<end){const result=await check(); if(result)return result;await delay(25)}
  assert.fail('Timed out waiting for task state');
}

test('Workflow semantic recall selects paraphrases locally and rejects a deleted or unrelated exchange',async t=>{
  const {store,localModels,chat}=await fixture(t);
  let picks=0,system;
  localModels.streamChat=async opts=>{
    if(opts.reviewing){
      picks++;
      assert.deepEqual(opts.tools,[]);
      assert.equal(opts.id,activeModel.id);
      const {exchanges}=JSON.parse(opts.messages[0].content);
      assert.equal(exchanges.length,1);
      assert.match(exchanges[0].excerpt,/orchid/);
      return '{"index":1}';
    }
    system=opts.systemPrompt;
    opts.onDelta('Confirmed');
    return 'Confirmed';
  };
  await chat('The orchid is on the kitchen sill.');
  await chat('My private password is NOT-FOR-RECALL.');
  await chat('Where did I say the potted plant was kept in the previous conversation?');
  assert.equal(picks,1);
  assert.match(system,/orchid/);
  assert.doesNotMatch(system,/NOT-FOR-RECALL/);
  const existing=(await store.listChats()).find(c=>c.messages[0].content.includes('orchid'));
  const question='Where did I say I put my indoor flower?';
  const query=async select=>recallChats(store,await store.createChat(),question,activeModel.id,undefined,{streamChat:select});
  assert.equal(await query(async()=>'{"index":0}'),'');
  assert.equal(await query(async()=>'{"index":999}'),'');
  assert.equal(await query(async()=>{await store.deleteChat(existing.id);return '{"index":1}'}),'');
});

test('Workflow saved memory finds aliases and ranks concepts ahead of unrelated items',async t=>{
  const {api,agent}=await fixture(t);
  await api('agent/memory',{text:'Dental appointment is at four on Thursday.',type:'fact'});
  await api('agent/memory',{text:'Meeting to review the sales figures.',type:'project'});
  const query='dentist meeting';
  const result=await api('agent/memory?query='+encodeURIComponent(query));
  assert.match(result.memories[0].text,/Dental/);
  assert.equal(agent.memory.search('dentist').length,1);
  assert.equal(agent.memory.search('revenue')[0].type,'project');
  assert.equal(agent.memory.search('dentist',{type:'project'}).length,0);
});

test('Workflow background file tasks learn from verified receipts only with explicit skill access',async t=>{
  const {localModels,api,dataDir}=await fixture(t);
  const dir=path.join(dataDir,'workspace');
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'source.txt'),'Private sample content');
  let n=0;
  const prompts=[];
  localModels.streamChat=async opts=>{
    prompts.push(opts.systemPrompt);
    await opts.executeTool('read_file',{name:'source.txt'},'input');
    await opts.executeTool('create_file',{name:'copy'+(++n)+'.txt',content:'Verified'},'draft');
    return 'Prepared';
  };
  const run=async(allow=true)=>{
    const {task}=await api('agent/tasks',{objective:'Read the file and create the report',wait:true,
      outputName:'copy'+(n+1)+'.txt',tools:allow?['read_file','load_skill']:['read_file']});
    assert.equal(task.status,'done',task.error);
  };
  await run(false);
  assert.equal((await api('agent/skills')).learned.length,0);
  await run();await run();
  const {learned}=await api('agent/skills');
  assert.equal(learned.length,1);
  assert.ok(learned[0].slug);
  assert.doesNotMatch(JSON.stringify(learned),/Private sample|source.txt|copy\d/);
  await run();
  assert.match(prompts.at(-1),/Optional learned workflow/);
  await run(false);
  assert.doesNotMatch(prompts.at(-1),/Optional learned workflow/);
});

test('Workflow generates a loadable skill, revises it after failure and retires unreliable instructions',async t=>{
  const {agent}=await fixture(t);
  const learner=new WorkflowLearning(agent.db);
  const actions=['list_files','read_file'];
  const steps=actions.map(name=>({name,status:'done',args:{name:'confidential.txt'}}));
  const local=learner.library(agent.skills,new Set(actions));
  learner.record(steps);
  assert.ok(!learner.list()[0].slug);
  learner.record(steps);
  const generated=learner.list()[0];
  assert.ok(generated.slug);
  assert.match((await local.get(generated.slug)).instructions,/Verification/);
  assert.ok(!(await agent.skills.list()).some(s=>s.slug===generated.slug));
  assert.ok(!(await learner.library(agent.skills,new Set(['read_file'])).list()).some(s=>s.slug===generated.slug));
  const failure=[steps[0],{...steps[1],status:'failed'}];
  learner.record(failure,generated.id);
  const revised=await local.get(generated.slug);
  assert.ok(revised.revision>generated.revision);
  assert.match(revised.instructions,/If read_file fails/);
  assert.doesNotMatch(JSON.stringify(revised),/confidential/);
  learner.record(failure,generated.id);
  assert.ok(!(await local.list()).some(s=>s.slug===generated.slug));
  assert.equal(learner.match('read file',new Set(actions)),undefined);
  learner.forget(generated.id);
  assert.equal(learner.list().length,0);
});

test('Workflow auto-plans, fixes invalid output, publishes one checked file and preserves the source',async t=>{
  const {localModels,api,request,dataDir,agent}=await fixture(t);
  let calls=0;
  localModels.streamChat=async opts=>{
    calls++;
    if(calls===1){
      assert.deepEqual(opts.tools,[]);
      return '["Gather evidence","Check totals"]';
    }
    if(calls===2){assert.match(opts.messages[0].content,/Gather evidence/);return 'Observed 11 units.'}
    if(calls===3){assert.match(opts.messages[0].content,/11 units/);return 'Verified 11.'}
    if(calls===5){
      assert.deepEqual(opts.tools,[]);
      assert.match(opts.systemPrompt,/Invalid JSON/);
      return 'Rebuild the report using a single numeric total field.';
    }
    assert.match(opts.messages[0].content,/Verified 11/);
    if(calls===4)await opts.executeTool('create_file',{name:'result.json',content:'{broken'},'draft');
    else {
      assert.match(opts.systemPrompt,/Invalid JSON/);
      assert.match(opts.messages[0].content,/Rebuild the report/);
      await opts.executeTool('create_file',{name:'result.json',content:'{"total":11}'},'revised');
    }
    return 'All done.';
  };
  const body={objective:'Gather the evidence.\nPrepare a report',autoPlan:true,outputName:'result.json',wait:true};
  const {task}=await api('agent/tasks',body);
  assert.equal(task.status,'done',task.error);
  assert.equal(task.completed,3);
  assert.equal(task.artifact.name,'result.json');
  assert.equal(calls,6);
  const detail=agent.subagents.get(task.id);
  assert.equal(detail.events.filter(e=>e.kind==='replan').length,1);
  assert.equal(detail.events.filter(e=>e.kind==='verified').length,1);
  assert.deepEqual(JSON.parse(await workspaceFile(dataDir,'result.json')),{total:11});
  assert.equal((await request('agent/tasks',body)).status,409);
  assert.equal((await request('agent/tasks',{...body,outputName:'../outside.json'})).status,400);
  assert.equal((await request('agent/tasks',{...body,followups:['manually']})).status,400);
  assert.equal((await request('agent/tasks',{...body,objectives:['First','Second']})).status,400);
  assert.equal((await request('agent/tasks',{...body,maxTurns:3})).status,400);
  assert.equal(calls,6);
});

test('Workflow checks the current source again before publishing and refuses stale evidence',async t=>{
  const {localModels,api,dataDir}=await fixture(t);
  const dir=path.join(dataDir,'workspace');
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,'input.txt');
  await fs.writeFile(file,'Fresh test evidence');
  let turn=0;
  localModels.streamChat=async opts=>{
    turn++;
    if(turn===1)return '["Read the source"]';
    if(turn===2){
      await opts.executeTool('read_file',{name:'input.txt'},'source');
      return 'Input inspected';
    }
    assert.match(opts.messages[0].content,/Fresh test evidence/);
    await opts.executeTool('create_file',{name:'summary.txt',content:'summary'},'staged');
    await fs.writeFile(file,'External edit');
    return 'Summary is ready';
  };
  const {task}=await api('agent/tasks',{objective:'Summarize the file',autoPlan:true,tools:['read_file'],outputName:'summary.txt',wait:true});
  assert.equal(task.status,'failed');
  assert.match(task.error,/source file changed/i);
  assert.equal(turn,3);
  assert.deepEqual(await fs.readdir(dir),['input.txt']);
});

test('Workflow output stays scoped to user-selected names and cannot report an uncreated file',async t=>{
  const {localModels,api,dataDir}=await fixture(t);
  let calls=0;
  localModels.streamChat=async opts=>{
    calls++;
    if(calls===1)await opts.executeTool('create_file',{name:'wrong.txt',content:'Oops'},'x');
    return 'Saved.';
  };
  const {task}=await api('agent/tasks',{objective:'Save a note',outputName:'right.txt',wait:true});
  assert.equal(task.status,'failed');
  assert.equal(calls,1);
  assert.deepEqual(await fs.readdir(path.join(dataDir,'workspace')),[]);
  const missing=await api('agent/tasks',{objective:'Save a note',outputName:'right.txt',wait:true});
  assert.equal(missing.task.status,'failed');
  assert.match(missing.task.error,/No file/);
  assert.equal(calls,3);
  localModels.streamChat=async opts=>{
    const name=opts.systemPrompt.match(/batch-\d\.txt/)[0];
    await opts.executeTool('create_file',{name,content:name},'x');
    return 'Done';
  };
  const batch=await api('agent/tasks',{objectives:['Job A','Job B'],outputName:'batch-{n}.txt',wait:true});
  assert.ok(batch.started.every(t=>t.status==='done'));
  assert.deepEqual((await fs.readdir(path.join(dataDir,'workspace'))).sort(),['batch-1.txt','batch-2.txt']);
  assert.throws(()=>validateDraft('bad.csv','name,id\none,2,3'),/Invalid CSV/);
  assert.throws(()=>validateDraft('bad.js','function bad( {'),/Invalid JS/);
});

test('Workflow requires exact output fields and respects the turn budget during a repair',async t=>{
  const {localModels,request,api,dataDir}=await fixture(t);
  const base={objective:'Summarize the records',fields:['client','total'],outputName:'weekly.csv',wait:true};
  assert.equal((await request('agent/tasks',{...base,fields:['name','name']})).status,400);
  assert.equal((await request('agent/tasks',{...base,outputName:'weekly.md'})).status,400);
  assert.throws(()=>validateDraft('list.json','{"client":"Kim","extra":5}',base.fields),/requested fields/);
  assert.ok(validateDraft('list.json','{"total":3,"client":"Kim"}',base.fields));
  let attempts=0;
  localModels.streamChat=async opts=>{
    attempts++;
    const draft=attempts===1?'total,client\n10,Sam':'client,total\nSam,10';
    await opts.executeTool('create_file',{name:base.outputName,content:draft},'save');
    return 'Done';
  };
  const {task}=await api('agent/tasks',{...base,maxTurns:2});
  assert.equal(task.status,'failed');
  assert.equal(task.canResume,false);
  assert.equal(attempts,1);
  assert.deepEqual(await fs.readdir(path.join(dataDir,'workspace')),[]);
  attempts=0;
  const retried=await api('agent/tasks',{...base,maxTurns:4});
  assert.equal(retried.task.status,'done',retried.task.error);
  assert.equal(retried.task.turns,4);
  assert.equal(String(await workspaceFile(dataDir,base.outputName)),'client,total\nSam,10');
});

test('Workflow publishes a validated file without waiting for a redundant closing model request',async t=>{
  const {store,api,dataDir}=await fixture(t);
  let requests=0;
  const provider=http.createServer(async(req,res)=>{
    for await(const chunk of req)void chunk;
    requests++;
    const message={role:'assistant',content:'',tool_calls:[{id:'draft',type:'function',
      function:{name:'create_file',arguments:JSON.stringify({name:'summary.json',content:'{"ok":true}'})}}]};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message,finish_reason:'tool_calls'}]}));
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  t.after(()=>{provider.closeAllConnections();provider.close()});
  await store.updateSettings({activeModel:{type:'local'},baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1',model:'fixture'});
  const {task}=await api('agent/tasks',{objective:'Write the summary',outputName:'summary.json',fields:['ok'],maxTurns:3,wait:true});
  assert.equal(task.status,'done',task.error);
  assert.equal(requests,1);
  assert.equal(task.artifact.name,'summary.json');
  assert.equal(String(await workspaceFile(dataDir,'summary.json')),'{"ok":true}');
});

test('Workflow file checkpoint tolerates an interruption, denies revoked access and protects external edits',async t=>{
  const {dataDir}=await fixture(t);
  const name='delivery.md';
  let saved;
  const job={signal:new AbortController().signal,onEvent(){},checkpoint(p){if(p.pending?.version)saved=structuredClone(p)},
    plan:{outputName:name,pending:{name,content:'Verified document'}}};
  const allowed=async()=>{};
  const denied=async()=>{throw Error('Revoked')};
  await assert.rejects(publishDraft(job,dataDir,denied),/Revoked/);
  const cancel=new AbortController();
  await assert.rejects(publishDraft({...job,signal:cancel.signal},dataDir,async()=>cancel.abort()),{name:'AbortError'});
  await assert.rejects(workspaceFile(dataDir,name),/unavailable/);
  await publishDraft(job,dataDir,allowed);
  assert.ok(saved.pending.version);
  const resumed={...job,plan:structuredClone(saved)};
  await publishDraft(resumed,dataDir,allowed);
  assert.deepEqual(resumed.plan.artifact,job.plan.artifact);
  await fs.writeFile(path.join(dataDir,'workspace',name),'external change');
  await assert.rejects(publishDraft({...job,plan:saved},dataDir,allowed),/changed/);
  assert.equal(String(await workspaceFile(dataDir,name)),'external change');
});

test('Workflow benchmark grader rejects missing or extra data and runs code in QuickJS',async()=>{
  for(const item of cases){
    assert.equal((await grade(item,'')).complete,false);
    if(item.output.endsWith('.json')){
      assert.equal((await grade(item,JSON.stringify(item.expected))).complete,true);
      assert.equal((await grade(item,JSON.stringify({...item.expected,extra:1}))).complete,false);
    }
  }
  const item=cases.find(c=>c.vectors);
  assert.equal((await grade(item,item.data)).complete,false);
  assert.equal((await grade(item,'function fee(c,m){return !Number.isInteger(c)||c<0?null:c>=5000?0:m?150:400}')).complete,true);
});

test('Workflow routing overlaps independent HTTP models and keeps foreground chat available',async t=>{
  const {api,store,chat,request,agent}=await fixture(t);
  const gate=Promise.withResolvers(), seen=[];
  const fake=http.createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const data=JSON.parse(body);
    seen.push({model:data.model,prompt:data.messages.at(-1).content});
    await gate.promise;
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:'Reply from '+data.model}}]}));
  });
  await new Promise(resolve=>fake.listen(0,'127.0.0.1',resolve));
  t.after(()=>{gate.resolve();fake.closeAllConnections();fake.close()});
  const candidates=[];
  for(const model of ['fixture-coder','fixture-reasoner']){
    const saved=await store.addCloudModel({name:model,model,baseUrl:'http://127.0.0.1:'+fake.address().port+'/v1',apiKey:'fake-key'});
    candidates.push('cloud:'+saved.id);
  }
  assert.equal((await request('agent/tasks',{objective:'No route',candidates:['unknown']})).status,409);
  assert.equal((await request('agent/tasks',{objectives:['Good objective','X'],candidates})).status,400);
  assert.equal(agent.subagents.list().length,0);
  const {started}=await api('agent/tasks',{objectives:['Analyze this plan','Debug this code'],candidates,tools:[]});
  try{
    await until(()=>seen.length===2);
    assert.equal(seen.find(s=>s.prompt.includes('Debug')).model,'fixture-coder');
    assert.equal(seen.find(s=>s.prompt.includes('Analyze')).model,'fixture-reasoner');
    assert.equal((await chat('Hello there')).content,'Local reply');
    assert.ok(agent.subagents.list().every(task=>task.status==='running'));
  }finally{gate.resolve()}
  await until(()=>agent.subagents.list().every(task=>task.status==='done'));
  assert.equal(started.length,2);
  assert.ok(!JSON.stringify(await api('agent/tasks')).includes('fake-key'));
});

test('Workflow repeated denied tool exits local generation and falls back to text without another approval',async t=>{
  const {chat,localModels}=await fixture(t);
  let calls=0;
  localModels.streamChat=async opts=>{
    if(++calls===1){
      const denied=await opts.executeTool('recall',{query:'orchid'},'one');
      assert.equal(denied.skipped,true);
      await opts.executeTool('recall',{query:'orchid again'},'two');
      assert.fail('repeated denied request continued');
    }
    assert.deepEqual(opts.tools,[]);
    assert.match(opts.systemPrompt,/user denied recall/);
    opts.onDelta('Access was denied.');
  };
  const answer=await chat('Check my saved memories for an orchid',false);
  assert.equal(answer.steps.length,1);
  assert.equal(calls,2);
  assert.match(answer.content,/denied/);
});

test('Workflow retries a temporary failure once, skips denied requests and preserves completed stages',async t=>{
  const {api,localModels,agent}=await fixture(t);
  const calls=[];
  localModels.streamChat=async opts=>{
    const prompt=opts.messages[0].content;
    calls.push(prompt);
    if(prompt==='Gather values')return 'First stage evidence';
    if(prompt==='Denied')throw Object.assign(Error('Permission denied'),{status:403});
    if(calls.length===2)throw Object.assign(Error('Busy'),{status:503});
    assert.match(prompt,/First stage evidence/);
    assert.match(opts.systemPrompt,/Retry the unfinished stage/);
    return 'Verified output';
  };
  const {task}=await api('agent/tasks',{objective:'Gather values',followups:['Verify'],wait:true});
  assert.equal(task.result,'Verified output',task.error);
  assert.equal(task.completed,2);
  assert.equal(calls.length,3);
  assert.equal(agent.subagents.get(task.id).events.filter(e=>e.kind==='retry').length,1);
  assert.equal((await api('agent/tasks',{objective:'Denied',wait:true})).task.status,'failed');
  assert.equal(calls.length,4);
});

test('Workflow crash after a final checkpoint publishes the saved result without exceeding the turn budget',async t=>{
  const {agent,localModels}=await fixture(t);
  const manager=agent.subagents;
  let calls=0;
  localModels.streamChat=async()=>{calls++;return 'Unexpected replay'};
  const plan={route:{label:'Synthetic GGUF'},followups:[],turns:1,durable:true};
  const final=manager.create({objective:'Finished stage',maxTurns:1,
    plan:{...plan,completed:[{text:'Already verified',model:'Synthetic GGUF'}]}});
  const spent=manager.create({objective:'Interrupted stage',maxTurns:1,
    plan:{...plan,completed:[],turns:0}});
  manager.update(spent.id,{status:'running',turns:1});
  manager.restore();
  assert.equal(manager.get(final.id).task.status,'done');
  assert.equal(manager.get(final.id).task.result,'Already verified');
  assert.equal(manager.get(spent.id).task.status,'failed');
  assert.equal(manager.get(spent.id).task.canResume,false);
  assert.equal(manager.active.size,0);
  assert.equal(calls,0);
});

test('Workflow restarts resume only opted-in unfinished stages and never replay cancelled work',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-checkpoint-'));
  const calls=[];
  let phase=1;
  const service=http.createServer(async(req,res)=>{
    let data='';
    for await(const part of req)data+=part;
    const prompt=JSON.parse(data).messages.at(-1).content;
    calls.push(prompt);
    if(phase===1 && prompt!=='Read sources')return;
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:phase===1?'Saved evidence':'Verified'}}]}));
  });
  await new Promise(resolve=>service.listen(0,'127.0.0.1',resolve));
  const boot=()=>startServer({protect,port:0,host:'127.0.0.1',dataDir,allowRemote:false,sandboxOptions:{execProbe:probe}});
  let server=await boot();
  t.after(async()=>{
    await server.close();
    service.closeAllConnections();service.close();
    await fs.rm(dataDir,{recursive:true,force:true,maxRetries:3});
  });
  await server.store.updateSettings({activeModel:{type:'local'},baseUrl:'http://127.0.0.1:'+service.address().port+'/v1',model:'fixture',toolPolicy:'ask'});
  const manager=()=>server.agent.subagents;
  const auto=await manager().spawn({objective:'Read sources',followups:['Verify sources'],durable:true},{wait:false});
  const manual=await manager().spawn({objective:'Wait for me'},{wait:false});
  const cancelled=await manager().spawn({objective:'Cancel forever',durable:true},{wait:false});
  await until(()=>calls.length===4);
  manager().cancel(cancelled.id);
  await server.close();
  phase=2;
  server=await boot();
  await until(()=>manager().get(auto.id).task.status==='done');
  assert.equal(manager().get(auto.id).checkpoints.length,2);
  assert.match(calls.at(-1),/Saved evidence/);
  assert.equal(calls.filter(c=>c==='Read sources').length,1);
  assert.equal(manager().get(cancelled.id).task.status,'cancelled');
  assert.equal(manager().get(manual.id).task.status,'paused');
  manager().resume(manual.id);
  await until(()=>manager().get(manual.id).task.status==='done');
  assert.equal(calls.length,6);
});

test('Agent Hub browser opens all seven tabs, saves content, runs a task, and returns to chat', {timeout:90000},async t=>{
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const {url,api,localModels}=await fixture(t);
  const gate=Promise.withResolvers();
  localModels.streamChat=async opts=>{
    await Promise.race([gate.promise,new Promise(resolve=>opts.signal.addEventListener('abort',resolve,{once:true}))]);
    if(opts.systemPrompt.includes('Plan this task'))return '["Inspect order counts"]';
    if(opts.systemPrompt.includes('orders.json')){
      await opts.executeTool('create_file',{name:'orders.json',content:'{"count":17}'},'output');
      return 'Report prepared';
    }
    return 'Local reply';
  };
  const page=await browser.newPage({viewport:{width:1340,height:830}});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url().split('/').slice(3).join('/'))});
  await page.route('**/*',route=>route.request().url().startsWith(url+'/')?route.continue():route.abort());
  page.on('dialog',dialog=>dialog.accept());
  const click=action=>page.locator('[data-action="'+action+'"]:visible').first().click();
  const tab=async name=>{
    await page.locator('#agent-tab-'+name).click();
    await page.locator('#agent-panel .agent-section').waitFor();
    assert.equal(await page.locator('#agent-tab-'+name).getAttribute('aria-selected'),'true');
  };
  try{
    await page.goto(url);
    await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==='activated');
    await page.reload();
    await click('more-options');
    await page.locator('#agent-nav').click();
    await click('agent-preference');
    await page.locator('[data-key="recall"]').filter({hasText:'Turn on'}).waitFor();
    assert.equal((await api('agent/memory')).preferences.recall,false);
    await page.fill('#agent-memory-text','Local demo memory');
    await click('agent-memory-add');
    await page.getByText('Local demo memory',{exact:true}).first().waitFor();
    await tab('skills');
    await click('agent-skill-new');
    await page.fill('#agent-skill-name','Check formatting');
    await page.fill('#agent-skill-description','Check the document');
    await page.fill('#agent-skill-instructions','Check the heading');
    await click('agent-skill-save');
    await page.getByText('Check formatting',{exact:true}).first().waitFor();
    await tab('mcp');
    await click('agent-mcp-new');
    await page.fill('#agent-mcp-name','Offline test');
    await page.fill('#agent-mcp-command','node');
    await page.uncheck('#agent-mcp-enabled');
    await click('agent-mcp-save');
    await page.getByText('Offline test',{exact:true}).first().waitFor();
    await tab('tasks');
    await page.fill('#agent-task-objective','Brief test');
    await page.locator('.agent-options summary').first().click();
    await page.check('#agent-route-0');
    await page.check('#agent-durable');
    await page.fill('#agent-followups','Review the draft');
    await click('agent-task-create');
    await page.locator('[data-action="agent-task-view"]').first().click();
    await page.locator('.agent-detail .agent-events').waitFor();
    await page.fill('#agent-task-objective','Keep this draft');
    gate.resolve();
    await page.locator('.agent-detail > div > pre.agent-output').filter({hasText:'Local reply'}).waitFor();
    assert.equal((await api('agent/tasks')).tasks[0].completed,2);
    assert.equal((await api('agent/tasks')).tasks[0].durable,true);
    assert.equal(await page.inputValue('#agent-task-objective'),'Keep this draft');
    await page.fill('#agent-task-objective','Report order counts');
    await page.check('#agent-auto-plan');
    await page.fill('#agent-output-name','orders.json');
    await click('agent-task-create');
    const download=page.getByRole('link',{name:'Download orders.json'});
    await download.waitFor();
    const href=await download.getAttribute('href');
    assert.match(href,/\/api\/workspace\/orders\.json\?version=[0-9a-f]{64}$/);
    const file=await page.request.get(new URL(href,url).href);
    assert.equal(file.status(),200);
    assert.deepEqual(await file.json(),{count:17});
    await page.locator('[data-action="agent-task-view"]').first().click();
    await page.getByText('Done · Inspect order counts',{exact:true}).waitFor();
    await tab('gateways');
    assert.equal(await page.locator('[data-action="agent-gateway-save"]').count(),5);
    assert.equal(await page.locator('#gw-email-tools').count(),0);
    assert.equal(await page.isChecked('#gw-telegram-tools'),false);
    await page.check('#gw-telegram-tools');
    await page.locator('[data-action="agent-gateway-save"][data-platform="telegram"]').click();
    await until(async()=>(await api('agent/gateways')).platforms.find(p=>p.id==='telegram').config.tools===true);
    await page.locator('.agent-chip',{hasText:'read-only tools'}).waitFor();
    assert.equal(await page.isChecked('#gw-telegram-tools'),true);
    assert.equal(await page.isChecked('#gw-slack-tools'),false);
    await tab('sandbox');
    await page.selectOption('#sb-backend','local');
    await click('agent-sandbox-save');
    await page.waitForFunction(()=>document.querySelector('#agent-status').innerText.includes('saved'));
    assert.equal((await api('agent/sandbox')).configured,'local');
    await page.fill('#sb-command','node');
    await page.fill('#sb-args','-e\nconsole.log(6*7)');
    await click('agent-sandbox-run');
    await page.locator('#approval-dialog[open]').waitFor();
    assert.match(await page.innerText('#approval-args'),/Local process/);
    await click('deny-step');
    await page.locator('#agent-panel .agent-error').waitFor();
    assert.equal(await page.inputValue('#sb-args'),'-e\nconsole.log(6*7)');
    await click('agent-sandbox-run');
    await click('approve-step');
    await page.locator('#agent-panel pre.agent-output').filter({hasText:'42'}).waitFor();
    await tab('devices');
    await click('agent-device-token');
    await page.locator('[data-action="agent-device-revoke"]').first().waitFor();
    await click('close-agent');
    await page.locator('#prompt').waitFor();
    assert.equal(await page.locator('#agent-panel .is-secret').count(),0);
    await page.fill('#prompt','/background Make a short outline');
    await page.press('#prompt','Enter');
    await until(async()=> (await api('agent/tasks')).tasks.some(task=>task.objective==='Make a short outline' && task.status==='done'));
    await page.fill('#prompt','/memory');
    await page.press('#prompt','Enter');
    await page.locator('#agent-memory-text').waitFor();
    await click('close-agent');
    const cached=await page.evaluate(async()=>{
      const cache=await caches.open('jarvis-shell-v4');
      return (await cache.keys()).map(request=>new URL(request.url).pathname);
    });
    assert.ok(cached.includes('/app.js'),JSON.stringify(cached));
    assert.ok(!cached.some(item=>item.startsWith('/api/')));
    // Simulate the remote host at the session check while exercising the real
    // pairing form, cookie, reload and bootstrap against the loopback fixture.
    await page.route('**/api/web/session',route=>route.fulfill({json:{paired:false,remote:true,remoteAccess:true}}),{times:1});
    const {code}=await api('agent/devices/pairing',{});
    await page.reload();
    await page.fill('#pair-code',code);
    const bootstrap=page.waitForResponse(response=>response.url()===url+'/api/web/session');
    await click('web-pair');
    assert.equal((await (await bootstrap).json()).paired,true);
    await page.locator('#pair-screen').waitFor({state:'hidden'});
    await page.locator('#more-options').waitFor();
    assert.deepEqual(errors,[]);
  }catch(error){
    console.log('Page checks',errors,await page.locator('#agent-status').textContent());
    throw error;
  }
});
