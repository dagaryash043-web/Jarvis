import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {replaceFile} from './file-turns.js';

// Settings of one GGUF file: how it is loaded and how it answers. A missing
// value means automatic, so an untouched model works exactly as before.
class ModelSettingsError extends Error {
  constructor(message) { super(message); this.status=400; this.expose=true; }
}
const wrong=text=>{throw new ModelSettingsError(text)};
export const CORES=os.availableParallelism();

const number=(name,min,max,whole=false)=>value=>typeof value==='number' && value>=min && value<=max && (!whole || Number.isInteger(value))
  ? value : wrong(name+' must be '+(whole?'a whole number':'')+(whole?' ':'')+'between '+min.toLocaleString('en-US')+' and '+max.toLocaleString('en-US')+'.');
const flag=name=>value=>typeof value==='boolean'?value:wrong('Choose on or off for '+name+'.');
const stop=value=>{
  if(!Array.isArray(value) || value.length>8 || value.some(text=>typeof text!=='string' || !text || text.length>60 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)))wrong('Enter at most 8 stop texts of up to 60 characters.');
  return value.length?[...new Set(value)]:undefined;
};

const FIELDS={
  load:{
    contextSize:number('Context length',512,4194304,true),
    gpuLayers:number('GPU layers',0,1000,true),
    batchSize:number('Batch size',32,4096,true),
    threads:number('CPU threads',1,CORES,true),
    flashAttention:flag('flash attention'),
    mmap:flag('memory mapping'),
    keepInMemory:flag('keeping the model in memory'),
    cacheType:value=>value==='q8'?value:wrong('Choose full or compressed context memory.')
  },
  answer:{
    temperature:number('Temperature',0,2),
    maxTokens:number('Reply length',1,32768,true),
    topK:number('Top K',0,1000,true),
    topP:number('Top P',0,1),
    minP:number('Min P',0,1),
    repeatPenalty:number('Repeat penalty',1,2),
    presencePenalty:number('Presence penalty',0,2),
    frequencyPenalty:number('Frequency penalty',0,2),
    seed:number('Seed',0,4294967295,true),
    stop
  }
};
// These only need a new context. All others need the weights read again.
const CONTEXT_ONLY=new Set(['contextSize','batchSize','threads','flashAttention','cacheType']);

export function changedLoad(before,after) {
  return Object.keys(FIELDS.load).filter(key=>before[key]!==after[key]);
}
export const contextOnly=keys=>keys.every(key=>CONTEXT_ONLY.has(key));

function merge(kind,current,patch) {
  if(!patch || typeof patch!=='object' || Array.isArray(patch))wrong('Model settings must be an object.');
  const next={...current};
  for(const [key,value] of Object.entries(patch)){
    const check=Object.hasOwn(FIELDS[kind],key) && FIELDS[kind][key];
    if(!check)wrong('Unknown model setting: '+key);
    const kept=value===null?undefined:check(value);
    if(kept===undefined)delete next[key]; else next[key]=kept;
  }
  if(kind==='load' && next.cacheType && next.flashAttention===false)wrong('Compressed context memory needs flash attention.');
  return next;
}
// Check a set of load settings without saving it.
export const checkLoad=load=>merge('load',{},load);

export class ModelSettings {
  constructor(dataDir) {
    this.file=path.join(dataDir,'model-settings.json');
    this.entries=null;
    this.turn=Promise.resolve();
  }
  read() {
    return this.entries??=(async()=>{
      let saved={};
      try {saved=JSON.parse(await fs.readFile(this.file,'utf8'))} catch(error) {
        // A damaged file only costs the wishes in it, never the models.
        if(error.code!=='ENOENT' && !(error instanceof SyntaxError)){this.entries=null;throw error}
      }
      const entries=new Map();
      for(const [id,item] of Object.entries(saved?.models || {})){
        const entry={load:{},answer:{}};
        for(const kind of ['load','answer'])for(const [key,value] of Object.entries(item?.[kind] || {})){
          try {entry[kind]=merge(kind,entry[kind],{[key]:value})} catch { /* Written by another version. */ }
        }
        // Still marked as loading: Jarvis or the PC stopped in the middle.
        // Loading the same way at the next start could repeat that forever.
        if(item?.unfinished || item?.loading)entry.unfinished=true;
        entries.set(id,entry);
      }
      return entries;
    })();
  }
  async get(id) {
    const entry=(await this.read()).get(id);
    return {load:{...entry?.load},answer:{...entry?.answer},unfinished:entry?.unfinished===true};
  }
  // What the next load uses.
  async forLoading(id) {
    const {load,unfinished}=await this.get(id);
    return unfinished?{}:load;
  }
  change(work) {
    const run=this.turn.then(async()=>{
      const entries=await this.read(), result=await work(entries);
      await this.write(entries);
      return result;
    });
    this.turn=run.catch(()=>{});
    return run;
  }
  async write(entries) {
    const models=Object.fromEntries([...entries].filter(([,entry])=>entry.loading || entry.unfinished || Object.keys(entry.load).length || Object.keys(entry.answer).length));
    await fs.mkdir(path.dirname(this.file),{recursive:true});
    const draft=this.file+'.'+randomUUID()+'.tmp';
    try {
      await fs.writeFile(draft,JSON.stringify({models},null,2)+'\n',{mode:0o600,flush:true});
      await replaceFile(draft,this.file);
    } catch(error) {await fs.rm(draft,{force:true}).catch(()=>{});throw error}
  }
  async update(id,patch) {
    if(!patch || typeof patch!=='object' || Array.isArray(patch) || Object.keys(patch).some(key=>!['load','answer'].includes(key)))wrong('Model settings must be an object.');
    return this.change(entries=>{
      const now=entries.get(id) || {load:{},answer:{}}, next={...now};
      for(const kind of Object.keys(patch))next[kind]=merge(kind,now[kind],patch[kind]);
      if(patch.load)delete next.unfinished;
      entries.set(id,next);
    });
  }
  // The owner asked for this load, so its settings get another try.
  async retry(id) {
    if((await this.read()).get(id)?.unfinished)await this.change(entries=>{delete entries.get(id).unfinished});
  }
  forget(id) {return this.change(entries=>{entries.delete(id)})}
  // The engine runs inside Jarvis. Note on disk that a load with own settings
  // is under way, so that a crash is known at the next start.
  async guarded(id,load,work) {
    if(!Object.keys(load).length)return work();
    const mark=on=>this.change(entries=>{
      const entry=entries.get(id);
      if(entry){if(on)entry.loading=true; else delete entry.loading}
    });
    await mark(true);
    try {return await work()} finally {await mark(false).catch(()=>{})}
  }
}
