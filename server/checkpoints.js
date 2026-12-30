import path from 'node:path';
import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {HttpError} from './store.js';
import {requestIsLocal} from './phone-access.js';

// Saved states of code folders, so that work can be undone after a restart
// and after programs. A state is taken before the first edit or program of a
// turn. The worker does all reading and comparing. Contents and names stay in
// data/checkpoints and in the owner's window.
const FIRST_MS=4000, AGAIN_MS=1500, VIEW_MS=60000, TIDY_MS=3000;
const REF=/^saved:([a-f0-9-]{36}):(last|mine|all|file:([\s\S]{1,2000}))$/;
const fail=message=>new HttpError(400,message);
const hash=bytes=>bytes && createHash('sha256').update(bytes).digest('hex');

export function savedRef(value) {
  const match=typeof value==='string' && value.match(REF);
  return match?{id:match[1],mode:match[3]===undefined?match[2]:'file',file:match[3]}:null;
}

export class Checkpoints {
  constructor(dataDir,{enabled=async()=>true,limits,limitMs=FIRST_MS,crashMs}={}) {
    Object.assign(this,{dir:path.resolve(dataDir,'checkpoints'),enabled,limits,limitMs,crashMs});
    this.waiting=new Map();
    this.turns=new WeakMap();
    // Folders that were too slow once get less time before the next program.
    this.slow=new Set();
    this.next=1;
  }

  start() {
    const worker=new Worker(new URL('./checkpoint-worker.js',import.meta.url),{workerData:{dir:this.dir,limits:this.limits,crashMs:this.crashMs}});
    worker.on('message',({id,result,error})=>this.settle(id,error,result));
    worker.on('error',()=>this.stop(worker));
    worker.on('exit',()=>this.stop(worker));
    return this.worker=worker;
  }

  stop(worker=this.worker) {
    if (this.worker!==worker) return;
    this.worker=null;
    void worker?.terminate();
    for (const id of [...this.waiting.keys()]) this.settle(id,{code:'late',message:'The folder history did not answer in time. Try again.'});
  }

  settle(id,error,result) {
    const entry=this.waiting.get(id);
    if (!entry) return;
    this.waiting.delete(id);
    clearTimeout(entry.timer);
    if (!this.waiting.size) this.worker?.unref();
    if (error) entry.reject(Object.assign(fail(error.message),{code:error.code})); else entry.resolve(result);
  }

  // One request at a time in the worker. A file that never answers, such as
  // one on a lost network drive, ends the worker and not the wait of the user.
  ask(op,args={},ms=VIEW_MS) {
    const worker=this.worker||this.start(), id=this.next++;
    clearTimeout(this.tidy);
    if (op!=='prune') {this.tidy=setTimeout(()=>void this.prune(),TIDY_MS);this.tidy.unref()}
    return new Promise((resolve,reject)=>{
      this.waiting.set(id,{resolve,reject,timer:setTimeout(()=>this.stop(worker),ms)});
      worker.ref();
      worker.postMessage({id,op,args});
    });
  }

  // Never start a worker, or create a folder, when nothing was ever stored.
  async prune() {
    if (fs.existsSync(this.dir) && !this.closed) await this.ask('prune').catch(()=>{});
  }

  async close() {
    this.closed=true;
    clearTimeout(this.tidy);
    const worker=this.worker;
    if (!worker) return;
    // Let the last comparison finish, so that the history knows its files.
    if (this.waiting.size) await this.ask('list',{scope:'0'.repeat(64)},2000).catch(()=>{});
    clearTimeout(this.tidy);
    this.stop(worker);
  }

  place(folder) {return {scope:folder.previewScope,root:folder.root,skip:folder.data}}

  // `turn` is any object that lives as long as one reply or task.
  async before(folder,{turn,kind,cause,signal,progress}) {
    if (this.closed || !(await this.enabled())) return null;
    const program=kind==='program', where=this.place(folder), token=program?randomUUID():undefined;
    const limit=this.slow.has(where.scope)?Math.min(this.limitMs,AGAIN_MS):this.limitMs;
    let state=this.turns.get(turn), note='';
    if (state?.scope!==where.scope) state=null;
    if (state && !program) return new Step(this,where,state.id,token,'');
    const told=setTimeout(()=>progress?.('Saving the state of the folder for History…'),600);
    try {
      const work=this.ask(state?'look':'capture',{...where,token,limit,...(state?{state:state.id}:{kind,cause:String(cause).replace(/\s+/g,' ').slice(0,200)})},limit+1500);
      const result=await until(work,signal);
      if (!state) this.turns.set(turn,state={scope:where.scope,id:result.id});
      this.slow.delete(where.scope);
    } catch(error) {
      signal?.throwIfAborted();
      if (error.code==='late') {this.slow.add(where.scope);void this.prepare(folder)}
      note=state?'Changes made by this program could not be listed.':
        'This step is not covered by History. '+(error.expose?error.message:'The folder could not be saved.')+(error.code==='late'?' Jarvis tries again at the next step.':'');
    } finally {clearTimeout(told)}
    return new Step(this,where,state?.id,token,note);
  }

  // Read the folder ahead of the first program. Stops for any other request.
  async prepare(folder) {
    try {if(!this.closed && await this.enabled())await this.ask('prepare',{...this.place(folder),limit:VIEW_MS},VIEW_MS+5000)}
    catch { /* The first state then takes a little longer. */ }
  }

  list(folder) {return this.ask('list',this.place(folder))}
  changes(folder,state) {return this.ask('changes',{...this.place(folder),state})}
  text(folder,state,file) {return this.ask('text',{...this.place(folder),state,file})}
  latest(folder,state) {return this.ask('latest',{...this.place(folder),state})}
  async wanted(folder,ref,signal) {
    const result=await until(this.ask('wanted',{...this.place(folder),state:ref.id,mode:ref.mode,file:ref.file}),signal);
    for (const file of result.files) if(file.bytes)file.bytes=Buffer.from(file.bytes.buffer,file.bytes.byteOffset,file.bytes.length);
    return result;
  }
  // A quick look without the worker. The request itself checks everything.
  has(folder,id) {return /^[a-f0-9-]{36}$/.test(id) && fs.existsSync(path.join(this.dir,folder.previewScope,id+'.json'))}
  async size() {return fs.existsSync(this.dir)?this.ask('size'):{bytes:0,states:0,folders:0}}
  async clear() {
    // A turn that is still running starts a new state with its next step.
    this.turns=new WeakMap();
    if (fs.existsSync(this.dir)) await this.ask('clear');
  }
}

// Stop waiting at once when the reply is stopped. The worker ends by itself.
function until(work,signal) {
  if (!signal) return work;
  work.catch(()=>{});
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener('abort',stop,{once:true});
    work.then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
  });
}

// One edit or program after its state was taken.
class Step {
  constructor(history,where,state,token,note) {Object.assign(this,{history,where,state,token,note})}

  edited(files) {
    if (!this.state) return;
    const edits=files.map(file=>[file.name,hash(file.bytes),hash(file.after)]);
    this.history.ask('edited',{scope:this.where.scope,state:this.state,edits}).catch(()=>{});
  }

  // What the program did, or null. Also after Stop, so that History knows it.
  async settle() {
    const {history,token}=this;
    if (!token || this.note) return null;
    this.token=null;
    try {return await history.ask('compare',{...this.where,token,state:this.state,limit:history.limitMs},history.limitMs+1500)}
    catch {this.note='Changes made by this program could not be listed.';return null}
  }

  async report(result) {return this.describe(result,await this.settle())}

  describe(result,changes) {
    const card=cardOf(changes,this.note);
    if (!card) return result;
    // The model gets names only when they are few. Contents never leave here.
    const text=changes && shortText(changes);
    return {...result,...(text && {text:(result.text||'')+'\n'+text}),files:[...(result.files||[]),{folderChanges:card}]};
  }
}

const KINDS=['added','changed','deleted'];
function cardOf(changes,note) {
  const counts=Object.fromEntries(KINDS.map(kind=>[kind,changes?.[kind].length||0]));
  if (!note && !KINDS.some(kind=>counts[kind])) return null;
  let left=200;
  const names=Object.fromEntries(KINDS.map(kind=>{const list=(changes?.[kind]||[]).slice(0,left);left-=list.length;return [kind,list]}));
  return {...names,counts,...(note && {note})};
}
function shortText(changes) {
  const used=KINDS.filter(kind=>changes[kind].length);
  if (!used.length) return '';
  const names='Files changed while it ran: '+used.map(kind=>kind+' '+changes[kind].join(', ')).join('; ')+'.';
  return names.length<=400?names:'Files changed while it ran: '+used.map(kind=>changes[kind].length+' '+kind).join(', ')+'.';
}

// The lists of changed files stay in the chat and out of its export.
export function withoutChanges(data) {
  for (const chat of data.chats||[]) for (const message of chat.messages||[]) {
    if (message.artifacts?.some(item=>item?.folderChanges)) message.artifacts=message.artifacts.filter(item=>!item?.folderChanges);
  }
  return data;
}

export const when=time=>new Date(time).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});

// The Folder panel and the Data page. Contents only go to the owner's own PC.
export function historyRoutes(app,projects) {
  const history=projects.checkpoints;
  // States also expire when no folder is connected for a long time.
  setTimeout(()=>void history.prune(),60000).unref();
  setInterval(()=>void history.prune(),6*60*60*1000).unref();
  const folder=req=>{
    if (!requestIsLocal(req)) throw new HttpError(403,'Open the history of a folder on the PC that runs Jarvis.');
    return projects.session(req.body?.folderId);
  };
  const state=req=>{
    if (typeof req.body?.state!=='string' || !/^[a-f0-9-]{36}$/.test(req.body.state)) throw fail('Choose a state from History.');
    return req.body.state;
  };
  app.get('/api/folder-history',async(req,res)=>res.json(await history.size()));
  app.delete('/api/folder-history',async(req,res)=>{
    if (!requestIsLocal(req)) throw new HttpError(403,'Delete the folder history on the PC that runs Jarvis.');
    await history.clear();
    res.json(await history.size());
  });
  app.post('/api/folder-history/states',async(req,res)=>res.json({states:await history.list(folder(req)),enabled:await history.enabled()}));
  app.post('/api/folder-history/changes',async(req,res)=>res.json(await history.changes(folder(req),state(req))));
  app.post('/api/folder-history/text',async(req,res)=>{
    if (typeof req.body?.file!=='string' || req.body.file.length>2000) throw fail('Choose a file.');
    res.json({text:await history.text(folder(req),state(req),req.body.file)});
  });
}
