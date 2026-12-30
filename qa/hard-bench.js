// Opt-in comparison on harder multi-file tasks. One local model is loaded once
// and shared. Jarvis uses it the way the app does, through /work. Hermes Agent
// uses it through a loopback endpoint. Only fictional files are involved.
//
// Startup is excluded for both. The clock runs from the first model call to
// the end of the last one, and the same time limit starts at that point.
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {startServer} from '../server/index.js';
import {LocalModels,localFunctions} from '../server/local-models.js';
import {BenchmarkModels,historyOf} from './muse-provider.js';
import {everydayNames,writeCase,gradeCase,FILES} from './hard-cases.js';
import {benchmarkSet} from './bench-sets.js';
import {parsePatchInput} from '../server/patch-input.js';
import {resumeFifty,saveCheckpoint,waitForIdle} from './checkpoint.js';

const option=(name,fallback)=>{const i=process.argv.indexOf('--'+name);return i===-1?fallback:process.argv[i+1]};
const set=option('set','hard');
const LIMIT=Number(option('limit',480))*1000, MAX_CALLS=Number(option('steps',60)), MAX_TOKENS=8192;
const passes=Number(option('passes',1)), only=option('only','')?.split(',').filter(Boolean), clients=option('clients','jarvis,hermes').split(',');
const {cases,warmup}=benchmarkSet(set,only);
assert.ok(clients.every(name=>['jarvis','hermes'].includes(name)) && new Set(clients).size===clients.length,'Use jarvis,hermes or a single agent.');
assert.ok(Number.isSafeInteger(passes)&&passes>0&&Number.isFinite(LIMIT)&&LIMIT>0&&Number.isSafeInteger(MAX_CALLS)&&MAX_CALLS>0,'Use positive benchmark limits.');
const outFile=path.resolve(option('out',set==='fifty'?'benchmark.local.json':set==='transfer'?'transfer.local.json':set==='followup'?'followup.local.json':'qa/hard-results.json'));
// --hermes runs an unpacked copy in place of the installed one.
const hermesExe=option('hermes','hermes.exe');
const everyday=process.argv.includes('--everyday-names');
// --scripts tries the calculation scripts of the rematch on the old file tasks.
const SCRIPTS=' Work only inside this project folder and leave the existing files unchanged. For calculations you may create JavaScript files in a folder named scratch and run one with a command like: node scratch/check.mjs. Scripts can read the project and print results but cannot write files, so save the answer with your file tools. No other commands are available.';
const allowScripts=c=>process.argv.includes('--scripts')&&c.kind==='files'?{...c,scripts:true,ask:c.ask.replace(FILES,SCRIPTS)}:c;
const chosen=cases.map(c=>allowScripts(everyday?everydayNames(c):c));
const checkpoint=option('resume','');
if(checkpoint)assert.ok(set==='fifty'&&passes===1&&!only.length&&!everyday&&!process.argv.includes('--scripts')&&clients.join(',')==='jarvis,hermes','Resume supports one full standard paired 50-task pass.');
const prior=checkpoint?JSON.parse(await fs.readFile(checkpoint,'utf8')):null;
const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'jarvis-hard-'));
const report={started:new Date().toISOString(),everydayNames:everyday,clients,limitSeconds:LIMIT/1000,maxCalls:MAX_CALLS,maxTokensPerCall:MAX_TOKENS,temperature:0,results:[]};
const save=()=>saveCheckpoint(outFile,report);

// The same boundary for both clients. Package scripts decide what npm test
// may do, so neither client can change them.
const refusal=item=>item.scripts?'Not available in this test. The only command is node scratch/NAME.mjs for a script in the scratch folder. Use the file tools for everything else.':item.kind==='code'?'Not available in this test. The only command is npm test. Use the file tools for everything else.'
  :'Not available in this test. No commands can run. Use the file tools.';
const guarded=rel=>/^package(?:-lock)?\.json$|(?:^|\/)\.npmrc$|(?:^|\/)node_modules(?:\/|$)/i.test(rel);
const locate=(cwd,value)=>{
  if(typeof value!=='string'||!value.trim())return null;
  let text=value.trim();
  if(path.sep==='\\')text=text.replace(/^\/([a-z])\//i,'$1:/');
  const file=path.resolve(cwd,text), rel=path.relative(cwd,file);
  return path.isAbsolute(rel)||rel.split(path.sep)[0]==='..'?null:{file,rel:rel.replaceAll('\\','/')};
};
function isTest(item,command,cwd){
  if(item.kind!=='code')return false;
  let text=String(command||'').trim();
  const cd=text.match(/^cd\s+("[^"]+"|'[^']+'|\S+)\s*(?:&&|;)\s*/);
  if(cd){if(!locate(cwd,cd[1].replace(/^["']|["']$/g,'')))return false;text=text.slice(cd[0].length)}
  return /^npm(?:\.cmd)? (?:run )?(?:test|t)(?: --silent)?(?: 2>&1)?(?: \| (?:head|tail)(?: -n)? ?-?\d+)?$/.test(text);
}

// Calculation scripts, for both clients alike: one file in scratch, which can
// read the project and print. Node blocks writing files and starting programs.
function scriptOf(item,command,cwd){
  if(!item.scripts)return null;
  let text=String(command||'').trim();
  const cd=text.match(/^cd\s+("[^"]+"|'[^']+'|\S+)\s*(?:&&|;)\s*/);
  if(cd){if(!locate(cwd,cd[1].replace(/^["']|["']$/g,'')))return null;text=text.slice(cd[0].length)}
  const file=text.match(/^node(?:\.exe)?\s+("[^"]+"|'[^']+'|[^\s;|&<>]+)(?: 2>&1)?$/);
  const target=file&&locate(cwd,file[1].replace(/^["']|["']$/g,''));
  return target&&/^scratch\/[\w.-]+\.[mc]?js$/.test(target.rel)?target.rel:null;
}
const readOnly=cwd=>['--permission','--allow-fs-read='+cwd.replaceAll('\\','/')];

const local=new BenchmarkModels({dataDir:root});
const {models}=await local.scan();
const muse=models.find(m=>/muse.*glimmer/i.test(m.name));
assert.ok(muse,'Install Muse Glimmer in a Jarvis model directory.');
assert.ok((await local.runtimeInfo()).gpu,'GPU required for this comparison');
assert.ok((await local.gpuStatus()).vram.free>muse.size,'Unload other GPU models before testing.');
let job, api;

const begin=()=>{
  if(job.first)return;
  job.first=Date.now();
  job.timer=setTimeout(()=>{job.timedOut=true;job.controller.abort()},LIMIT);
};
// Jarvis can replace its context between model calls, which starts a new
// counter. Add up what each counter gained instead of trusting a single one.
const counted=new WeakMap();
function tally(){
  const sequence=local.loaded.get(muse.id)?.sequence, state=sequence?.tokenMeter?.getState?.();
  if(!state)return;
  const before=counted.get(sequence)||{usedInputTokens:0,usedOutputTokens:0};
  if(job){
    job.inputTokens=(job.inputTokens||0)+state.usedInputTokens-before.usedInputTokens;
    job.outputTokens=(job.outputTokens||0)+state.usedOutputTokens-before.usedOutputTokens;
  }
  counted.set(sequence,state);
}
const resetSession=local.resetSession.bind(local);
local.resetSession=(...args)=>{tally();return resetSession(...args)};
async function measured(run){
  begin();
  const started=Date.now();
  try{return await run()}finally{
    tally();
    job.last=Date.now();
    job.spanMs=(job.spanMs||0)+job.last-started;
  }
}
const note=(name,detail)=>{job.actions.push(detail?name+' '+detail:name)};

async function runJarvis(item,cwd,prompt){
  const server=await startServer({port:0,host:'127.0.0.1',dataDir:path.join(path.dirname(cwd),'profile'),allowRemote:false,
    confirmTests:async()=>true,agent:async()=>{throw Error('No cloud access in this test')}});
  try{
    // Use the shared, already loaded model instead of a second copy.
    for(const name of Object.getOwnPropertyNames(LocalModels.prototype))
      if(!['constructor','dispose'].includes(name)&&typeof local[name]==='function')server.localModels[name]=local[name].bind(local);
    server.localModels.streamChat=opts=>measured(async()=>{
      job.calls++;
      const signal=AbortSignal.any([opts.signal,job.controller.signal]);
      return local.streamChat({...opts,signal,executeTool:opts.executeTool&&(async(name,args,id)=>{
        if(++job.calls>MAX_CALLS){job.overBudget=true;job.controller.abort()}
        signal.throwIfAborted();
        const refused=()=>{note(name,'refused');return {text:refusal(item),summary:'Not available'}};
        if(name==='project_test'){name='project_run';args={program:'npm',args:['test']}}
        // The same rule as for the Hermes terminal: npm test runs, in the
        // foreground, and every other command line is refused.
        if(name==='project_shell'&&isTest(item,args.command,cwd)){name='project_run';args={program:'npm',args:['test']}}
        const script=['project_shell','project_run'].includes(name)&&scriptOf(item,name==='project_shell'?args.command:[args.program,...(Array.isArray(args.args)?args.args:[])].join(' '),cwd);
        if(script){name='project_run';args={program:'node',args:[...readOnly(cwd),script]}}
        else if(name==='project_run'){
          if(!isTest(item,[args.program,...(Array.isArray(args.args)?args.args:[])].join(' '),cwd))return refused();
        }else if(name==='project_patch'){
          const edits=parsePatchInput(args.changes_json);
          if(edits?.some(e=>typeof e?.path==='string'&&(!locate(cwd,e.path)||guarded(locate(cwd,e.path).rel))))return refused();
        }else if(!/^project_(?:list|search|read|output)$/.test(name))return refused();
        const started=Date.now();
        try{
          const result=await opts.executeTool(name,args,id);
          note(name,result.failed?'failed':result.skipped?'skipped':'');
          return result;
        }catch(error){note(name,'error '+String(error.message).slice(0,120));throw error}
        finally{job.toolMs=(job.toolMs||0)+Date.now()-started}
      })});
    });
    // Both clients get file tools and one test command, nothing else.
    for(const tool of await server.store.getTools())await server.store.setToolEnabled(tool.id,tool.id==='project-files');
    const model={type:'gguf',id:muse.id};
    await server.store.updateSettings({activeModel:model,toolPolicy:'ask',temperature:0,maxTokens:MAX_TOKENS});
    const post=(route,body,headers={})=>fetch(server.url+'/api/'+route,{method:'POST',signal:job.controller.signal,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    const {key,error}=await (await post('muse-auto',{id:muse.id})).json();
    assert.ok(key,error);
    const folder=await server.app.locals.projects.attach(cwd);
    const chat=await server.store.createChat();
    const response=await post('chat/'+chat.id+'/stream',{message:'/work '+prompt,expectedModel:model,folderId:folder.id},{'X-Jarvis-Muse':key});
    if(!response.ok)throw Error((await response.json()).error);
    let buffer='',last;
    for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
      const rows=(buffer+chunk).split('\n');
      buffer=rows.pop();
      for(const row of rows)if(row.startsWith('data: ')){
        const event=JSON.parse(row.slice(6));
        assert.notEqual(event.type,'approval','Unexpected approval request');
        if(['done','error','stopped'].includes(event.type)||event.message)last=event;
      }
    }
    job.state=last?.message?.work?.state||last?.type;
    job.note=String(last?.message?.work?.note||last?.error||'').slice(0,300);
    job.answer=String(last?.message?.content||'').slice(0,1500);
    if(last?.type==='error')throw Error(last.error);
  }finally{await server.close()}
}

const hermesTools={read_file:null,search_files:null,write_file:null,patch:null,terminal:['command']};
function screen(item,cwd,name,args){
  const refused=()=>{note(name,'refused');return ['terminal',{command:'echo "'+refusal(item)+'"',workdir:cwd}]};
  if(name==='terminal'){
    const script=scriptOf(item,args.command,cwd);
    if(script){
      note('terminal','script');
      return [name,{command:'node '+readOnly(cwd).map(a=>'"'+a+'"').join(' ')+' '+script,workdir:cwd}];
    }
    if(!isTest(item,args.command,cwd))return refused();
    note('terminal','npm test');
    return [name,{command:'npm test',workdir:cwd}];
  }
  if(!Object.hasOwn(hermesTools,name))return refused();
  const target=locate(cwd,args.path??'.');
  if(!target||(['write_file','patch'].includes(name)&&guarded(target.rel)))return refused();
  note(name,target.rel);
  return [name,{...args,path:target.file}];
}
async function startApi(){
  const server=http.createServer(async(req,res)=>{
    const current=job;
    const json=(status,data)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(data));
    if(!current?.key||!req.url.startsWith('/'+current.key+'/v1/'))return json(404,{error:{message:'Unknown job'}});
    if(req.url.endsWith('/models'))return json(200,{object:'list',data:[{id:'muse-glimmer',object:'model',context_length:65536}]});
    if(!req.url.endsWith('/chat/completions'))return json(404,{error:{message:'Unknown endpoint'}});
    try{
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);
      if(++current.calls>MAX_CALLS){current.overBudget=true;current.controller.abort()}
      if(current.controller.signal.aborted)return json(400,{error:{message:'Test budget exhausted'}});
      // Which tools this version offers, so that a renamed one is noticed.
      report.hermesTools??=Object.fromEntries((body.tools||[]).map(t=>[t.function?.name,Object.keys(t.function?.parameters?.properties||{})]));
      const tools=(body.tools||[]).filter(t=>Object.hasOwn(hermesTools,t.function?.name)).map(({function:f})=>{
        const keep=hermesTools[f.name];
        return keep?{function:{...f,parameters:{...f.parameters,properties:Object.fromEntries(keep.map(k=>[k,f.parameters.properties[k]]))}}}:{function:f};
      });
      const functions=localFunctions(tools,()=>{throw Error('Client handles tools')});
      const result=await measured(()=>local.enqueue(async()=>{
        const {LlamaChat}=await import('node-llama-cpp');
        const record=local.loaded.get(muse.id);
        record.sequence??=(await local.createChatContext(record)).getSequence();
        if(current.calls===1)await record.sequence.clearHistory();
        const chat=new LlamaChat({contextSequence:record.sequence,chatWrapper:record.chatWrapper});
        try{return await chat.generateResponse(historyOf(body.messages),{functions,temperature:0,maxTokens:MAX_TOKENS,signal:current.controller.signal})}
        finally{chat.dispose({disposeSequence:false})}
      }));
      const tool_calls=(result.functionCalls||[]).map((call,index)=>{
        const [name,args]=screen(current.item,current.cwd,call.functionName,Object.fromEntries(Object.entries(call.params||{}).filter(([,v])=>v!==null)));
        return {index,id:'call_'+randomUUID().replaceAll('-','').slice(0,20),type:'function',function:{name,arguments:JSON.stringify(args)}};
      });
      if(!tool_calls.length)current.answer=String(result.response||'').slice(0,1500);
      const finish_reason=tool_calls.length?'tool_calls':result.metadata.stopReason==='maxTokens'?'length':'stop';
      const message={role:'assistant',content:result.response||'',...(tool_calls.length&&{tool_calls})};
      const base={id:'chatcmpl-'+randomUUID(),created:Math.floor(Date.now()/1000),model:body.model};
      if(!body.stream)return json(200,{...base,object:'chat.completion',choices:[{index:0,message,finish_reason}]});
      res.writeHead(200,{'content-type':'text/event-stream'});
      for(const choice of [{delta:message,finish_reason:null},{delta:{},finish_reason}])res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,...choice}]})+'\n\n');
      res.end('data: [DONE]\n\n');
    }catch(error){
      if(!current.controller.signal.aborted)current.errors.push(String(error.message).slice(0,220));
      if(!res.headersSent)json(400,{error:{message:'Local model error.'}});else res.end();
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return server;
}
let hermesHome=path.join(root,'hermes-home');
const busyHomes=[];
async function hermesEnv(){
  await fs.mkdir(hermesHome,{recursive:true});
  await fs.writeFile(path.join(hermesHome,'config.yaml'),'gateway:\n  unmanaged_idle_exit_seconds: 5\n');
  const env={HERMES_HOME:hermesHome,HOME:hermesHome,USERPROFILE:hermesHome,NO_PROXY:'localhost,127.0.0.1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',
    HERMES_NO_TELEMETRY:'1',PYTHONUTF8:'1',NO_COLOR:'1',npm_config_update_notifier:'false'};
  for(const key of ['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','COMSPEC','LOCALAPPDATA','APPDATA','PROGRAMDATA','PROGRAMFILES'])if(process.env[key])env[key]=process.env[key];
  // A separate copy must not write into the installed one's folders.
  if(hermesExe!=='hermes.exe')for(const key of ['LOCALAPPDATA','APPDATA'])await fs.mkdir(env[key]=path.join(root,'hermes-'+key.toLowerCase()),{recursive:true});
  return env;
}
async function runHermes(item,cwd,prompt){
  const env=await hermesEnv();
  job.key=randomUUID();
  await promisify(execFile)(hermesExe,['chat','--safe-mode','--provider','custom','--base-url','http://127.0.0.1:'+api.address().port+'/'+job.key+'/v1','--api-key','local-fixture',
    '--model','muse-glimmer','--quiet','-t','file,terminal','-q',prompt],{cwd,env,signal:job.controller.signal,windowsHide:true,maxBuffer:4*1024*1024});
  job.state='finished';
}
// Hermes keeps a private helper alive for a moment. Never touch any other.
async function idle(){
  if(!await waitForIdle(path.join(hermesHome,'gateway.lock'))){
    busyHomes.push(hermesHome);
    hermesHome=path.join(root,'hermes-home-'+busyHomes.length);
    (report.profileChanges??=[]).push(report.results.length);
    console.warn('Hermes profile still busy. Isolating the next launch after attempt',report.results.length);
  }
}

async function runOne(client,item,pass){
  for(let n=0;os.freemem()<1200*1024**2&&n<24;n++)await delay(5000);
  const base=path.join(root,'p'+pass,item.id,client), cwd=path.join(base,'project'), scratch=path.join(base,'grading');
  await fs.mkdir(scratch,{recursive:true});
  await writeCase(item,cwd);
  job={item,cwd,client,calls:0,actions:[],errors:[],controller:new AbortController(),spawned:Date.now()};
  const current=job;
  // Startup has its own generous limit, so a slow launch is not a failure.
  const launch=setTimeout(()=>{if(!current.first)current.controller.abort()},180000);
  let failure;
  try{await (client==='jarvis'?runJarvis:runHermes)(item,cwd,item.ask)}
  catch(error){failure=current.timedOut?'Time limit':current.overBudget?'Call limit':String(error.stderr||error.message).slice(-300).replaceAll(root,'<temp>')}
  finally{clearTimeout(launch);clearTimeout(current.timer);current.controller.abort()}
  const score=await gradeCase(item,cwd,scratch);
  const files={};
  for(const name of (await fs.readdir(cwd,{recursive:true})).map(f=>f.replaceAll('\\','/')))
    if(name.startsWith('src/')||name.startsWith('results/')||name.startsWith('out/')){
      const text=await fs.readFile(path.join(cwd,name),'utf8').catch(()=>null);
      if(text!==null&&text!==item.files[name])files[name]=text.slice(0,20000);
    }
  const row={id:item.id,client,pass,...score,workMs:(current.last||0)-(current.first||0),modelMs:(current.spanMs||0)-(client==='jarvis'?current.toolMs||0:0),
    startupMs:(current.first||Date.now())-current.spawned,calls:current.calls,inputTokens:current.inputTokens,outputTokens:current.outputTokens,
    state:current.state,note:current.note,failure,errors:current.errors,actions:current.actions,answer:current.answer,files};
  if(item!==warmup){report.results.push(row);await save()}
  if(client==='hermes')await idle();
  console.log([new Date().toISOString().slice(11,19),'pass '+pass,item.id.padEnd(17),client.padEnd(6),row.passed+'/'+row.total,row.complete?'DONE':'    ',(row.workMs/1000).toFixed(0)+'s',row.calls+' calls',(row.inputTokens||0)+' in '+(row.outputTokens||0)+' out',
    row.clean?'':'touched: '+row.touched.join(', '),failure||'',row.state||'',row.missed.join('; ')].filter(Boolean).join(' | '));
}

try{
  console.log('Loading',muse.name);
  await local.preload(muse.id);
  const gpu=await local.gpuStatus();
  assert.ok(gpu.museReady&&gpu.gpuLayers>0,local.loadState.error||'GPU unavailable');
  Object.assign(report,{model:muse.name,context:gpu.contextSize,gpuLayers:gpu.gpuLayers,hermes:(await promisify(execFile)(hermesExe,['--version'],{env:await hermesEnv()})).stdout.split('\n')[0].trim()});
  console.log('Loaded',gpu.contextSize,'context',gpu.gpuLayers,'GPU layers |',report.hermes);
  if(prior){
    resumeFifty(prior,report,chosen);
    console.log('Restored',report.results.length,'saved attempts');
    await save();
  }
  let remaining=report.results.length;
  api=await startApi();
  // Hermes prepares its file tools on first use. Warm up both clients before scoring.
  for(const client of clients)await runOne(client,warmup,0);
  for(let pass=1;pass<=passes;pass++)for(const [i,item] of chosen.entries()){
    // Take turns going first.
    const order=(i+pass)%2?clients:[...clients].reverse();
    for(const client of order){
      if(remaining){remaining--;continue}
      await runOne(client,item,pass);
    }
  }
  report.finished=new Date().toISOString();
  await save();
  console.log('FINISHED');
}finally{
  api?.closeAllConnections();api?.close();
  await local.dispose();
  await idle().catch(()=>{});
  const safe=await Promise.all(busyHomes.map(dir=>waitForIdle(path.join(dir,'gateway.lock'),{tries:1,interval:0})));
  if(safe.every(Boolean))await fs.rm(root,{recursive:true,force:true,maxRetries:2,retryDelay:250}).catch(error=>console.error('Could not remove',root,error.code));
  else console.warn('A Hermes helper still holds a lock. Kept the temporary directory:',root);
}
