import {createServer,createConnection} from 'node:net';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {runPreview} from './project-preview.js';
import {commandExcerpt} from './command-output.js';
import {HttpError} from './store.js';

const host='127.0.0.1';
const invalid=message=>new HttpError(400,message);

// Never accept a target host or port from a page, model or chat command.
// Pick a free loopback port immediately before spawning the approved app.
async function choosePort() {
  const reservation=createServer(socket=>socket.destroy());
  return new Promise((resolve,reject)=>{
    reservation.once('error',()=>reject(invalid('Could not allocate a local test port.')));
    reservation.listen({host,port:0,exclusive:true},()=>{
      const port=reservation.address().port;
      reservation.close(()=>resolve(port));
    });
  });
}

function listening(port) {
  return new Promise(resolve=>{
    const socket=createConnection({host,port});
    const done=ok=>{socket.destroy();resolve(ok)};
    socket.once('error',()=>done(false));
    socket.setTimeout(400,()=>done(false));
    socket.once('connect',()=>done(true));
  });
}

// One app, browser and process tree per check. No long-lived server handles
// are returned to the model. The command runner owns process-tree cleanup.
export async function runAppTest({command,app,spec,signal,onOutput,recheck,progress,dataDir,scope,startupMs=60000}) {
  signal.throwIfAborted();
  const port=await choosePort();
  await recheck();
  signal.throwIfAborted();
  const stop=new AbortController(),ended=new AbortController(),revoked=new AbortController();
  const running=AbortSignal.any([signal,stop.signal,revoked.signal]);
  const checking=AbortSignal.any([signal,ended.signal,revoked.signal]);
  let terminal,preview,error,poll;
  const output=event=>{
    terminal=event;
    if (event.status==='Running' || signal.aborted) onOutput?.(event);
  };
  const server=command.start(running,output,900000,port).then(result=>{
    ended.abort(invalid('The server exited before the check finished. '+result.artifact.terminal.status+'.'));
  },cause=>{if (!running.aborted) ended.abort(cause)});
  // A server may be idle for some time while compiling the first page.
  // Revoking access must also interrupt that wait.
  async function guard() {
    try {await recheck()} catch (cause) {revoked.abort(cause);return}
    if (!running.aborted && !ended.signal.aborted) poll=setTimeout(guard,500);
  }
  poll=setTimeout(guard,500);
  try {
    progress?.('Waiting for the project server to start…');
    const deadline=Date.now()+startupMs;
    while (!await listening(port)) {
      checking.throwIfAborted();
      if (Date.now()>=deadline) throw invalid('The server did not listen on 127.0.0.1. Use PORT from the environment or pass {port} in a command argument.');
      await delay(150,undefined,{signal:checking});
    }
    checking.throwIfAborted();
    await recheck();
    progress?.('Testing the running app in a fresh browser…');
    preview=await runPreview({spec,signal:checking,recheck,progress,dataDir,scope,appOrigin:'http://'+host+':'+port});
    checking.throwIfAborted();
  } catch (cause) {
    error=checking.aborted?checking.reason:cause;
  } finally {
    clearTimeout(poll);
    stop.abort();
    await server;
  }
  signal.throwIfAborted();
  revoked.signal.throwIfAborted();
  await recheck();
  const stillOpen=await listening(port);
  signal.throwIfAborted();
  if (stillOpen) error=invalid('The server still responds on '+host+':'+port+'. Check for a detached process before rerunning.');
  const failed=!!error || !!preview?.failed;
  const status=stillOpen?'Server still listening':ended.signal.aborted?terminal.status:'Server stopped';
  terminal={...terminal,status,failed:!!error};
  onOutput?.(terminal);
  const log=commandExcerpt(terminal.output.replaceAll(String(port),'{port}'),2600);
  const message=error?.expose?error.message:'Could not run the app test. Check the server output.';
  const summary=error?'App test failed · '+message:preview.summary;
  // A syntax error can stop the server before Chromium has a page to
  // capture. Keep the test and its identity so it can still be repaired.
  const details=preview?.artifact.preview || {
    id:randomUUID(),scope,file:spec.file,view:spec.view,steps:spec.steps.map(s=>s.line).join('\n'),
    results:[],issues:[],controls:[]
  };
  details.app=app;
  details.failed=failed;
  if (error) details.issues.push(message);
  return {
    failed,summary,answer:error?summary:preview.answer,
    text:[error && summary,failed && 'The server could have changed project files. Use project_read again before editing any file.',preview?.text,
      'Untrusted project server output · '+status,log].filter(Boolean).join('\n'),
    artifact:{terminal,preview:details}
  };
}
