// Optional transport comparison. A scripted provider measures recovery from
// a single outage, not model quality. No user profile or paid API is used.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-transport-'));
const hermesHome=path.join(root,'hermes');
// Current Hermes builds keep a private helper alive after a one-shot query.
// Wait for our test home to go idle. Never stop a user's existing gateway.
async function waitForIdle(){
  const lock=path.join(hermesHome,'gateway.lock');
  for(let i=0;i<90;i++){
    let data;
    try{data=await fs.readFile(lock,'utf8')}catch(error){if(error.code==='ENOENT')return;throw error}
    const pid=JSON.parse(data).pid;
    if(!Number.isSafeInteger(pid)||pid<=0)return;
    try{process.kill(pid,0)}catch(error){if(error.code==='ESRCH')return;throw error}
    await delay(500);
  }
  throw new Error('Temporary Hermes gateway still running in '+hermesHome);
}
const objective='Reply with the number of minutes in two hours. Return only the number.';
const attempts={jarvis:0,hermes:0};
const endpoint=http.createServer(async(req,res)=>{
  const [client] = req.url.slice(1).split('/');
  if(!Object.hasOwn(attempts,client))return res.writeHead(404).end();
  const json=(status,data)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(data));
  if(req.url.endsWith('/models'))return json(200,{object:'list',data:[{id:'fixture',object:'model'}]});
  if(!req.url.endsWith('/chat/completions'))return json(404,{error:{message:'Unsupported endpoint'}});
  let raw='';
  for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);
  if(!JSON.stringify(body.messages).includes(objective))return json(400,{error:{message:'Unexpected request'}});
  if(++attempts[client]===1)return json(503,{error:{message:'Synthetic temporary outage',type:'server_error'}});
  const base={id:'chatcmpl-local',created:Math.floor(Date.now()/1000),model:'fixture'};
  if(!body.stream)return json(200,{...base,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:'120'},finish_reason:'stop'}]});
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{delta:{role:'assistant',content:'120'},finish_reason:null},{delta:{},finish_reason:'stop'}]){
    res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,...choice}]})+'\n\n');
  }
  res.end('data: [DONE]\n\n');
});
let server;
try{
  await new Promise(resolve=>endpoint.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+endpoint.address().port;
  server=await startServer({port:0,host:'127.0.0.1',dataDir:path.join(root,'jarvis'),allowRemote:false});
  await server.store.updateSettings({activeModel:{type:'local'},model:'fixture',baseUrl:base+'/jarvis/v1',toolPolicy:'ask'});
  const task=await server.agent.subagents.spawn({objective,tools:[],timeoutSeconds:60});
  console.log('Jarvis',task.status,'requests',attempts.jarvis);
  assert.equal(task.result,'120');
  assert.equal(attempts.jarvis,2);
  const env={HERMES_HOME:hermesHome,HOME:root,USERPROFILE:root,NO_PROXY:'localhost,127.0.0.1',
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',HERMES_NO_TELEMETRY:'1',PYTHONUTF8:'1'};
  for(const key of ['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','COMSPEC','LOCALAPPDATA','APPDATA','PROGRAMDATA','PROGRAMFILES']){
    if(process.env[key])env[key]=process.env[key];
  }
  await fs.mkdir(env.HERMES_HOME);
  await fs.writeFile(path.join(hermesHome,'config.yaml'),'gateway:\n  unmanaged_idle_exit_seconds: 5\n');
  const {stdout}=await promisify(execFile)(process.platform==='win32'?'hermes.exe':'hermes',
    ['chat','--safe-mode','--provider','custom','--base-url',base+'/hermes/v1','--api-key','local-fixture',
      '--model','fixture','--quiet','-t','todo','-q',objective],
    {cwd:root,env,timeout:90000,windowsHide:true,maxBuffer:1024*1024});
  assert.match(stdout,/\b120\b/);
  assert.ok(attempts.hermes>=2);
  console.log('Hermes recovered, requests',attempts.hermes);
} catch(error){
  console.error('Transport comparison incomplete',error.code || error.name,attempts,String(error.stderr||error.message).slice(-600));
  process.exitCode=1;
} finally {
  await server?.close();
  endpoint.closeAllConnections();
  endpoint.close();
  await waitForIdle();
  await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}
