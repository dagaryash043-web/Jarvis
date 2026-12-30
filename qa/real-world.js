// Opt-in end-to-end comparison. Uses only a local model and fictional files.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {createProvider} from './muse-provider.js';
import {cases,grade} from './real-world-cases.js';
import {semanticRecall} from '../server/learning.js';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-comparison-'));
const limit=180000;
const flags=process.argv.slice(2);
const jarvisOnly=flags.includes('--jarvis-only');
const warm=flags.includes('--reuse-profile');
const autoPlan=!flags.includes('--direct');
const selected=flags.filter(f=>!['--jarvis-only','--check-memory','--reuse-profile','--direct'].includes(f));
const profiles=[];
const report={started:new Date().toISOString(),autoPlan,reuseProfile:warm,timeoutSeconds:limit/1000,maxRequests:16,maxTokensPerRequest:1536,results:[]};
const runJarvis=async(job,baseUrl,objective)=>{
  const dataDir=path.dirname(job.cwd);
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false});
  try{
    await server.store.updateSettings({activeModel:{type:'local'},baseUrl,model:'muse-glimmer',temperature:0,toolPolicy:'ask'});
    const response=await fetch(server.url+'/api/agent/tasks',{method:'POST',headers:{'content-type':'application/json'},signal:job.signal,
      body:JSON.stringify({objective,tools:['read_file'],outputName:job.output,autoPlan,timeoutSeconds:limit/1000,wait:true})});
    const {task,error}=await response.json();
    if(task?.status!=='done')throw Error(error||task?.error||'Jarvis did not complete.');
    job.stages=task.completed;
  }finally{await server.close()}
};
const runHermes=async(job,baseUrl,objective)=>{
  const home=path.dirname(job.cwd);
  const env={HERMES_HOME:path.join(home,'hermes'),HOME:home,USERPROFILE:home,NO_PROXY:'localhost,127.0.0.1',
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',HERMES_NO_TELEMETRY:'1',PYTHONUTF8:'1'};
  for(const key of ['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','COMSPEC','LOCALAPPDATA','APPDATA','PROGRAMDATA','PROGRAMFILES']){
    if(process.env[key])env[key]=process.env[key];
  }
  if(!profiles.includes(env.HERMES_HOME)){
    await fs.mkdir(env.HERMES_HOME);
    profiles.push(env.HERMES_HOME);
    await fs.writeFile(path.join(env.HERMES_HOME,'config.yaml'),'gateway:\n  unmanaged_idle_exit_seconds: 5\n');
  }
  await promisify(execFile)(process.platform==='win32'?'hermes.exe':'hermes',
    ['chat','--safe-mode','--provider','custom','--base-url',baseUrl,'--api-key','local-fixture',
      '--model','muse-glimmer','--quiet','-t','file','-q',objective],
    {cwd:job.cwd,env,signal:job.signal,timeout:limit,windowsHide:true,maxBuffer:1024*1024});
};

async function runClient(client,item,provider){
  const name=item.id+'/'+client;
  // Avoid starting another client while the host is paging under unrelated
  // workloads. The identical task deadline starts once the machine is ready.
  for(let n=0;os.freemem()<1500*1024**2 && n<30;n++){
    if(n%6===0)console.log('Waiting for free memory before',name);
    await delay(5000);
  }
  const cwd=path.join(root,warm?'session':item.id,client,'workspace');
  await fs.mkdir(cwd,{recursive:true});
  if((await fs.readdir(cwd)).length)throw Error('Comparison requires an empty workspace.');
  await fs.writeFile(path.join(cwd,item.input),item.data,{flag:'wx'});
  const objective='Read '+item.input+' in the current workspace. '+item.ask+' Create '+item.output+' in the same workspace using your file tool. Leave the source untouched. Do not use a shell or any external services.';
  const timeout=AbortSignal.timeout(limit);
  const controller=new AbortController();
  const job={name,cwd,input:item.input,output:item.output,calls:0,actions:[],errors:[],signal:AbortSignal.any([timeout,controller.signal])};
  const started=Date.now();
  console.log('Starting',name);
  let failure;
  try{
    await (client==='jarvis'?runJarvis:runHermes)(job,provider.start(job),objective);
  }catch(e){failure=timeout.aborted?'Timeout':String(e.stderr||e.message).slice(-300).replaceAll(root,'<temp>')}
  finally{controller.abort()}
  const elapsedMs=Date.now()-started;
  const files=await fs.readdir(cwd);
  const untouched=(await fs.readFile(path.join(cwd,item.input),'utf8').catch(()=>null))===item.data;
  const text=await fs.readFile(path.join(cwd,item.output),'utf8').catch(()=>'');
  const score=await grade(item,text);
  const clean=untouched&&files.length===2&&job.actions.includes('read_file')&&job.actions.some(a=>['create_file','write_file'].includes(a));
  const row={id:item.id,client,...score,complete:score.complete&&clean&&!failure,clean,elapsedMs,modelMs:job.modelMs,calls:job.calls,
    actions:job.actions,stages:job.stages,errors:job.errors,failure,output:text.slice(0,4000)};
  report.results.push(row);
  console.log('Score',JSON.stringify(row));
  if(warm){
    // Keep only the temporary app profile. Never reuse a source, output,
    // conversation or model context between tasks.
    for(const file of [item.input,item.output]){
      if(files.includes(file))await fs.unlink(path.join(cwd,file));
    }
  }
}
async function idle(dir){
  for(let i=0;i<90;i++){
    const state=await fs.readFile(path.join(dir,'gateway.lock'),'utf8').catch(()=>null);
    if(!state)return;
    const {pid}=JSON.parse(state);
    if(!Number.isSafeInteger(pid)||pid<=0)return;
    try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return;throw e}
    await delay(500);
  }
  throw Error('The test gateway is still active in '+dir);
}
let provider;
async function checkMemory(local,id){
  const examples=[
    {date:'2026-04-11',excerpt:'I keep the orchid on the kitchen sill.'},
    {date:'2026-04-12',excerpt:'The spare apartment key is in the purple box.'},
    {date:'2026-04-14',excerpt:'I leave the bicycle in the shed.'}
  ];
  const checks=[
    ['Where did I say I left the two-wheeler?',2],
    ['Which spot did I pick for the indoor flower?',0],
    ['What was the name of my first teacher?',-1]
  ];
  report.memory=[];
  for(const [question,index] of checks){
    let valid=false;
    try{
      const chosen=await semanticRecall(local,id,question,examples,AbortSignal.timeout(60000));
      valid=examples.indexOf(chosen)===index;
    }catch(e){console.warn('Recall check error',e.message.slice(0,140))}
    report.memory.push({question,valid});
    console.log('Local recall',question,valid?'PASS':'FAIL');
  }
}
try{
  if(selected.some(name=>!cases.some(c=>c.id===name)))throw Error('Unknown case name. Available: '+cases.map(c=>c.id).join(', '));
  provider=await createProvider(root,flags.includes('--check-memory')?checkMemory:undefined);
  report.model=provider.model;
  for(const [i,item] of cases.entries()){
    if(selected.length&&!selected.includes(item.id))continue;
    const clients=jarvisOnly?['jarvis']:i%2?['hermes','jarvis']:['jarvis','hermes'];
    for(const client of clients){
      await runClient(client,item,provider);
    }
  }
  console.log('REPORT '+JSON.stringify(report));
  if(report.results.some(r=>r.errors.length||!r.complete)||report.memory?.some(r=>!r.valid))process.exitCode=1;
}finally{
  await provider?.close();
  await Promise.all(profiles.map(idle));
  await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}
