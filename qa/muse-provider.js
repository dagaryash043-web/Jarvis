// Loopback only. Both clients receive the same local GGUF, deterministic
// sampling, context and tool boundary. No scripted answers or tool execution.
import {LocalModels, localFunctions} from '../server/local-models.js';
import {randomUUID} from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';

const contentOf=m=>Array.isArray(m.content)?m.content.map(c=>c.text||'').join('\n'):String(m.content||'');
export function historyOf(messages){
  const history=[], calls=new Map();
  for(const m of messages){
    const text=contentOf(m);
    if(m.role==='system'||m.role==='developer')history.push({type:'system',text});
    if(m.role==='user')history.push({type:'user',text});
    if(m.role==='assistant'){
      const response=text?[text]:[];
      for(const c of m.tool_calls||[]){
        const call={type:'functionCall',name:c.function.name,params:JSON.parse(c.function.arguments||'{}'),result:''};
        response.push(call);
        calls.set(c.id,call);
      }
      if(response.length)history.push({type:'model',response});
    }
    if(m.role==='tool'&&calls.has(m.tool_call_id))calls.get(m.tool_call_id).result=text;
  }
  if(history.at(-1)?.type!=='model')history.push({type:'model',response:[]});
  return history;
}

// This allowance is shared by both clients in the comparison only. Keep
// headroom for the Windows compositor and other applications on the machine.
export class BenchmarkModels extends LocalModels {
  async createChatContext(record){
    record.contextSize=Math.min(record.contextSize,65536);
    return super.createChatContext(record);
  }
}
export async function createProvider(dir,beforeBenchmark){
  const local=new BenchmarkModels({dataDir:dir});
  const {models}=await local.scan();
  const muse=models.find(m=>/muse.*glimmer/i.test(m.name));
  assert.ok(muse,'Install Muse Glimmer in a Jarvis model directory.');
  const runtime=await local.runtimeInfo();
  assert.ok(runtime.gpu,'GPU required for this live comparison');
  assert.ok((await local.gpuStatus()).vram.free>muse.size,'Unload other GPU models before testing.');
  console.log('Loading',muse.name,runtime.gpu);
  const timer=setInterval(()=>console.log('Loading',Math.round(local.loadState.progress*100)+'%'),30000);
  try{await local.preload(muse.id)}finally{clearInterval(timer)}
  const gpu=await local.gpuStatus();
  assert.ok(gpu.museReady&&gpu.gpuLayers>0,local.loadState.error||'GPU unavailable');
  console.log('Loaded',gpu.contextSize,'context',gpu.gpuLayers,'GPU layers');
  if(beforeBenchmark){
    try{await beforeBenchmark(local,muse.id)}catch(error){await local.dispose();throw error}
  }
  const {LlamaChat}=await import('node-llama-cpp');
  const record=local.loaded.get(muse.id);
  const sequence=record.sequence??(await local.createChatContext(record)).getSequence();
  const chat=new LlamaChat({contextSequence:sequence,chatWrapper:record.chatWrapper});
  let active;
  const api=http.createServer(async(req,res)=>{
    const job=active;
    const json=(status,data)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(data));
    if(!job||!req.url.startsWith('/'+job.key+'/v1/'))return json(404,{error:{message:'Unknown job'}});
    if(req.url.endsWith('/models'))return json(200,{object:'list',data:[{id:'muse-glimmer',object:'model',context_length:gpu.contextSize}]});
    if(!req.url.endsWith('/chat/completions'))return json(404,{error:{message:'Unknown endpoint'}});
    try{
      let raw='';
      for await(const chunk of req){raw+=chunk;if(raw.length>1000000)throw Error('Prompt too large')}
      const body=JSON.parse(raw);
      const tools=(body.tools||[]).filter(t=>['read_file','write_file','create_file'].includes(t.function?.name));
      const functions=localFunctions(tools,()=>{throw Error('Client handles tools')});
      const count=++job.calls;
      if(count>16 || job.signal.aborted)return json(400,{error:{message:'Comparison budget exhausted'}});
      const started=Date.now();
      const result=await local.enqueue(async()=>{
        job.signal.throwIfAborted();
        if(count===1)await sequence.clearHistory();
        return chat.generateResponse(historyOf(body.messages),{functions,temperature:0,seed:1,maxTokens:1536,signal:job.signal});
      });
      job.modelMs=(job.modelMs||0)+Date.now()-started;
      const tool_calls=[];
      for(const call of result.functionCalls||[]){
        const name=call.functionName;
        const args=Object.fromEntries(Object.entries(call.params||{}).filter(([,v])=>v!==null));
        if(!tools.some(t=>t.function.name===name))throw Error('Unlisted tool');
        const file=args.path??args.name;
        const permitted=name==='read_file'?[job.input,job.output]:[job.output];
        const matched=permitted.find(f=>typeof file==='string' && path.resolve(job.cwd,file)===path.join(job.cwd,f));
        if(!matched)throw Error('Outside comparison files');
        // Resolve a relative path in the isolated task directory even if
        // the desktop gateway process was launched in a different directory.
        if('path' in args)args.path=path.join(job.cwd,matched);
        if('name' in args)args.name=matched;
        tool_calls.push({id:'call_'+randomUUID().replaceAll('-','').slice(0,20),type:'function',
          function:{name,arguments:JSON.stringify(args)}});
        job.actions.push(name);
      }
      const finish_reason=tool_calls.length?'tool_calls':result.metadata.stopReason==='maxTokens'?'length':'stop';
      const message={role:'assistant',content:result.response||'',...(tool_calls.length?{tool_calls}:{})};
      console.log(job.name,'call',count,tools.map(t=>t.function.name).join(','),'=>',tool_calls.map(t=>t.function.name).join(',')||finish_reason,
        result.response.length,'chars',Date.now()-started,'ms');
      const base={id:'chatcmpl-'+randomUUID(),created:Math.floor(Date.now()/1000),model:body.model};
      if(!body.stream)return json(200,{...base,object:'chat.completion',choices:[{index:0,message,finish_reason}]});
      message.tool_calls?.forEach((call,i)=>call.index=i);
      res.writeHead(200,{'content-type':'text/event-stream'});
      for(const choice of [{delta:message,finish_reason:null},{delta:{},finish_reason}]){
        res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,...choice}]})+'\n\n');
      }
      res.end('data: [DONE]\n\n');
    }catch(err){
      console.log(job.name,'provider error',err.message.slice(0,220));
      if(!job.signal.aborted)job.errors.push(err.message.slice(0,220));
      if(!res.headersSent)json(400,{error:{message:'Local model or tool boundary error.'}});
    }
  });
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  return {
    model:muse.name,
    start(job){
      active=job;
      job.key=randomUUID();
      return 'http://127.0.0.1:'+api.address().port+'/'+job.key+'/v1';
    },
    async close(){
      active=null;
      api.closeAllConnections();api.close();
      chat.dispose({disposeSequence:false});
      await local.dispose();
    }
  };
}
