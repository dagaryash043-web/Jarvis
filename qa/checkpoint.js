import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';

export function resumeFifty(prior,run,tasks){
  assert.ok(!prior.finished&&Array.isArray(prior.results)&&prior.results.length<=100,'Expected an unfinished checkpoint.');
  for(const key of ['everydayNames','clients','limitSeconds','maxCalls','maxTokensPerCall','temperature','model','context','gpuLayers','hermes'])
    assert.deepEqual(prior[key],run[key],'Checkpoint setting differs: '+key);
  assert.ok(tasks.length===50&&!run.everydayNames&&run.clients.join(',')==='jarvis,hermes','Expected the complete two-client suite.');
  for(const [i,row] of prior.results.entries()){
    const item=tasks[Math.floor(i/2)],client=run.clients[(Math.floor(i/2)+i)%2];
    assert.ok(row.id===item.id&&row.client===client&&row.pass===1,'Unexpected checkpoint order at attempt '+(i+1));
    assert.ok(Number.isSafeInteger(row.total)&&row.total>0&&Number.isSafeInteger(row.passed)&&row.passed>=0&&row.passed<=row.total&&
      typeof row.clean==='boolean'&&row.complete===(row.clean&&row.passed===row.total),'Invalid checkpoint grade');
  }
  run.resumes=[...(prior.resumes||[]),{at:run.started,attempts:prior.results.length}];
  run.started=prior.started;
  run.results=prior.results;
  if(prior.profileChanges)run.profileChanges=[...prior.profileChanges];
  if(prior.hermesTools)run.hermesTools=prior.hermesTools;
}

export async function saveCheckpoint(file,run){
  const next=file+'.'+randomUUID()+'.tmp';
  await fs.writeFile(next,JSON.stringify(run,null,1)+'\n',{flag:'wx',mode:0o600});
  try{
    for(let n=0;;n++){
      try{await fs.rename(next,file);return}
      catch(error){
        if(n>=10||!['EBUSY','EPERM','EACCES'].includes(error.code))throw error;
        await delay(100);
      }
    }
  }finally{await fs.unlink(next).catch(()=>{})}
}

// Some Windows builds lock or rewrite the start of gateway.lock. Treat an
// unreadable or incomplete record as busy. Never signal a helper to exit.
export async function waitForIdle(file,{tries=60,interval=500}={}){
  for(let n=0;n<tries;n++){
    try{
      const record=JSON.parse(await fs.readFile(file,'utf8'));
      if(Number.isSafeInteger(record?.pid)&&record.pid>0){
        try{process.kill(record.pid,0)}catch(error){if(error.code==='ESRCH')return true}
      }
    }catch(error){if(error.code==='ENOENT')return true}
    await delay(interval);
  }
  return false;
}
