// Opt-in live GPU checks. Run separately from the offline test suite.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes,randomInt} from 'node:crypto';
import {startServer} from '../server/index.js';
import {fileAction} from '../server/workspace.js';

async function send(server,expectedModel,message,{folderId,edit=false,thread,denyReads=false}={}) {
  const chat=thread??await server.store.createChat();
  const signal=AbortSignal.timeout(180_000);
  async function post(route,body) {
    const response=await fetch(server.url+'/api/'+route,{method:'POST',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error(await response.text());
    return response;
  }
  const response=await post('chat/'+chat.id+'/stream',{message,expectedModel,folderId});
  let buffer='',answer;
  for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
    const lines=(buffer+chunk).split('\n');
    buffer=lines.pop();
    for(const line of lines.filter(l=>l.startsWith('data: '))) {
      const event=JSON.parse(line.slice(6));
      if(event.type==='error')throw Error(event.error);
      if(event.type==='approval'){
        const {name,id}=event.approval;
        const approved=name==='calculate' || (!denyReads && (
          Boolean(folderId && (['project_list','project_search','project_read'].includes(name) ||
          (edit && name==='project_patch'))) || name==='read_file' && event.approval.args.name==='Inventory.txt'));
        console.log(approved?'Allowed':'Denied',name);
        await (await post('tool-approvals/'+id,{approved})).text();
      }
      if(event.type==='done')answer=event.message;
    }
  }
  assert.ok(answer,'Chat closed without an answer');
  const {generation}=await server.localModels.gpuStatus();
  console.log({answer:answer.content.slice(0,500),state:answer.work?.state,
    steps:answer.steps?.map(s=>[s.name,s.status]),tokensPerSecond:generation?.tokensPerSecond,
    firstTokenMs:generation?.firstTokenMs,outputTokens:generation?.outputTokens,reusedTokens:generation?.reusedTokens});
  assert.ok(generation?.outputTokens && answer.localUsage?.modelId===expectedModel.id,'Expected local model generation');
  return answer;
}

async function check(server,root) {
  const {store,localModels}=server;
  // Present the same tool choices as a fresh profile. Only the explicit
  // allowlist above can run, including when the model picks the wrong tool.
  console.log('Enabled tools',(await store.getTools()).filter(t=>t.enabled).map(t=>t.id));
  const {models}=await localModels.scan();
  const muse=models.find(m=>/muse.*glimmer/i.test(m.name));
  assert.ok(muse,'Install Muse Glimmer in a Jarvis model directory first');
  const runtime=await localModels.runtimeInfo();
  assert.ok(runtime.gpu,runtime.error||'GPU unavailable');
  const before=await localModels.gpuStatus();
  assert.ok(before.vram?.free>muse.size,'Insufficient free VRAM. Unload the other model before testing.');
  const model={type:'gguf',id:muse.id};
  await store.updateSettings({activeModel:model,toolPolicy:'ask',temperature:0});
  console.log('Loading',muse.name,before.backend,before.devices);
  const start=Date.now();
  let minFree=os.freemem();
  const progress=setInterval(()=>{
    minFree=Math.min(minFree,os.freemem());
    console.log('Load progress',Math.round(localModels.loadState.progress*100)+'%',Math.round(os.freemem()/2**20),'MiB system RAM free');
  },10000);
  try{await localModels.preload(model.id)}finally{clearInterval(progress)}
  const gpu=await localModels.gpuStatus();
  assert.ok(gpu.museReady && gpu.gpuLayers>0,gpu.error||'Muse did not load on the GPU');
  console.log({loadMs:Date.now()-start,minSampledFreeRamMiB:Math.round(minFree/2**20),contextSize:gpu.contextSize,gpuLayers:gpu.gpuLayers,
    freeGiB:(gpu.vram.free/2**30).toFixed(2),usedGiB:(gpu.vram.used/2**30).toFixed(2)});
  const project=path.join(root,'project');
  await fs.mkdir(path.join(project,'src'),{recursive:true});
  const file=path.join(project,'src','cost.js');
  const initial='export const price = 17;\nexport const quantity = 8;\n';
  await fs.writeFile(file,initial);
  const {id}=await server.app.locals.projects.attach(project);
  const failures=[];
  async function run(name,fn){
    console.log(name);
    try{await fn()}catch(error){failures.push(error);console.error(error.message)}
  }
  await run('Reasoning and a correction in the same conversation',async()=>{
    const thread=await store.createChat();
    const answer=await send(server,model,'A box held 17 red washers and 13 blue washers. I removed four red washers and seven blue washers. How many remain? Reply with only the number.',{thread});
    assert.equal(answer.content.trim(),'19');
    const correction=await send(server,model,'Correction, I actually removed only two blue ones. Everything else stayed the same. How many are left now? Reply with only the number.',{thread});
    assert.equal(correction.content.trim(),'24');
  });
  await run('Read a project file and handle a changed file on follow-up',async()=>{
    const opts={folderId:id,thread:await store.createChat()};
    const answer=await send(server,model,'Inspect src/cost.js in the selected project. Multiply the price by the quantity. Reply with only the number.',opts);
    assert.ok(answer.steps?.some(s=>s.name==='project_read' && s.status==='done'),'Missing file read');
    assert.equal(answer.content.trim(),'136');
    assert.equal(await fs.readFile(file,'utf8'),initial);
    const price=randomInt(21,50);
    try{
      await fs.writeFile(file,initial.replace('17;',price+';'));
      const next=await send(server,model,'I changed the price in that file. Read it again and recalculate the same total. Reply with only the number.',opts);
      assert.ok(next.steps?.some(s=>s.name==='project_read' && s.status==='done'),'Missing fresh file read');
      assert.equal(next.content.trim(),String(price*8));
    }finally{await fs.writeFile(file,initial)}
  });
  await run('Edit and verify',async()=>{
    const answer=await send(server,model,'/work Change the quantity in src/cost.js to 9. Preserve all other text. Verify the resulting file.',{folderId:id,edit:true});
    assert.equal(await fs.readFile(file,'utf8'),initial.replace('8;','9;'));
    assert.equal(answer.work?.state,'review');
    assert.ok(answer.work.editedFiles?.some(f=>f.path==='src/cost.js' && f.status==='verified'));
  });
  await run('Find evidence beyond the first workspace page',async()=>{
    const code=randomBytes(4).toString('hex');
    const content=Array.from({length:450},(_,i)=>'Bin '+i+' contains washers.').join('\n')+'\nShipment reference = '+code;
    await fileAction('create_file',{name:'Inventory.txt',content},store.dataDir);
    const answer=await send(server,model,'In the saved workspace file Inventory.txt, what is the shipment reference? Reply with only the reference.');
    assert.ok(answer.steps?.some(s=>s.name==='read_file' && s.status==='done'),'Missing workspace read');
    assert.equal(answer.content.trim(),code);
  });
  await run('Respect a denied workspace read',async()=>{
    const answer=await send(server,model,'Check the shipment reference in the saved workspace file Inventory.txt. If access is denied, reply with only DENIED.',{denyReads:true});
    assert.equal(answer.steps?.length,1);
    assert.equal(answer.steps[0].name,'read_file');
    assert.equal(answer.steps[0].status,'skipped');
    assert.equal(answer.content.trim(),'DENIED');
  });
  await run('Local recall across two different chats',async()=>{
    const marker='LARCH'+randomInt(1000,9999);
    await send(server,model,'For the copper observatory, the shipment label is '+marker+'. Reply with only the label.');
    const answer=await send(server,model,'What shipment label did I give you for the copper observatory in the earlier chat? Reply with the label alone.');
    assert.equal(answer.content.trim(),marker);
  });
  await run('Background task and checkpoint handoff',async()=>{
    const response=await fetch(server.url+'/api/agent/tasks',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({objective:'Compute 12 plus 5. Answer with only the number.',followups:['Double the numeric answer from the preceding stage. Return only the number.'],tools:[],wait:true,timeoutSeconds:180})});
    const {task,error}=await response.json();
    assert.equal(task?.status,'done',error||task?.error);
    assert.equal(task.completed,2);
    assert.equal(task.result.trim(),'34');
    console.log('Completed two stages. Result',task.result);
  });
  if(failures.length)throw new AggregateError(failures,'Live Muse checks failed');
}

const tmp=await fs.realpath(os.tmpdir());
const root=await fs.mkdtemp(path.join(tmp,'jarvis-muse-'));
let server;
try{
  server=await startServer({port:0,dataDir:path.join(root,'data'),confirmTests:async()=>false,
    agent:async()=>{throw Error('Cloud access disabled in live Muse checks')}});
  await check(server,root);
}finally{
  await server?.close();
  if(path.dirname(root)===tmp && path.basename(root).startsWith('jarvis-muse-'))
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
}
