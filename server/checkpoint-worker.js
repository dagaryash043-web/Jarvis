import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import os from 'node:os';
import {Worker,parentPort,workerData} from 'node:worker_threads';
import {createTwoFilesPatch} from 'diff';
import {attempt} from './checkpoint-reader.js';
import {closed,format,generated,holdsCredentials,privateName,validPart} from './project-names.js';

// Everything here touches the disk and runs in a worker, one request after
// the other. One folder in data/checkpoints belongs to one code folder:
//   <id>.json   time, cause and what Jarvis left behind after this state
//   <id>.files  names, sizes, times and SHA-256 of all covered files
//   <id>.pack   contents by SHA-256, followed by their index
// One pack for many contents, because thousands of small files take seconds
// on Windows. Every file is written under a temporary name and then renamed.
const MB=1024*1024, DAY=24*60*60*1000;
const limits={states:20,days:14,total:500*MB,file:10*MB,state:250*MB,files:50000,restore:100*MB,...workerData.limits};
const base=workerData.dir;
const SCOPE=/^[a-f0-9]{64}$/, ID=/^[a-f0-9-]{36}$/, HASH=/^[a-f0-9]{64}$/;
const windows=process.platform==='win32';
const stores=new Map(), looks=new Map();
const hashOf=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=(message,code='failed')=>Object.assign(Error(message),{told:true,code});
const pause=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const remove=file=>{try{fs.unlinkSync(file);return true}catch(error){return error.code==='ENOENT'}};

// A virus scanner can hold a new file for a moment.
function move(from,to) {
  for (let left=6;;left--) {
    try {return fs.renameSync(from,to)}
    catch(error) {if(!left || !['EPERM','EACCES','EBUSY'].includes(error.code)){remove(from);throw error}pause(25)}
  }
}
function write(file,value) {
  const temporary=file+'.'+randomUUID()+'.tmp';
  try {fs.writeFileSync(temporary,JSON.stringify(value),{mode:0o600})} catch(error) {remove(temporary);throw error}
  move(temporary,file);
}

// ---- Contents -----------------------------------------------------------------
const MAGIC='JARVISPK';
class Pack {
  constructor(store) {this.store=store;this.index=[];this.at=0;this.id=randomUUID()}
  add(hash,bytes) {
    if (this.store.objects.has(hash) || this.fresh?.has(hash)) return;
    this.temporary??=path.join(this.store.dir,this.id+'.pack.tmp');
    this.handle??=fs.openSync(this.temporary,'wx',0o600);
    for (let done=0;done<bytes.length;) done+=fs.writeSync(this.handle,bytes,done);
    this.index.push([hash,this.at,bytes.length]);
    (this.fresh??=new Set()).add(hash);
    this.at+=bytes.length;
  }
  commit() {
    if (this.handle===undefined) return;
    const index=Buffer.from(JSON.stringify(this.index)), end=Buffer.alloc(16);
    end.writeDoubleLE(index.length);
    end.write(MAGIC,8,'latin1');
    fs.writeSync(this.handle,Buffer.concat([index,end]));
    this.close();
    move(this.temporary,path.join(this.store.dir,this.id+'.pack'));
    addPack(this.store,this.id,this.index,this.at+index.length+16);
  }
  close() {if(this.handle!==undefined)fs.closeSync(this.handle);this.handle=undefined}
  drop() {this.close();if(this.temporary)remove(this.temporary)}
}
function addPack(store,id,index,size) {
  store.packs.set(id,{size,index});
  for (const [hash,at,length] of index) if(!store.objects.has(hash))store.objects.set(hash,{id,at,length});
}
function readIndex(file) {
  const handle=fs.openSync(file,'r');
  try {
    const {size}=fs.fstatSync(handle), end=Buffer.alloc(16);
    fs.readSync(handle,end,0,16,size-16);
    const length=end.readDoubleLE();
    if (end.toString('latin1',8)!==MAGIC || !(length>1 && length<=size-16)) throw Error('index');
    const raw=Buffer.alloc(length);
    fs.readSync(handle,raw,0,length,size-16-length);
    const index=JSON.parse(raw);
    if (!index.every(([hash,at,bytes])=>HASH.test(hash) && at>=0 && bytes>=0 && at+bytes<=size-16-length)) throw Error('index');
    return {index,size};
  } finally {fs.closeSync(handle)}
}
function content(store,hash,name) {
  const place=store.objects.get(hash);
  try {
    const bytes=Buffer.alloc(place.length), handle=fs.openSync(path.join(store.dir,place.id+'.pack'),'r');
    try {fs.readSync(handle,bytes,0,place.length,place.at)} finally {fs.closeSync(handle)}
    if (hashOf(bytes)===hash) return bytes;
  } catch { /* Told below. */ }
  throw fail('The saved copy of '+name+' is damaged or missing. Choose another state.');
}

// ---- States -------------------------------------------------------------------
function open(scope) {
  if (!SCOPE.test(scope)) throw fail('Unknown folder.');
  let store=stores.get(scope);
  if (store) return store;
  store={dir:path.join(base,scope),states:[],objects:new Map(),packs:new Map(),seen:null,last:null};
  let names=[];
  try {names=fs.readdirSync(store.dir)} catch(error) {if(error.code!=='ENOENT')throw error}
  // A damaged entry is left out. The next cleaning removes it.
  for (const name of names) {
    const id=name.slice(0,36), file=path.join(store.dir,name);
    if (!ID.test(id)) continue;
    try {
      if (name===id+'.pack') {const {index,size}=readIndex(file);addPack(store,id,index,size)}
      if (name===id+'.json' && names.includes(id+'.files')) {
        const raw=JSON.parse(fs.readFileSync(file,'utf8'));
        if (raw.v!==1 || raw.id!==id || !Number.isFinite(raw.time) || !Array.isArray(raw.left) || !Array.isArray(raw.outside)) continue;
        store.states.push({...raw,left:new Map(raw.left),outside:new Set(raw.outside)});
      }
    } catch { /* Ignored. */ }
  }
  store.states.sort((a,b)=>a.time-b.time);
  stores.set(scope,store);
  return store;
}
const saveState=(store,state)=>write(path.join(store.dir,state.id+'.json'),{...state,left:[...state.left],outside:[...state.outside]});
const find=(store,id)=>{
  const state=store.states.find(item=>item.id===id);
  if (!state) throw fail('This state is no longer stored. Open History again.','gone');
  return state;
};
function filesOf(store,state) {
  if (store.last?.id===state.id) return store.last.found;
  try {
    const raw=JSON.parse(fs.readFileSync(path.join(store.dir,state.id+'.files'),'utf8'));
    const found={files:new Map(raw.files.map(([name,hash,size,mtime,ctime,mode])=>[name,{hash,size,mtime,ctime,mode}])),
      unknown:new Set(raw.unknown),closed:raw.closed};
    if (state===store.states.at(-1)) store.last={id:state.id,found};
    return found;
  } catch {throw fail('This state is damaged. Choose another one.')}
}
// Files which a scan could not cover. They never count as added or deleted.
const isUnknown=(found,name)=>found.unknown.has(name) || found.closed.some(dir=>name.startsWith(dir));
const hashIn=(found,name)=>found.files.get(name)?.hash??null;

// ---- Folder -------------------------------------------------------------------
async function scan({root,skip,limit=20000},store,pack,stop) {
  const deadline=performance.now()+limit, started=Date.now();
  const late=()=>{if(performance.now()>deadline)throw fail('It took too long to read the folder.','late')};
  const found={files:new Map(),unknown:new Set(),closed:[],skipped:{}}, list=[], pending=[''];
  const count=(what,name)=>{found.skipped[what]=(found.skipped[what]||0)+1;if(name)found.unknown.add(name)};
  let total=0;
  while (pending.length) {
    late();
    const dir=pending.pop();
    let entries;
    try {entries=fs.readdirSync(path.join(root,dir),{withFileTypes:true})}
    catch(error) {
      if (!dir) throw fail('The folder could not be read.');
      if (error.code!=='ENOENT') {count('unreadable');found.closed.push(dir)}
      continue;
    }
    for (const entry of entries) {
      const name=dir+entry.name, full=path.join(root,name);
      if (entry.name.startsWith('.')) count('hidden');
      else if (entry.isSymbolicLink()) {count('links',name);found.closed.push(name+'/')}
      else if (entry.isDirectory()) {
        if (skip && !path.relative(skip,full)) continue;
        if (closed.test(entry.name)) count('dependencies');
        else if (generated.test(entry.name)) count('output');
        else if (privateName.test(entry.name)) count('credentials');
        else if (!validPart(entry.name) || name.split('/').length>=24) count('names');
        else pending.push(name+'/');
      } else if (entry.isFile()) {
        if (holdsCredentials(entry.name)) {count('credentials');continue}
        if (!validPart(entry.name)) {count('names');continue}
        let info;
        try {info=fs.lstatSync(full)} catch(error) {if(error.code!=='ENOENT')count('unreadable',name);continue}
        if (!info.isFile() || info.nlink!==1) count('links',name);
        else if (info.size>limits.file) count('large',name);
        else {
          if (list.length>=limits.files) throw fail('The folder has more than '+limits.files.toLocaleString('en')+' files.','large');
          list.push({name,full,info});
          total+=info.size;
        }
      }
    }
  }
  // Source comes first when the folder holds more than one state may use.
  if (total>limits.state) {
    list.sort((a,b)=>format.test(b.name)-format.test(a.name) || a.info.size-b.info.size);
    let used=0;
    const end=list.findIndex(item=>(used+=item.info.size)>limits.state);
    for (const {name} of list.splice(end)) count('room',name);
  }
  const known=store.seen??=lastSeen(store);
  const missing=[], entries=new Map();
  for (const {name,full,info} of list) {
    const {size,mtimeMs,ctimeMs}=info, old=known.get(name);
    const entry={hash:null,size,mode:info.mode & 0o777,ctime:ctimeMs,
      // A file that changed a moment ago can change again without a new time.
      mtime:started-Math.max(mtimeMs,ctimeMs)<2000?0:mtimeMs};
    if (old?.mtime && old.mtime===mtimeMs && old.ctime===ctimeMs && old.size===size) entry.hash=old.hash;
    entries.set(name,entry);
    if (!entry.hash || pack && !store.objects.has(entry.hash)) missing.push({name,full,ino:info.ino,dev:info.dev,size,limit:limits.file});
  }
  await readAll(missing,!!pack,stop?4:8,()=>{late();stop?.()},({name},{code,hash,bytes,length})=>{
    if (!hash) {if(code!=='ENOENT')count('unreadable',name);entries.delete(name);return}
    const entry=entries.get(name);
    entry.hash=hash;
    entry.size=bytes?.length??length;
    pack?.add(hash,bytes);
    known.set(name,{...entry});
  });
  found.files=entries;
  store.seen=new Map(entries);
  return found;
}
// Few files are read here. Many are shared out in small portions, so that the
// time limit and a new request are noticed soon and little stays in memory.
async function readAll(list,keep,threads,check,done) {
  if (list.length<=64) {
    for (const file of list) {check();done(file,attempt(file))}
    return;
  }
  const program=new URL('./checkpoint-reader.js',import.meta.url);
  const readers=Array.from({length:Math.min(threads,Math.max(2,os.availableParallelism()-1))},()=>new Worker(program,{workerData:'reader'}));
  let next=0, ended=false;
  const portion=()=>{
    const part=[];
    for (let size=0;next<list.length && part.length<24 && size<8*MB;) {size+=list[next].size;part.push(list[next++])}
    return part;
  };
  try {
    await Promise.all(readers.map(reader=>new Promise((resolve,reject)=>{
      let part;
      const more=()=>{
        try {
          check();
          part=portion();
          if (part.length) reader.postMessage({files:part,keep}); else resolve();
        } catch(error) {reject(error)}
      };
      reader.on('error',reject);
      reader.on('message',results=>{
        if (ended) return;
        try {for(const [i,result] of results.entries())done(part[i],result)} catch(error) {return reject(error)}
        more();
      });
      more();
    })));
  } finally {
    ended=true;
    for (const reader of readers) void reader.terminate();
  }
}
function lastSeen(store) {
  try {return new Map(filesOf(store,store.states.at(-1)).files)} catch {return new Map()}
}

// ---- Requests -----------------------------------------------------------------
const slashes=name=>name.replaceAll('\\','/');
const covered=name=>{
  const parts=name.split('/'), file=parts.pop();
  return validPart(file) && !holdsCredentials(file) && parts.every(part=>validPart(part) && !generated.test(part));
};
function differences(before,now) {
  const list=[];
  for (const [name,{hash}] of now.files) {
    const old=hashIn(before,name);
    if (old!==hash && !isUnknown(before,name)) list.push({name,kind:old===null?'added':'changed',before:old,now:hash});
  }
  for (const [name,{hash}] of before.files) {
    if (!now.files.has(name) && !isUnknown(now,name)) list.push({name,kind:'deleted',before:hash,now:null});
  }
  // Windows keeps one file when only the case of its name changes.
  const gone=windows && new Map(list.filter(item=>item.kind==='deleted').map(item=>[item.name.toLowerCase(),item]));
  if (gone?.size) for (const item of list) {
    const old=item.kind==='added' && gone.get(item.name.toLowerCase());
    if (old) {Object.assign(item,{kind:'changed',before:old.before});old.moved=true}
  }
  return list.filter(item=>!item.moved && item.before!==item.now).sort((a,b)=>a.name<b.name?-1:1);
}
// Remember what Jarvis left behind. A later difference is somebody else's work.
function leave(store,state,changes) {
  const before=filesOf(store,state);
  for (const {name,now} of changes) state.left.set(name,now);
  state.count=[...state.left].filter(([name,hash])=>hash!==hashIn(before,name)).length;
  saveState(store,state);
}
function expected(state,before,name) {
  return state.left.has(name)?state.left.get(name):hashIn(before,name);
}
// Follow a file from this state to now. Every step that no state explains was
// made outside of Jarvis.
function sinceState(store,state,now) {
  const later=[[state,filesOf(store,state)]];
  for (const item of store.states.slice(store.states.indexOf(state)+1)) {
    try {later.push([item,filesOf(store,item)])} catch { /* Its changes then count as made outside. */ }
  }
  const list=differences(later[0][1],now);
  for (const item of list) {
    let hash=item.before;
    item.outside=false;
    for (const [step,files] of later) {
      if (!isUnknown(files,item.name)) {
        if (hashIn(files,item.name)!==hash) item.outside=true;
        hash=hashIn(files,item.name);
      }
      if (step.outside.has(item.name)) item.outside=true;
      if (step.left.has(item.name)) hash=step.left.get(item.name);
    }
    if (hash!==item.now) item.outside=true;
  }
  return list;
}
function select(store,state,now,mode,file) {
  const list=sinceState(store,state,now);
  if (mode==='file') return list.filter(item=>item.name===file);
  if (mode==='mine') return list.filter(item=>!item.outside);
  if (mode==='last') return list.filter(item=>state.left.has(item.name) && state.left.get(item.name)===item.now);
  return list;
}
const isText=bytes=>bytes.length<=MB && !bytes.includes(0);
function compareText(store,root,item) {
  const old=item.before===null?Buffer.alloc(0):content(store,item.before,item.name);
  let bytes=Buffer.alloc(0);
  if (item.now!==null) {
    try {bytes=fs.readFileSync(path.join(root,item.name))} catch {throw fail(item.name+' could not be read. Try again.')}
    if (hashOf(bytes)!==item.now) throw fail(item.name+' changed just now. Open it again.');
  }
  if (!isText(old) || !isText(bytes)) return 'This file is not text or is too large to show.';
  const patch=createTwoFilesPatch('a','b',old.toString('utf8'),bytes.toString('utf8'),undefined,undefined,{context:3,timeout:1500});
  if (!patch) return 'The differences are too large to show.';
  const lines=patch.slice(patch.indexOf('+++')).split('\n').slice(1).join('\n');
  return lines.length>200000?lines.slice(0,200000)+'\n…':lines;
}

function drop(store,state) {
  // Without its first file a state no longer counts, whatever happens next.
  if (!remove(path.join(store.dir,state.id+'.json'))) return false;
  remove(path.join(store.dir,state.id+'.files'));
  store.states=store.states.filter(item=>item!==state);
  if (store.last?.id===state.id) store.last=null;
  return true;
}
// Remove contents that no state needs. Rewrite a pack only when it is worth it.
function collect(store,strict) {
  const live=new Set();
  for (const state of [...store.states]) {
    try {for(const {hash} of filesOf(store,state).files.values())live.add(hash)}
    catch {drop(store,state)}
  }
  for (const [id,{index}] of [...store.packs]) {
    const kept=index.filter(([hash])=>live.has(hash) && store.objects.get(hash)?.id===id);
    const used=kept.reduce((sum,item)=>sum+item[2],0), all=index.reduce((sum,item)=>sum+item[2],0);
    if (kept.length && all-used<=(strict?0:Math.max(MB,all/2))) continue;
    const pack=new Pack(store), file=path.join(store.dir,id+'.pack');
    for (const [hash] of index) if(store.objects.get(hash)?.id===id && !live.has(hash))store.objects.delete(hash);
    try {
      for (const [hash] of kept) {
        let bytes;
        try {bytes=content(store,hash,'')} catch {store.objects.delete(hash);continue}
        store.objects.delete(hash);
        pack.add(hash,bytes);
      }
      pack.commit();
    } catch(error) {
      pack.drop();
      for (const [hash,at,length] of kept) store.objects.set(hash,{id,at,length});
      throw error;
    }
    if (remove(file)) store.packs.delete(id);
  }
}
const sizeOf=dir=>{
  let sum=0;
  try {for(const name of fs.readdirSync(dir))try{sum+=fs.statSync(path.join(dir,name)).size}catch{/* Just removed. */}} catch { /* No folder yet. */ }
  return sum;
};
const scopes=()=>{try{return fs.readdirSync(base).filter(name=>SCOPE.test(name))}catch{return []}};
function prune() {
  const all=scopes().map(open), oldest=Date.now()-limits.days*DAY;
  for (const store of all) {
    const names=fs.readdirSync(store.dir), known=new Set(store.states.map(item=>item.id));
    for (const name of names) {
      // What a crash left behind. A fresh one can belong to a running copy.
      const id=name.slice(0,36), broken=name.endsWith('.pack')?!store.packs.has(id):name.endsWith('.tmp') || !known.has(id);
      if (!broken || !ID.test(id)) continue;
      const file=path.join(store.dir,name);
      try {if(Date.now()-fs.statSync(file).mtimeMs>(workerData.crashMs??600000))remove(file)} catch { /* Gone. */ }
    }
    for (const state of store.states.slice(0,-limits.states)) drop(store,state);
    for (const state of [...store.states]) if(state.time<oldest)drop(store,state);
    collect(store);
  }
  let total=all.reduce((sum,store)=>sum+sizeOf(store.dir),0);
  if (total>limits.total) for (const store of all) collect(store,true);
  while ((total=all.reduce((sum,store)=>sum+sizeOf(store.dir),0))>limits.total) {
    const store=all.filter(item=>item.states.length).sort((a,b)=>a.states[0].time-b.states[0].time)[0];
    if (!store || !drop(store,store.states[0])) break;
    collect(store,true);
  }
  for (const store of all) if(!store.states.length && !store.packs.size)try{fs.rmdirSync(store.dir)}catch{/* Not empty. */}
}

const operations={
  // After a folder is connected: read it once ahead, so that the first program
  // starts soon. Nothing is stored. Any other request goes first.
  async prepare(where) {
    try {await scan(where,open(where.scope),null,()=>{if(waiting)throw fail('Interrupted.','late')})}
    catch(error) {if(waiting && error.code==='late')ahead=where}
  },
  async capture({kind,cause,token,...where}) {
    const store=open(where.scope), pack=new Pack(store);
    fs.mkdirSync(store.dir,{recursive:true,mode:0o700});
    let now;
    // Without a state no contents stay. What was read is known to the next try.
    try {now=await scan(where,store,pack);pack.commit()}
    catch(error) {pack.drop();throw error}
    if (token) look(token,now);
    const time=Math.max(Date.now(),(store.states.at(-1)?.time||0)+1), last=store.states.at(-1);
    // A step that changed nothing does not push older states out.
    let same=false;
    try {same=!!last && !last.left.size && !last.outside.size && !differences(filesOf(store,last),now).length &&
      last.files===now.files.size} catch { /* Start a new state. */ }
    if (same) {
      Object.assign(last,{time,kind,cause,skipped:now.skipped});
      saveState(store,last);
      return {id:last.id,files:now.files.size};
    }
    const state={v:1,id:randomUUID(),time,kind,cause,files:now.files.size,skipped:now.skipped,count:0,left:new Map(),outside:new Set()};
    write(path.join(store.dir,state.id+'.files'),{v:1,unknown:[...now.unknown],closed:now.closed,
      files:[...now.files].map(([name,{hash,size,mtime,ctime,mode}])=>[name,hash,size,mtime,ctime,mode])});
    saveState(store,state);
    store.states.push(state);
    store.last={id:state.id,found:now};
    return {id:state.id,files:now.files.size};
  },
  // Before a later program of the same turn. Anything unexpected is not from Jarvis.
  async look({token,state:id,...where}) {
    const store=open(where.scope), now=await scan(where,store), state=store.states.find(item=>item.id===id);
    look(token,now);
    if (!state) return;
    const before=filesOf(store,state), size=state.outside.size;
    for (const name of new Set([...before.files.keys(),...now.files.keys(),...state.left.keys()])) {
      if (hashIn(now,name)!==expected(state,before,name) && !isUnknown(now,name) && !isUnknown(before,name)) state.outside.add(name);
    }
    if (state.outside.size!==size) saveState(store,state);
  },
  async compare({token,state:id,...where}) {
    const before=looks.get(token);
    looks.delete(token);
    if (!before) throw fail('The state before this program is gone.');
    const store=open(where.scope), list=differences(before,await scan(where,store));
    const state=store.states.find(item=>item.id===id);
    if (state && list.length) leave(store,state,list);
    const names=kind=>list.filter(item=>item.kind===kind).map(item=>item.name);
    return {added:names('added'),changed:names('changed'),deleted:names('deleted')};
  },
  edited({scope,state:id,edits}) {
    const store=open(scope), state=find(store,id), before=filesOf(store,state);
    const list=edits.map(([name,old,now])=>({name:slashes(name),old,now})).filter(item=>covered(item.name) && !isUnknown(before,item.name));
    for (const {name,old} of list) if(expected(state,before,name)!==old)state.outside.add(name);
    leave(store,state,list);
  },
  list:({scope})=>open(scope).states.map(({id,time,kind,cause,files,count,skipped})=>({id,time,kind,cause,files,count,skipped})).reverse(),
  async changes({state:id,...where}) {
    const store=open(where.scope), state=find(store,id), now=await scan(where,store);
    return {id,time:state.time,cause:state.cause,skipped:now.skipped,
      files:sinceState(store,state,now).map(({name,kind,outside})=>({name,kind,outside}))};
  },
  async text({state:id,file,...where}) {
    const store=open(where.scope), item=sinceState(store,find(store,id),await scan(where,store)).find(entry=>entry.name===file);
    return item?compareText(store,where.root,item):'This file is the same as in this state.';
  },
  // The newest edit or program whose result is still in the folder.
  async latest({state:id,...where}) {
    const store=open(where.scope), now=store.states.length && await scan(where,store);
    for (const state of store.states.filter(item=>id?item.id===id:!['undo','restore'].includes(item.kind)).reverse()) {
      if (!state.count) continue;
      const list=select(store,state,now,'last');
      if (!list.length) continue;
      const others=state.count-list.length;
      let preview='';
      for (const item of list) {
        if (preview.length>200000) {preview+='More files are not shown.\n';break}
        preview+={added:'Remove ',changed:'Restore ',deleted:'Bring back '}[item.kind]+item.name+'\n'+compareText(store,where.root,item)+'\n';
      }
      return {id:state.id,time:state.time,cause:state.cause,files:list.length,others,preview};
    }
    return null;
  },
  async wanted({state:id,mode,file,...where}) {
    const store=open(where.scope), state=find(store,id), now=await scan(where,store);
    const list=select(store,state,now,mode,file), before=filesOf(store,state);
    if (list.reduce((sum,item)=>sum+(before.files.get(item.name)?.size||0),0)>limits.restore) {
      throw fail('This is more than '+limits.restore/MB+' MB. Restore single files instead.');
    }
    return {time:state.time,cause:state.cause,files:list.map(({name,kind,outside,before:hash,now})=>
      ({name,kind,outside,now,bytes:hash===null?null:content(store,hash,name)}))};
  },
  has:({scope,state})=>open(scope).states.some(item=>item.id===state),
  size() {
    const all=scopes().map(name=>({states:open(name).states.length,bytes:sizeOf(path.join(base,name))}));
    return {bytes:all.reduce((sum,item)=>sum+item.bytes,0),states:all.reduce((sum,item)=>sum+item.states,0),folders:all.filter(item=>item.states).length};
  },
  prune,
  clear() {
    stores.clear();
    looks.clear();
    let kept=0;
    for (const scope of scopes()) {
      const dir=path.join(base,scope);
      for (const name of fs.readdirSync(dir)) if(!ID.test(name.slice(0,36)) || !remove(path.join(dir,name)))kept++;
      try {fs.rmdirSync(dir)} catch { /* Counted above. */ }
    }
    if (kept) throw fail('Some files are in use and could not be deleted. Try again.');
  }
};
function look(token,found) {
  looks.set(token,found);
  if (looks.size>16) looks.delete(looks.keys().next().value);
}

let waiting=0, ahead=null, line=Promise.resolve();
parentPort.on('message',({id,op,args})=>{
  waiting++;
  line=line.then(async()=>{
    waiting--;
    try {parentPort.postMessage({id,result:await operations[op](args)})}
    catch(error) {
      // Other errors can name private files, so their text stays here.
      if (!error.told) stores.clear();
      parentPort.postMessage({id,error:{code:error.told?error.code:'failed',message:error.told?error.message:'The folder history could not be read or saved. Check the free disk space.'}});
    }
    if (ahead && !waiting) {
      const where=ahead;
      ahead=null;
      line=line.then(()=>operations.prepare(where)).catch(()=>{});
    }
  });
});
