// One fixed day of /work, /resume, /doc, /research and /code with a local GGUF. It records
// every call to the local model, so two versions of Jarvis can be compared.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const model={type:'gguf',id:'c'.repeat(16)}, page='https://192.0.2.31/oak';
const review=(decision,next='')=>JSON.stringify({decision,summary:'Checked',next});
const plain=value=>JSON.parse(JSON.stringify(value,(key,item)=>typeof item==='function'?'[function]':key==='signal'?undefined:item)
  .replace(/Local time: [^"]*?\)\.?/g,'Local time')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,'uuid').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g,'time')
  .replace(/\b[0-9a-f]{64}\b/g,'digest'));

export async function localCalls(startServer,t){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-local-calls-')), root=path.join(tmp,'shop'), calls=[];
  await fs.mkdir(root);
  await fs.writeFile(path.join(root,'total.js'),'export const taxRate=0.21;\nexport function addTax(price){return price*(1+taxRate)}\n');
  const app=await startServer({port:0,host:'127.0.0.1',dataDir:path.join(tmp,'data'),allowRemote:false,preloadModel:false,confirmTests:async()=>true,
    sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})},runAgent:async()=>{throw Error('No cloud calls')}});
  t.after(async()=>{await app.close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:6})});
  await app.store.updateSettings({activeModel:model,toolPolicy:'ask',temperature:0.6,maxTokens:1800});
  app.localModels.resolve=async id=>({id,name:'fixture.gguf'});
  const real=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async(address,options)=>address===page?
    new Response('<title>Oak</title><p>The Oak Library counted 372 visitors in May.</p>',{headers:{'Content-Type':'text/html'}}):real(address,options));
  const post=(route,body)=>real(app.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});
  const chat=await app.store.createChat();
  async function send(message,script,body={}){
    let step=0;
    app.localModels.streamChat=async opts=>{
      calls.push({command:message.split(' ')[0],...plain(opts)});
      const text=await script[step++](opts);
      opts.onUsage?.({contextSize:8192,contextUsed:900,outputTokens:20,limited:false,shortened:false});
      opts.onDelta?.(text);
      return text;
    };
    const response=await post('chat/'+chat.id+'/stream',{message,expectedModel:model,...body});
    if(!response.ok)throw Error(await response.text());
    let rest='',last;
    for await(const part of response.body.pipeThrough(new TextDecoderStream())){
      const lines=(rest+part).split('\n');
      rest=lines.pop();
      for(const line of lines.filter(line=>line.startsWith('data: '))){
        last=JSON.parse(line.slice(6));
        if(last.type==='approval')await post('tool-approvals/'+last.approval.id,{approved:true});
      }
    }
    if(last.type!=='done' || step!==script.length)throw Error(message+' ended with '+last.type+' after '+step+' calls: '+last.error);
    return last.message;
  }
  const calculate=async opts=>{await opts.executeTool('calculate',{expression:'6*7'},'c1');return 'It is 42.'};
  await send('/work Work out 6*7',[calculate,()=>review('continue','Say it in words'),()=>'Forty-two.',()=>review('ask','In which language?')]);
  await send('/resume English',[()=>'Forty-two.',()=>review('review')]);
  await send('/doc How many visitors came?\n\n[Attached files: visits.txt]',[()=>'There were 900 visitors [1].',()=>JSON.stringify({findings:[{source:1,quote:'372 visitors came in May.',answer:'372 visitors came.'}]})],
    {files:[{name:'visits.txt',base64:Buffer.from('372 visitors came in May.').toString('base64')}]});
  await send('/research How many visitors? '+page,[()=>JSON.stringify({findings:[{answer:'Oak counted 372 visitors in May.',evidence:[{source:1,quote:'The Oak Library counted 372 visitors in May.'}]}]})]);
  const folder=await app.app.locals.projects.attach(root);
  await send('/code Where is addTax defined?',[()=>JSON.stringify({findings:[{source:1,line:2,answer:'addTax multiplies the price.'}]})],{folderId:folder.id});
  return calls;
}
