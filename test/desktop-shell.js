import {fork} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Start the desktop program with a stand-in for Electron. See fake-electron.cjs.
export async function desktopShell(t,{dataDir}={}) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-shell-'));
  dataDir??=path.join(tmp,'data');
  const env={...process.env,JARVIS_PORT:'0',JARVIS_DATA_DIR:dataDir,JARVIS_MODELS_DIRS:tmp};
  delete env.JARVIS_SILENT;
  delete env.NODE_TEST_CONTEXT;
  const child=fork(fileURLToPath(new URL('./fake-electron.cjs',import.meta.url)),{env,execArgv:[],stdio:['ignore','ignore','pipe','ipc']});
  let errors='',next=0;
  child.stderr.on('data',text=>{errors+=text});
  const waiting=new Map(), gone=new Promise(resolve=>child.once('exit',resolve));
  const close=async()=>{child.kill();await gone};
  t.after(async()=>{await close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:200})});
  const url=await new Promise((resolve,reject)=>{
    child.on('message',message=>{
      if(message.ready)return resolve(message.ready);
      if(message.failed)return reject(Error(message.failed));
      const entry=waiting.get(message.id);
      waiting.delete(message.id);
      if(message.error)entry?.reject(Error(message.error));else entry?.resolve(message.value);
    });
    child.once('exit',()=>{const error=Error('The desktop program ended. '+errors.slice(0,2000));reject(error);for(const entry of waiting.values())entry.reject(error)});
  });
  const tell=(action,value)=>new Promise((resolve,reject)=>{waiting.set(++next,{resolve,reject});child.send({id:next,action,value})});
  return {url:new URL(url).origin,dataDir,tmp,close,tell,errors:()=>errors,
    invoke:(channel,...args)=>tell('invoke',{channel,args}),
    invokeAs:(as,channel,...args)=>tell('invoke',{channel,args,as}),
    state:()=>tell('state')};
}
