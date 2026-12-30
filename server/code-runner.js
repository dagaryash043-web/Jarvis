import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { HttpError } from './store.js';

export const codeTool = {
  type:'function', function:{
    name:'run_javascript',
    description:'Run a short JavaScript calculation or test in isolated QuickJS without network, disk, DOM, imports or Node APIs. Use console.log or end with a value. Synchronous code only.',
    parameters:{type:'object',properties:{code:{type:'string'}},required:['code']}
  }
};

export function runCode(code, signal, tables = []) {
  signal?.throwIfAborted();
  if (typeof code !== 'string' || !code.trim() || code.length > 50000) throw new HttpError(400,'Provide up to 50,000 characters of JavaScript.');
  return new Promise((resolve,reject)=>{
    const worker = new Worker(new URL(import.meta.url), {
      workerData:{code,tables},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64}
    });
    const timer = setTimeout(()=>finish(new HttpError(400,'Code exceeded its time limit.')),15000);
    const abort = ()=>finish(new DOMException('Stopped','AbortError'));
    let done = false;
    function finish(error,output) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      worker.terminate().catch(()=>{});
      if (error) reject(error);
      else resolve({text:output || 'Finished without output.',summary:'Ran JavaScript in QuickJS'});
    }
    signal?.addEventListener('abort',abort,{once:true});
    worker.once('error',()=>finish(new HttpError(500,'Could not start QuickJS.')));
    worker.once('exit',()=>finish(new HttpError(400,'Code worker stopped unexpectedly.')));
    worker.once('message',message=>finish(message.error ? new HttpError(400,message.error) : null,message.text));
  });
}

if (!isMainThread && workerData?.code) {
  // Only guest code is evaluated in WebAssembly. No host functions or objects
  // are supplied, including console, file handlers or a module loader.
  try {
    const {getQuickJS,shouldInterruptAfterDeadline} = await import('quickjs-emscripten');
    const engine = await getQuickJS();
    const prelude = [
      'const tables = JSON.parse(' + JSON.stringify(JSON.stringify(workerData.tables)) + ');',
      'const logs = [];',
      'const show = value => typeof value === "string" ? value : JSON.stringify(value) ?? String(value);',
      'const console = { log(...args) { logs.push(args.map(show).join(" ")); } };',
      'console.error = console.warn = console.info = console.log;',
      'const result = (0,eval)(' + JSON.stringify(workerData.code) + ');',
      'if(result !== undefined) logs.push(show(result));',
      'logs.join("\\n").slice(0,32000);'
    ].join('\n');
    const text = engine.evalCode(prelude,{
      memoryLimitBytes:16*1024*1024,maxStackSizeBytes:512*1024,
      shouldInterrupt:shouldInterruptAfterDeadline(Date.now()+2500)
    });
    parentPort.postMessage({text:String(text)});
  } catch (e) {
    parentPort.postMessage({error:'JavaScript error. '+String(e?.message||e).slice(0,300)});
  }
}
