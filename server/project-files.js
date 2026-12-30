import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { HttpError } from './store.js';
import { parseCommand,prepareCommand,runProgram} from './project-tests.js';
import { Jobs, shellPlan } from './terminal.js';
import {outputPlan} from './command-output.js';
import {previewType,previewSpec,runPreview} from './project-preview.js';
import {runAppTest} from './project-app.js';
import {applyHunks} from './unified-patch.js';
import {parsePatchInput} from './patch-input.js';
import {fileFilter,readPages,readTargets} from './project-reading.js';
import {closest,looseMatch} from './edit-match.js';
import {privateName,closed,generated,format,validPart,blocked} from './project-names.js';
import {savedRef,when} from './checkpoints.js';

const fail=message=>new HttpError(400,message);
// What a general listing shows. The file search of the message box uses it too.
export const listed={folder:name=>validPart(name) && !generated.test(name),file:name=>validPart(name) && format.test(name)};
// Say what is wrong with a path. A model cannot correct a reason it never gets.
function pathProblem(parts,asset) {
  if (!parts.length || !parts[0] || /^[a-z]:$/i.test(parts[0])) return 'Use a path relative to the project folder, such as src/app.js.';
  if (parts.length>24) return 'That path has too many folders.';
  const part=parts.find(item=>!validPart(item));
  if (part==='..' || part==='.') return 'Stay inside the project folder. Paths cannot contain "." or ".." parts.';
  if (part?.startsWith('.')) return 'Hidden files and folders such as ".git" and ".env" stay closed.';
  if (part && privateName.test(part)) return '"'+part.slice(0,60)+'" stays closed because files with this name often hold credentials. Choose another name.';
  if (part && closed.test(part)) return '"'+part.slice(0,60)+'" stays closed because it is used for dependencies, generated files or system files. Choose another name.';
  if (part!==undefined) return 'Use simple file and folder names with letters, numbers, spaces, dots, dashes or underscores.';
  const name=parts.at(-1);
  if (asset || format.test(name)) return 'Choose a relative source file path in the selected project.';
  return 'This file type cannot be opened here. Code folders support source code, text, Markdown, JSON, CSV and log files.';
}
export const inside=(dir,file)=>{const rel=path.relative(dir,file);return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel))};
const fileLimit=768*1024;
const historyBudget=32*1024*1024;
const equal=(a,b)=>a===b || (Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b));
const version=bytes=>bytes && createHash('sha256').update(bytes).digest('hex');
const stat=async file=>fs.lstat(file).catch(err=>{if(err.code!=='ENOENT')throw err;return null});
const text=bytes=>{
  if(bytes.includes(0))throw fail('Choose a UTF-8 text file.');
  try {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
  catch {throw fail('Choose a UTF-8 text file.')}
};
const key=file=>file.toLowerCase();

// A review covers a suffix of the history, pinned to both endpoints. A
// request without a review ID (the typed undo command) means one edit only.
function reviewedEdits(history,id) {
  const tip=history.at(-1);
  if (!tip) return [];
  if (id===undefined || id===tip.id) return [tip];
  if (typeof id!=='string' || !id.startsWith(tip.id+':')) return [];
  const first=history.findIndex(edit=>edit.id===id.slice(tip.id.length+1));
  return first<0?[]:history.slice(first);
}

function undoPlan(edits) {
  const files=new Map();
  for (const edit of edits) for (const change of edit.files) {
    // History entries are reverse patches. The next pre-edit state must
    // equal the previous post-edit state, including file permissions.
    const prior=files.get(change.file);
    if (prior && (!equal(change.after,prior.bytes) || change.mode!==prior.mode)) {
      throw fail(change.name+' changed outside Jarvis between edits. Undo fewer edits.');
    }
    files.set(change.file,{...change,after:prior?prior.after:change.after,kind:prior?.kind||change.kind});
  }
  // A file that was created and removed again needs no step.
  return {tip:edits.at(-1),count:edits.length,files:[...files.values()].filter(file=>file.bytes!==null || file.after!==null),
    created:edits.flatMap(edit=>edit.created),size:edits.reduce((n,edit)=>n+edit.size,0)};
}
const paging={
  directory:'Subdirectory, e.g. src. Default: entire project.',
  cursor:'Next page token for the same request.'
};
function searchPhrase(value) {
  if(typeof value!=='string'||value.length>300||!value.trim()||/[\r\n\0]/.test(value))
    throw fail('Choose a short search phrase.');
  return value.trim().toLowerCase();
}
// A source line occupies one row. Keep the first occurrence of each distinct
// phrase, with up to 100 characters of context on either side of each match.
function searchExcerpt(line,folded,hits,budget) {
  // Lowercasing can expand a character (e.g. İ). Map just the matched
  // endpoints back to the original line without allocating a full index.
  if(folded.length!==line.length){
    const source=new Map();
    let i=0,j=0;
    for(const offset of hits.flatMap(h=>[h.start,h.end-1]).sort((a,b)=>a-b)){
      while(j<=offset)j+=line[i++].toLowerCase().length;
      source.set(offset,i-1);
    }
    for(const hit of hits){
      hit.start=source.get(hit.start);
      hit.end=source.get(hit.end-1)+1;
    }
  }
  const separator=' … ';
  const room=budget-hits.reduce((n,hit)=>n+hit.end-hit.start,0)-(hits.length-1)*separator.length;
  const pad=Math.max(0,Math.min(100,Math.floor(room/(2*hits.length))));
  const ranges=[];
  for(const hit of hits.sort((a,b)=>a.start-b.start)){
    const start=Math.max(0,hit.start-pad),end=hit.end+pad;
    const last=ranges.at(-1);
    if(last && start<=last.end)last.end=Math.max(last.end,end);
    else ranges.push({start,end});
  }
  return ranges.map(({start,end})=>line.slice(start,end)).join(separator);
}
const tools=[
  ['project_list','List files recursively. Skips dist, build and out unless selected. Follow cursor for more.',paging],
  ['project_search','Search files and saved logs. Match any phrase, one row per line. Follow cursor for more.',{
    query:'Case-insensitive literal phrase',
    also:'Up to 7 more literal phrases',
    files:'Name filter such as *.ts, *.tsx',...paging}],
  ['project_read','Read project files before editing. Get all files you need in one call.',{path:'Relative file path using /',line:'First line of path, from 1',column:'First column of that line, to continue long lines',paths:'Up to 12 more files to read'}],
  ['project_patch','Apply exact replacements or create files in one batch. Read existing files with project_read first. Skip edits already applied. Use relative paths. No deletion.',{
    changes_json:'A JSON array string of 1–12 edits, e.g. [{"path":"src/file.js","find":"unique old text","replacement":"new text"}]. Escape quotes and newlines in strings. Empty find creates a new file and missing parents. For repeated text use {"path":"src/file.js","hunks":"@@ -3 +3 @@\\n-old\\n+new"} instead. Use one entry per such file, with all unified diff hunks in order. Include original context for insertions.'}],
  ['project_test','Run default Node tests. For other commands use project_run.',{}],
  ['project_output','Read untrusted command output. Use project_search for saved logs.',{
    query:'First literal match after offset, ignoring case. Omit to read up to 4000 characters.',
    offset:'Character position from 1. Use returned offset for more.'}],
  ['project_preview','Test a static HTML project in a fresh offline browser. Inspect available controls and script errors. Replay steps after a fix. Always include an expect step to verify an interaction.',{
    path:'Relative HTML path such as index.html or dist/index.html.',
    viewport:'desktop or mobile',
    steps:'Optional test script, one step per line. Use exact accessible names and test data. Example: fill Quantity = 7\\nclick Add\\nexpect Total 7. Supports enter, select, clear, check and uncheck. Verify with expect-value Quantity = 7, expect-empty Name, expect-selected Fruit = Pear, expect-checked Pickup or expect-unchecked Pickup. Use an empty string to inspect the page first.'
  }],
  ['project_app','Start a project web server, test its UI and API together in a fresh browser, then stop it. Use a foreground server that honors HOST=127.0.0.1 and PORT, or pass {port} in args. For static HTML use project_preview.',{
    program:'Installed server launcher such as node, npm or python.',
    args:'Literal string arguments, e.g. ["server.js"] or ["run","dev","--","--host","127.0.0.1","--port","{port}"]. No shell.',
    path:'Path on the app beginning with /, defaults to /. No host or port.',
    viewport:'desktop or mobile',
    steps:'One step per line. Example: fill Item = Pear\\nclick Save\\nresponse POST /api/items 201\\nexpect Saved. Supports enter, select, clear, check and uncheck. Verify with expect-value Quantity = 7, expect-empty Name, expect-selected Fruit = Pear, expect-checked Pickup or expect-unchecked Pickup. For WebSockets: socket open /live\\nclick Send\\nsocket sent /live ping\\nsocket received /live pong. Message text is optional and must match exactly if provided. Use exact control names and synthetic data. Omit steps for an initial preview.'
  }],
  ['project_shell','Run a '+(process.platform==='win32'?'Windows PowerShell 5.1':'POSIX sh')+' command line in the selected folder, with pipes, redirects and several commands. Prefer project_test and project_run when they are enough. Set background for servers, watchers and other programs that keep running, and wait_for to a text that shows it is ready. Never put secrets in a command.',{
    command:'Complete command line or short script for this shell.',
    background:'true to keep it running after this call.',
    wait_for:'Background only. Optional output text to wait for, such as listening.',
    timeout_seconds:'Foreground time limit, or how long to wait for wait_for. Default 300.'}],
  ['project_jobs','List, read or stop programs started in the background in this folder.',{
    action:'list, read or stop',job:'Program number for read and stop.'}],
  ['project_run','Run one program in the project. Returns output and exit status. No shell operators, secrets or interactive input. Example: npm ["run","build"].',{
    program:'Installed program name such as node, npm, python, git or cargo.',
    args:'Literal arguments without program name, or [].'}]
];
export const projectTools=tools.map(([name,description,args])=>({type:'function',function:{name,description,parameters:{
  type:'object',properties:Object.fromEntries(Object.entries(args).map(([k,d])=>[k,['args','paths','also'].includes(k)?
    {type:'array',items:{type:'string'},description:d}:{type:['line','column','offset','job','timeout_seconds'].includes(k)?'integer':k==='background'?'boolean':'string',description:d}])),
  required:name==='project_output'?[]:Object.keys(args).filter(k=>!['line','column','paths','also','files','directory','cursor','viewport','steps','background','wait_for','timeout_seconds','job'].includes(k) && !(name==='project_app' && k==='path'))
}}}));

export function projectRequest(raw) {
  const value=raw.trim().replace(/^(?:(?:can|could|would) (?:you|u) )?(?:please )?/i,'');
  const app=value.match(/^\/apptest(?:[ \t]+(desktop|mobile)\b)?(?:[ \t]+(\/\S*))?(?:[ \t]+([^\r\n]+))?(?:\r?\n([\s\S]*))?$/i);
  if (app) {
    if (!app[3]?.trim()) return {reply:'Use /apptest followed by a server command, such as /apptest mobile / node server.js.'};
    try {return {name:'project_app',args:{...parseCommand(app[3]),path:app[2]||'/',viewport:app[1]?.toLowerCase()||'desktop',steps:app[4]?.trim()||''}}}
    catch(error) {if (error.expose) return {reply:error.message};throw error}
  }
  const preview=value.match(/^(?:\/preview|preview project)(?:[ \t]+(desktop|mobile)\b)?(?:[ \t]+([^\r\n]+))?(?:\r?\n([\s\S]*))?$/i);
  if (preview) return {name:'project_preview',args:{
    path:preview[2]?.trim()||'index.html',viewport:preview[1]?.toLowerCase()||'desktop',steps:preview[3]?.trim()||''
  }};
  const run=value.match(/^(?:\/run|run (?:the )?project command:?)(?:\s+([\s\S]+))?$/i);
  if (run) {
    try {return {name:'project_run',args:parseCommand(run[1]||'')}}
    catch (error) {if (error.expose) return {reply:error.message};throw error}
  }
  const shell=value.match(/^\/shell(?:\s+([\s\S]+))?$/i);
  if (shell) {
    const line=(shell[1]||'').trim(), background=/\s&$/.test(line);
    if (!line) return {reply:'Use /shell followed by a command line. End it with & to keep it running, for example /shell npm run dev &. See running programs with /jobs.'};
    return {name:'project_shell',args:{command:background?line.slice(0,-1).trim():line,...(background && {background:true})}};
  }
  const jobs=value.match(/^\/jobs(?:\s+(stop\s+)?(\d+))?$/i);
  if (jobs) return {name:'project_jobs',args:jobs[2]?{action:jobs[1]?'stop':'read',job:Number(jobs[2])}:{action:'list'}};
  if (/^(?:list|show)(?: me)? (?:the |my |all )?project files[.!?]*$/i.test(value)) return {name:'project_list',args:{}};
  const more=value.match(/^More project results ([ls]-[a-f0-9-]{36})$/);
  if (more) return {name:more[1][0]==='s'?'project_search':'project_list',args:{cursor:more[1]}};
  const list=value.match(/^(?:list|show) project files in (.+)$/i);
  if (list) return {name:'project_list',args:{directory:list[1]}};
  if (/^(?:run (?:the |my )?(?:project tests|tests in (?:the |this )?project)|run npm test|test (?:this|the|my) project)[.!?]*$/i.test(value)) return {name:'project_test',args:{}};
  if (/^undo (?:the )?last project (?:change|edit)[.!?]*$/i.test(value)) return {name:'project_undo',args:{}};
  // Sent by the Folder panel together with the chosen state.
  if (/^restore project (?:files|file .+) from history(?: · .+)?$/i.test(value)) return {name:'project_undo',args:{history:true}};
  let m=value.match(/^(?:read|show|open) (?:the )?project file (.+?\.\w+)(?: from line (\d+)(?: column (\d+))?)?$/i);
  if(m)return {name:'project_read',args:{path:m[1],line:Number(m[2]||1),...(m[3] && {column:Number(m[3])})}};
  m=value.match(/^(?:find|search for) "([^"]+)" in (?:the )?project folder (.+)$/i);
  if(m)return {name:'project_search',args:{query:m[1],directory:m[2]}};
  m=value.match(/^(?:find|search for) "([^"]+)" in (?:my |the |this )?project(?: files)?[.!?]*$/i);
  if(m)return {name:'project_search',args:{query:m[1]}};
  m=value.match(/^replace "([^"]+)" with "([^"]*)" in (?:the )?project file (.+\.\w+)$/i);
  if(m)return {name:'project_patch',args:{changes_json:JSON.stringify([{path:m[3],find:m[1],replacement:m[2]}])}};
  m=value.match(/^create project file (.+\.\w+):\s*([\s\S]+)$/i);
  if(m)return {name:'project_patch',args:{changes_json:JSON.stringify([{path:m[1],find:'',replacement:m[2]}])}};
  return null;
}

// The native picker is the only source of folder grants. A stream must present
// its random handle. Never accept a root path from a model or HTTP client.
export class ProjectFiles {
  constructor(dataDir,confirmTests,checkpoints=null) {
    this.dataDir=path.resolve(dataDir);
    this.checkpoints=checkpoints;
    this.confirmTests=confirmTests;
    this.jobs=new Jobs();
    this.active=null;
    this.runningApps=new Set();
  }

  async attach(dir) {
    const root=await fs.realpath(dir);
    const info=await fs.lstat(root);
    const data=await fs.realpath(this.dataDir).catch(()=>this.dataDir);
    if (!info.isDirectory() || root===path.parse(root).root || root===os.homedir() ||
      inside(data,root) || (inside(os.tmpdir(),root)?path.relative(os.tmpdir(),root):root)
        .split(path.sep).some(s=>s.startsWith('.') || blocked.test(s)) || root===os.tmpdir()) {
      throw fail('Choose a project directory outside system folders and Jarvis data.');
    }
    this.detach();
    const id=randomUUID();
    const previewScope=version(JSON.stringify([root,info.dev,info.ino]));
    this.active={root,id,data,dev:info.dev,ino:info.ino,previewScope,controller:new AbortController(),history:[],historySize:0,busy:false,trustRevision:0};
    this.active.sourcePages=new Map();
    void this.checkpoints?.prepare(this.active);
    return {id,name:path.basename(root),path:root,previewScope};
  }

  detach(id) {
    if (id && this.active?.id!==id) return;
    this.active?.controller.abort();
    this.active=null;
  }

  async stopApps() {
    this.detach();
    await this.jobs.close();
    await Promise.allSettled([...this.runningApps]);
    await this.checkpoints?.close();
  }

  revokeCommands(id) {
    if (!this.active || (id && this.active.id!==id)) return;
    this.active.commandTrust=null;
    this.active.lastRun=null;
    this.active.trustRevision++;
  }

  session(id) {
    if(!id || this.active?.id!==id)throw fail('Choose the code folder again with /folder.');
    return this.active;
  }

  hasReview(id,editId) {
    const folder=this.session(id), saved=savedRef(editId);
    return saved?!!this.checkpoints?.has(folder,saved.id):reviewedEdits(folder.history,editId).length>0;
  }

  // The edits of this session, or after a restart the newest saved change.
  async review(id,editId) {
    const folder=this.session(id), saved=savedRef(editId);
    const edit=saved?null:this.latestEdit(id,editId);
    if (edit || !this.checkpoints || (editId && !saved)) return edit;
    const last=await this.checkpoints.latest(folder,saved?.id).catch(()=>null);
    return last && {id:'saved:'+last.id+':last',saved:true,choices:[],preview:last.preview,count:1,selected:1,files:last.files,
      note:'From History · '+when(last.time)+' · '+last.cause+(last.others?'. '+last.others+(last.others===1?' file':' files')+' changed again later and will stay.':'')};
  }

  async exportPatch(id,editId) {
    const folder=this.session(id);
    const stale=()=>fail('The edit history changed. Reopen Folder and review the edits again.');
    const edits=reviewedEdits(folder.history,editId);
    if(!editId || !edits.length || folder.committing)throw stale();
    if(folder.exporting)throw fail('A patch is already being prepared.');
    if(edits.some(edit=>edit.saved))throw fail('Restored files cannot be exported as a patch. Choose fewer edits.');
    // Undo records point backwards. Group repeated edits before reversing
    // the endpoints, so no intermediate content is included in the patch.
    const files=undoPlan(edits).files.map(file=>({
      name:file.name.replaceAll('\\','/'),before:file.after,after:file.bytes
    }));
    const worker=new Worker(new URL('./export-patch.js',import.meta.url),{workerData:files});
    folder.exporting=true;
    const stop=()=>{void worker.terminate()};
    const timeout=setTimeout(stop,10000);
    folder.controller.signal.addEventListener('abort',stop,{once:true});
    try {
      const result=await new Promise((resolve,reject)=>{
        worker.once('message',resolve);
        worker.once('error',reject);
        worker.once('exit',()=>reject(fail('Patch export stopped. Try a smaller range.')));
      });
      if(folder.committing || !this.hasReview(id,editId))throw stale();
      if(result.error)throw fail(result.error);
      return result;
    } finally {
      clearTimeout(timeout);
      folder.controller.signal.removeEventListener('abort',stop);
      folder.exporting=false;
    }
  }

  latestEdit(id,editId) {
    const {history}=this.session(id);
    const last=history.at(-1);
    if (!last) return null;
    const edits=reviewedEdits(history,editId);
    if (!edits.length) return null;
    const choices=history.slice().reverse().map((item,index)=>({
      id:index?last.id+':'+item.id:last.id,
      label:(index?'Last '+(index+1)+' edits':'Latest edit')+' · '+item.files[0].name+
        (item.files.length>1?' + '+(item.files.length-1)+' more':'')
    }));
    const preview=edits.length===1?last.preview:edits.map((edit,i)=>
      'Edit '+(i+1)+' of '+edits.length+'\n'+edit.preview).join('\n\n');
    let conflict;
    try { undoPlan(edits); } catch(error) { conflict=error.message; }
    return {id:editId??last.id,choices,preview,count:history.length,selected:edits.length,conflict,
      files:new Set(edits.flatMap(edit=>edit.files.map(f=>f.file))).size};
  }

  async check(folder) {
    if(!folder.committing)this.session(folder.id);
    const info=await stat(folder.root);
    if (!info?.isDirectory() || info.dev!==folder.dev || info.ino!==folder.ino ||
        await fs.realpath(folder.root)!==folder.root)throw fail('The selected directory changed. Choose it again.');
  }

  async resolve(folder,name,allowNew=false,asset=false) {
    const parts=typeof name==='string'?name.replaceAll('\\','/').split('/'):[];
    if (!parts.length || parts.length>24 || !parts.every(validPart) || !(asset==='any' || (asset?previewType(name):format.test(name)))) throw fail(pathProblem(parts,asset));
    const file=path.join(folder.root,...parts);
    if (inside(folder.data,file) || !inside(folder.root,file))throw fail('File outside the project.');
    let dir=folder.root;
    const missing=[];
    for(const part of parts.slice(0,-1)){
      dir=path.join(dir,part);
      const info=missing.length?null:await stat(dir);
      if (!info && allowNew) missing.push(dir);
      else if (!info?.isDirectory() || await fs.realpath(dir)!==dir)throw fail('Choose an existing directory without links.');
    }
    return {file,missing};
  }

  async snapshot(folder,name,allowNew=false,asset=false) {
    await this.check(folder);
    const {file,missing}=await this.resolve(folder,name,allowNew,asset);
    if(missing.length)return {file,name,missing,bytes:null};
    const info=await stat(file);
    if (!info)return {file,name,bytes:null};
    if (!info.isFile() || info.nlink!==1 || info.size>(asset==='any'?10*1024*1024:asset?5*1024*1024:fileLimit) || await fs.realpath(file)!==file) {
      throw fail(asset==='any'?name+' is a link or larger than 10 MB. History cannot replace it.':asset?'Choose a regular project asset up to 5 MiB without links.':'Choose a regular source file up to 768 KiB without links.');
    }
    const handle=await fs.open(file,'r');
    try {
      const actual=await handle.stat();
      if (info.dev!==actual.dev || info.ino!==actual.ino || actual.nlink!==1)throw fail('File changed. Read it again.');
      const bytes=await handle.readFile();
      if (!asset) text(bytes);
      return {file,name,bytes,mode:info.mode & 0o777};
    } finally {await handle.close()}
  }

  async sourceUnchanged(folder,hits,check) {
    for (const [file,hash] of new Map(hits.map(h=>[h.file,h.version]))) {
      await check();
      try {
        if (version((await this.snapshot(folder,file)).bytes)!==hash)return false;
      }catch{await check();return false}
    }
    return true;
  }

  async browse(folder,query,signal,directory='',resume=null,direct=false,scan,files,also=[]) {
    const results=[],pending=[directory?directory+'/':''], accept=fileFilter(files);
    const phrases=query?[query,...also]:[];
    const remaining=resume?.remaining??phrases, unseen=new Set(remaining);
    let count=0,total=0,chars=0,skipped=0,seeking=!!resume;
    const unlisted=[], inOutput=directory.split('/').some(part=>generated.test(part));
    const finish=next=>{
      if(scan)return scan.finish({count,skipped,partial:!!next});
      let text=results.join('\n')||(accept && !count && !skipped?'No files match '+files+'.':query?'No matches in scanned source files.':'No supported files found.');
      if (skipped) text+='\nSkipped '+skipped+' unreadable or unsupported file(s).';
      if (!next && unlisted.length) text+='\nNot included: '+unlisted.slice(0,6).join(', ')+'. Set directory to one of these to include it.';
      const result={summary:(query?'Matches':'Source files')+' · '+results.length,text};
      // A partial page proves only the terms visible in its excerpts. Reaching
      // the end also confirms a completed search for terms without a match.
      if(query)result.searchEvidence={directory,queries:next?remaining.filter(term=>!unseen.has(term)):remaining};
      if (!next) return result;
      // Save positions, never cached source. Recheck the folder and any
      // partly read file after the next approval.
      const cursor=(query?'s-':'l-')+randomUUID();
      const pages=folder.sourcePages;
      pages.set(cursor,{query,also,directory,files,remaining:[...unseen],...next});
      if (pages.size>128) pages.delete(pages.keys().next().value);
      result.summary+=' · More available';
      if(direct)result.artifact={sourcePage:cursor};
      else result.text+='\nMore results: repeat this call with cursor "'+cursor+'".';
      return result;
    };
    while(pending.length) {
      signal.throwIfAborted();
      const dir=pending.shift();
      const full=path.resolve(folder.root,dir);
      if(inside(folder.data,full)||await fs.realpath(full)!==full)continue;
      const entries=await fs.readdir(full,{withFileTypes:true});
      entries.sort((a,b)=>a.name.localeCompare(b.name)||(a.name<b.name?-1:a.name>b.name?1:0));
      for(const item of entries){
        signal.throwIfAborted();
        if(!validPart(item.name))continue;
        const name=dir+item.name;
        if (item.isDirectory() && generated.test(item.name) && !inOutput) {unlisted.push(name);continue}
        if (item.isDirectory() && name.split('/').length<24) {
          if (pending.length>=4000) throw fail('Too many directories. Choose a smaller project subdirectory.');
          pending.push(name+'/');
        }
        if(!item.isFile()||!format.test(item.name)||scan?.accept && !scan.accept(name) || accept && !accept(name))continue;
        if (seeking && name!==resume.name) continue;
        const position=seeking?resume:null;
        seeking=false;
        if(count>=4000 || total>=32*1024*1024)return finish({name});
        count++;
        if(!query) {
          if(chars+name.length>5600 || results.length>=600)return finish({name});
          results.push(name);
          chars+=name.length+1;
        } else {
          let file;
          if (scan)await scan.check();
          try {file=await this.snapshot(folder,name)}catch{signal.throwIfAborted()}
          if (position?.version && version(file?.bytes)!==position.version)
            throw fail('The source changed during search. Start the search again.');
          if (!file?.bytes){skipped++;continue}
          total+=file.bytes.length;
          if(scan){
            scan.add(name,text(file.bytes),version(file.bytes));
            continue;
          }
          const lines=text(file.bytes).split(/\r?\n/);
          for (let i=position?.line??0;i<lines.length;i++) {
            const line=lines[i],folded=line.toLowerCase();
            const hits=[];
            for(const phrase of phrases){
              const start=folded.indexOf(phrase);
              if(start>=0)hits.push({phrase,start,end:start+phrase.length});
            }
            if(!hits.length)continue;
            const prefix=name+':'+(i+1)+'  ';
            const row=prefix+searchExcerpt(line,folded,hits,5600-prefix.length);
            if(row.length>5600)throw fail('A search result is too long. Search for fewer phrases at once.');
            if(chars+row.length>5600 || results.length>=100)
              return finish({name,line:i,version:version(file.bytes)});
            for(const hit of hits)unseen.delete(hit.phrase);
            results.push(row);
            chars+=row.length+1;
          }
        }
      }
    }
    if (seeking) throw fail('The project changed. Start the search again.');
    return finish();
  }

  async changes(folder,raw,reads,direct) {
    const edits=parsePatchInput(raw);
    if(!edits){
      const error=fail('Provide 1–12 edits as a JSON array string of at most 80,000 characters.');
      error.detail='No files changed. Use changes_json with an array even for one edit. Escape embedded quotes and newlines. Example: [{"path":"note.txt","find":"old","replacement":"new"}]';
      throw error;
    }
    const unchanged=name=>{
      const error=fail('The edit to '+name+' would change nothing. No files were written.');
      error.detail='Check the current text against the request. If it already matches, omit this edit and continue with any remaining edits or checks. Do not repeat the same patch.';
      return error;
    };
    const staged=new Map(), preview=[],directories=new Map(),problems=[],notes=[];
    for(const item of edits) {
      const {path:name,find,replacement,hunks}=item||{};
      const diff=hunks!==undefined;
      if(typeof name!=='string'||(diff?typeof hunks!=='string'||find!==undefined||replacement!==undefined:
        typeof find!=='string'||typeof replacement!=='string'||replacement.includes('\0')))
        throw fail('Each edit needs a path with either find and replacement or unified diff hunks.');
      const fileKey=key(name.replaceAll('\\','/'));
      if(!direct && find!=='' && !reads.has(fileKey))throw fail('Read the file with project_read first.');
      if(staged.has(fileKey) && (diff||staged.get(fileKey).diff))throw fail('Group all hunks for a file into one edit.');
      if(!staged.has(fileKey)){
        const source=await this.snapshot(folder,name,find==='');
        for (const dir of source.missing||[]) {
          if (directories.has(dir)) continue;
          directories.set(dir,name);
          preview.push('Create folder '+path.relative(folder.root,dir).split(path.sep).join('/'));
        }
        if (!direct && find!=='' && version(source.bytes)!==reads.get(fileKey))throw fail('The file changed. Read it again.');
        staged.set(fileKey,{...source,after:source.bytes,diff});
      }
      const entry=staged.get(fileKey);
      // Later edits of this file may build on the one that failed.
      if(entry.failed)continue;
      if(entry.name!==name)throw fail('Use the same path spelling for all edits to a file.');
      if (diff) {
        if(!entry.bytes)throw fail('Source file missing.');
        const original=text(entry.bytes);
        const updated=applyHunks(original,hunks,name);
        if(updated===original)throw unchanged(name);
        if(!updated.trim())throw fail('Choose a change that leaves a nonempty file.');
        entry.after=Buffer.from(updated);
        preview.push('Edit '+name+'\n'+hunks.replace(/\r\n/g,'\n'));
      } else if (find==='') {
        if(!replacement.trim())throw fail('An empty find requires a new file and nonempty content.');
        if(entry.after!==null){
          // Creating a file does not authorize reading it. Only confirm a
          // match for content already read and still at the same version.
          if(!direct && entry.bytes && reads.get(fileKey)===version(entry.bytes) &&
             equal(entry.after,entry.bytes) && equal(entry.bytes,Buffer.from(replacement)))throw unchanged(name);
          throw fail('An empty find requires a new file. Use project_read to inspect the existing file, then replace unique text only if needed.');
        }
        entry.after=Buffer.from(replacement);
        preview.push('Create '+name+'\n+ '+replacement.replaceAll('\n','\n+ '));
      } else {
        if (!entry.after)throw fail('Source file missing.');
        const old=text(entry.after);
        const newline=old.includes('\r\n')?'\r\n':'\n';
        const normal=s=>s.replace(/\r?\n/g,newline);
        const needle=normal(find);
        const pos=old.indexOf(needle), repeated=pos>=0 && old.indexOf(needle,pos+1)!==-1;
        const loose=pos<0?looseMatch(old,find,replacement):null;
        if(pos<0 && !loose && normal(replacement)===old)throw unchanged(name);
        if(repeated || pos<0 && !loose) {
          entry.failed=true;
          problems.push({name,repeated,old,find});
          continue;
        }
        const start=loose?loose.start:pos;
        const updated=old.slice(0,start)+(loose?loose.text:normal(replacement))+old.slice(loose?loose.end:pos+needle.length);
        if(updated===old)throw unchanged(name);
        if(!updated.trim())throw fail('Choose a change that leaves a nonempty file.');
        entry.after=Buffer.from(updated);
        const place=name+' · line '+old.slice(0,start).split('\n').length;
        if(loose)notes.push(place+': matched although line endings or spaces at line ends differ.');
        preview.push('Edit '+place+(loose?' · line endings or spaces at line ends differ':'')+'\n- '+(loose?loose.old.replace(/\r\n/g,'\n'):find).replaceAll('\n','\n- ')+'\n+ '+replacement.replaceAll('\n','\n+ '));
      }
      if(entry.after.length>fileLimit)throw fail('Revised file is too large.');
    }
    if(problems.length) {
      const [{name,repeated}]=problems;
      const error=fail(problems.length>1?problems.length+' edits did not match exactly one place. No file was changed.':
        repeated?'The original text must occur exactly once in '+name+', but it occurs several times. No file was changed.':
          'The original text is not in '+name+'. No file was changed.');
      // Only files which the model has read reach this point.
      error.detail=problems.slice(0,3).map(item=>item.name+(item.repeated?' (add a neighbouring line to make the text unique)':'')+'. '+
        closest(item.old,item.find,Math.floor(1200/Math.min(3,problems.length))-item.name.length-60)).join('\n');
      throw error;
    }
    for (const file of staged.values()) {
      if (equal(file.bytes,file.after))throw fail('The edits cancel each other out in '+file.name+'. Review the batch.');
    }
    return {files:[...staged.values()],directories,preview:preview.join('\n\n'),notes};
  }

  // Create only reviewed directories, one level at a time. Never adopt
  // a directory supplied by another process after the approval preview.
  async createParents(folder,directories,created,signal) {
    for (const [dir,name] of directories) {
      signal.throwIfAborted();
      await this.check(folder);
      const {missing}=await this.resolve(folder,name,true,'any');
      if (missing[0]!==dir)throw fail('The directory changed. Review all edits again.');
      await fs.mkdir(dir);
      const info=await stat(dir);
      if(!info?.isDirectory() || await fs.realpath(dir)!==dir)throw fail('The new directory changed. Review the project.');
      created.push({dir,dev:info.dev,ino:info.ino});
    }
  }

  async checkDirectory({dir,dev,ino}) {
    const info=await stat(dir);
    if (!info?.isDirectory() || dev!==info.dev || ino!==info.ino || await fs.realpath(dir)!==dir) {
      throw fail('A directory created by Jarvis changed. Review the project.');
    }
  }

  async cleanParents(folder,created) {
    let kept=0;
    for (const item of [...created].reverse()) {
      try {
        await this.check(folder);
        await this.checkDirectory(item);
        // rmdir only removes an empty directory. Preserve any other work.
        await fs.rmdir(item.dir);
      } catch { kept++ }
    }
    return kept;
  }

  // Verify the whole batch before the first write. Recheck each target at
  // commit time and roll back only files that still contain our own bytes.
  async replace(folder,change) {
    const {name,file,bytes,after,mode,kind}=change;
    const verify=async()=>{
      const current=await this.snapshot(folder,name,false,kind);
      if(current.file!==file || !equal(current.bytes,bytes) || (bytes!==null && mode!=null && current.mode!==mode))throw fail('The file changed after review. No further edits were applied.');
    };
    await verify();
    if(after===null)return fs.unlink(file);
    const temporary=path.join(path.dirname(file),'.jarvis-'+randomUUID()+'.tmp');
    const handle=await fs.open(temporary,'wx',0o600);
    try {
      try {
        await handle.writeFile(after);
        if(mode!=null)await handle.chmod(mode);
        await handle.sync();
      } finally {await handle.close()}
      await verify();
      if(bytes===null)await fs.link(temporary,file);
      else await fs.rename(temporary,file);
    } finally {await fs.unlink(temporary).catch(()=>{})}
  }

  async apply(folder,plan,signal,trackEdits=false) {
    const {files,undo}=plan;
    if (undo && folder.history.at(-1)!==undo.tip)throw fail('The most recent edit changed. Review again.');
    if (undo) for (const item of undo.created) await this.checkDirectory(item);
    for(const change of files) {
      const {bytes,missing,mode}=await this.snapshot(folder,change.name,!!change.missing,change.kind);
      if ((missing?.length||0)!==(change.missing?.length||0))throw fail('A directory changed. Review all edits again.');
      if(!equal(bytes,change.bytes) || (bytes!==null && change.mode!=null && change.mode!==mode))throw fail('A source file changed. Review all edits again.');
    }
    const reverse=[],created=[];
    try {
      if (!undo) await this.createParents(folder,plan.directories,created,signal);
      for(const change of files){
        signal.throwIfAborted();
        await this.replace(folder,change);
        reverse.unshift({...change,missing:undefined,bytes:change.after,after:change.bytes});
        const saved=await this.snapshot(folder,change.name,false,change.kind);
        if(!equal(saved.bytes,change.after))throw fail('Could not verify a project change.');
        if (!undo) reverse[0].mode=saved.mode??change.mode;
      }
    } catch(error) {
      let partial=false;
      for (const change of reverse) {
        try{await this.replace(folder,change)}catch{partial=true}
      }
      if (await this.cleanParents(folder,created)) partial=true;
      if(partial)throw fail('Project changed during the operation. Check these files before retrying: '+files.map(f=>f.name).join(', '));
      throw error;
    }
    let kept=0;
    if (undo) {
      kept=await this.cleanParents(folder,undo.created);
      folder.history.splice(-undo.count);
      folder.historySize-=undo.size;
    } else {
      const size=reverse.reduce((sum,f)=>sum+512+f.name.length*2+(f.bytes?.length||0)+(f.after?.length||0),plan.preview.length*2);
      folder.history.push({files:reverse,created,size,id:randomUUID(),preview:plan.preview,...(plan.saved && {saved:true})});
      folder.historySize+=size;
      while(folder.historySize>historyBudget && folder.history.length>(plan.saved?0:1)) folder.historySize-=folder.history.shift().size;
    }
    const summary=(undo?'Undid changes in ':plan.saved?'Restored from History and verified ':'Updated and verified ')+files.length+' file(s)'+
      (undo?.count>1?' across '+undo.count+' edits':'')+
      (kept?' · Kept '+kept+' folder(s) that could not be removed safely':'');
    const result={summary,text:[...files.map(f=>f.name),...(plan.notes||[])].join('\n')};
    if (trackEdits && !undo) {
      result.written=reverse.map(file=>({
        path:file.name.replaceAll('\\','/'),version:version(file.bytes),mode:file.mode
      }));
    }
    return result;
  }

  // Go back to a saved state through the same checks as every other edit.
  async restorePlan(folder,ref,signal) {
    const {time,cause,files}=await this.checkpoints.wanted(folder,ref,signal);
    if (!files.length) throw fail('Nothing to restore. These files are already as they were, or they were changed later outside of Jarvis.');
    const directories=new Map(), changes=[], lines=['Go back to '+when(time)+', before: '+cause];
    for (const item of files) {
      signal.throwIfAborted();
      const now=await this.snapshot(folder,item.name,item.bytes!==null,'any');
      if ((version(now.bytes)??null)!==item.now) throw fail(item.name+' changed just now. Open History again.');
      for (const dir of now.missing||[]) if(!directories.has(dir)) {
        directories.set(dir,item.name);
        lines.push('Create folder '+path.relative(folder.root,dir).split(path.sep).join('/'));
      }
      lines.push({added:'Remove file added later: ',changed:'Restore previous version of ',deleted:'Bring back deleted file '}[item.kind]+item.name);
      changes.push({...now,after:item.bytes,kind:'any'});
    }
    return {files:changes,directories,preview:lines.join('\n'),notes:[],saved:true,outside:files.filter(item=>item.outside).map(item=>item.name)};
  }

  // Run a program between two looks at the folder. The first one happens
  // before the final checks, so nothing old is approved for a newer folder.
  async recorded(step,run) {
    if (!step) return run();
    let result;
    try {result=await run()}
    catch(error) {void step.settle();throw error}
    return step.report(result);
  }

  // A background program tells what it changed once it has ended.
  async jobReport(job,note) {
    if (job.state!=='Running') await job.recorded;
    const result=this.jobs.report(job,note);
    return job.step?job.step.describe(result,job.changes):result;
  }

  async plan(folder,name,args,{direct=false,editId,reads,signal,recheck,museScope,onTrust,onOutput,progress,verifyEdits,trackEdits,checkPatch,scan,terminal,readLimit}) {
    await this.check(folder);
    const display={folder:folder.root};
    const abort=AbortSignal.any([signal,folder.controller.signal]);
    const action=name==='project_undo'?'project_patch':name;
    const remember=(kind,cause)=>this.checkpoints?.before(folder,{turn:reads||{},kind,cause,signal:abort,progress});
    let execute,requireConfirm=false;
    switch(name) {
      case 'project_output': {
        const log=outputPlan(terminal,args);
        Object.assign(display,log.display);
        execute=async()=>{
          await recheck();
          abort.throwIfAborted();
          return log.run();
        };
        break;
      }
      case 'project_list':
      case 'project_search': {
        const searching=name==='project_search';
        const resume=args.cursor===undefined?null:folder.sourcePages.get(args.cursor);
        if (args.cursor!==undefined && (!resume || !!resume.query!==searching))
          throw fail('This result page expired. Start the search again.');
        const query=searching?(args.query??resume?.query):null;
        const needle=searching?searchPhrase(query):null;
        const extra=searching?(args.also??resume?.also??[]):[];
        if(!Array.isArray(extra)||extra.length>7)throw fail('Use a list of up to 7 additional search phrases.');
        const also=[...new Set(Array.from(extra,searchPhrase))].filter(value=>value!==needle);
        const directory=args.directory??resume?.directory??'';
        if (typeof directory!=='string') throw fail('Choose a relative project directory.');
        const scope=directory.trim().replaceAll('\\','/').replace(/\/$/,'');
        if (directory && !scope) throw fail('Choose a relative project directory.');
        if (scope) await this.resolve(folder,scope+'/source.txt');
        const files=searching?args.files??resume?.files:undefined;
        fileFilter(files);
        if (resume && (resume.query!==needle || resume.directory!==scope || (resume.files||'')!==(files||'') ||
          resume.also.length!==also.length || also.some((value,i)=>resume.also[i]!==value)))
          throw fail('The search or directory changed. Omit cursor to start again.');
        if (files) display.files=files;
        if (scope) display.directory=scope;
        if (searching) display.query=query.trim();
        if (also.length) display.also=[...also];
        if (scan)display.purpose=scan.purpose||'Search code locally, send up to eight matching excerpts to the local model, recheck the files and save the excerpts in this chat.';
        if (resume) display.continue_at=resume.name+(resume.line!=null?':'+(resume.line+1):'');
        execute=async()=>{
          if (scope) await this.resolve(folder,scope+'/source.txt');
          return this.browse(folder,needle,abort,scope,resume,direct,scan,files,also);
        };
        break;
      }
      case 'project_read': {
        // Only the work controller can supply these saved receipts. Reuse
        // project_read approval and folder isolation without returning source
        // or giving the model a read token for a subsequent replacement.
        if (verifyEdits) {
          display.verify_files=verifyEdits.map(file=>file.path).join('\n');
          display.purpose='Compare task edits with saved files locally. No file contents are sent to the model.';
          execute=async()=>{
            const changed=[];
            for (const file of verifyEdits) {
              abort.throwIfAborted();
              await recheck();
              let current;
              try {current=await this.snapshot(folder,file.path)}
              catch {abort.throwIfAborted()}
              if (!current?.bytes || version(current.bytes)!==file.version || current.mode!==file.mode) {
                changed.push(file.path);
              }
            }
            await recheck();
            const summary=changed.length?'Changed or unavailable files · '+changed.join(', '):
              'Verified '+verifyEdits.length+' edited file(s) before review';
            return {changed,failed:!!changed.length,summary,text:summary};
          };
          break;
        }
        const targets=readTargets(args), [{file,line,column}]=targets;
        if(column!==1)display.start_column=column;
        display.path=file;
        display.start_line=line;
        if(targets.length>1)display.more_paths=targets.slice(1).map(target=>target.file);
        execute=()=>readPages(targets,{limit:readLimit,signal:abort,open:async name=>{
          const {bytes}=await this.snapshot(folder,name);
          if(!bytes)throw fail('File not found.');
          return {source:text(bytes),seen:()=>reads.set(key(name.replaceAll('\\','/')),version(bytes))};
        }});
        break;
      }
      case 'project_undo':
      case 'project_patch': {
        const undoing=name==='project_undo';
        let saved=undoing && direct && this.checkpoints?savedRef(editId):null;
        if (undoing && args.history && !saved)throw fail('Open Folder and choose a state under History.');
        const edits=undoing && !saved?reviewedEdits(folder.history,editId):[];
        if (editId!==undefined && !edits.length && !saved)throw fail('The latest edit changed. Open Folder and review it again.');
        if (undoing && direct && !edits.length && !saved && this.checkpoints) {
          const last=await this.checkpoints.latest(folder).catch(()=>null);
          if (last) saved={id:last.id,mode:'last'};
        }
        const undo=edits.length?undoPlan(edits):null;
        if(undoing && (!direct || !undo && !saved))throw fail('No reversible edit is available in this folder.');
        const plan=saved?await this.restorePlan(folder,saved,abort):undo?{files:undo.files,undo}:await this.changes(folder,args.changes_json,reads,direct);
        if(!undoing)checkPatch?.(plan.files);
        if (plan.outside?.length) {
          requireConfirm=true;
          display.changed_outside_jarvis=plan.outside.length+(plan.outside.length===1?' file was':' files were')+' changed later outside of Jarvis. Applying replaces that work: '+plan.outside.join(', ');
        }
        display.changes=undo?[
          ...(undo.count>1?['Undo '+undo.count+' consecutive edits together']:[]),
          ...plan.files.map(f=>(f.after?'Restore previous version of ':'Remove newly created file ')+f.name),
          ...[...undo.created].reverse().map(item=>'Remove folder if empty '+path.relative(folder.root,item.dir))
        ].join('\n'):plan.preview;
        const label=(plan.files[0]?.name||'no file')+(plan.files.length>1?' + '+(plan.files.length-1)+' more':'');
        execute=async()=>{
          const step=await remember(saved?'restore':undo?'undo':'edit',(saved?'Restored ':undo?'Undid edits in ':'Edited ')+label);
          abort.throwIfAborted();
          folder.committing=true;
          const names=plan.files.map(file=>key(file.name.replaceAll('\\','/')));
          try {
            const result=await this.apply(folder,plan,abort,trackEdits);
            step?.edited(plan.files);
            // The author of an edit knows the new text. Every later edit still
            // compares the file on disk with this version first.
            for (const [i,file] of plan.files.entries()) if (!undo && file.after) reads.set(names[i],version(file.after)); else reads.delete(names[i]);
            return step?.describe(result)??result;
          } catch(error) {
            for (const name of names) reads.delete(name);
            throw error;
          } finally {folder.committing=false}
        };
        break;
      }
      case 'project_preview': {
        const spec=previewSpec(args);
        await this.resolve(folder,spec.file,false,true);
        Object.assign(display,{page:spec.file,viewport:spec.view,steps:spec.steps.map(step=>step.line)});
        execute=async()=>{
          await recheck();
          abort.throwIfAborted();
          const read=async file=>{
            abort.throwIfAborted();
            const {bytes}=await this.snapshot(folder,file,false,true);
            abort.throwIfAborted();
            return bytes;
          };
          if (!(await read(spec.file))) throw fail('HTML file not found in this project.');
          progress?.('Opening '+spec.file+' in an offline browser…');
          return runPreview({spec,read,signal:abort,recheck,dataDir:this.dataDir,scope:folder.previewScope,progress});
        };
        break;
      }
      case 'project_app':
      case 'project_run':
      case 'project_test': {
        if(!this.confirmTests)throw fail('Open the Jarvis desktop app to run project commands.');
        const testing=name==='project_test';
        const spec=name==='project_app'?previewSpec(args,true):null;
        const revision=folder.trustRevision;
        const usesPackage=testing || /^npm(?:\.exe)?$/i.test(args.program);
        const manifest=async()=> (await this.snapshot(folder,'package.json')).bytes;
        const pkg=usesPackage ? await manifest() : null;
        let scripts={};
        if(pkg) {
          try{scripts=JSON.parse(text(pkg)).scripts||{}}catch{throw fail('Check the project package.json file.')}
        }
        const npmTest=typeof scripts.test==='string' && !!scripts.test.trim();
        const input=testing ? (npmTest ? {program:'npm',args:['test']} : {program:'node',args:['--test']}) : args;
        const command=await prepareCommand(folder.root,input);
        Object.assign(display,command.display);
        if (spec) Object.assign(display,{page:spec.file,viewport:spec.view,steps:spec.steps.map(s=>s.line),
          server:'HOST=127.0.0.1 and PORT assigned for this run. {port} in arguments uses that same port.'});
        if (command.program==='npm') {
          const [first,second]=input.args||[];
          const script=['run','run-script'].includes(first)?second:first;
          const names=script?[('pre'+script),script,('post'+script)]:[];
          const selected=names.filter(s=>Object.hasOwn(scripts,s)).map(s=>[s,scripts[s]]);
          if (selected.length) display.scripts=Object.fromEntries(selected);
        }
        execute=async()=>{
          const trusted=museScope && folder.commandTrust===museScope;
          const decision=trusted || await this.confirmTests(display,{allowSession:!!museScope,testing});
          if (decision!==true && !(decision==='session' && museScope)) {
            return {skipped:true,summary:testing?'Test run declined':'Command declined',text:'The program did not run. Do not retry.'};
          }
          const step=await remember('program',display.command);
          await this.check(folder);
          if(usesPackage && !equal(pkg,await manifest()))throw fail('Package scripts changed. Review again.');
          await command.verify();
          await recheck();
          abort.throwIfAborted();
          if (revision!==folder.trustRevision) throw fail('Command trust changed. Review the command again.');
          if (decision==='session') { folder.commandTrust=museScope;onTrust?.(); }
          // A program may change files. Their versions no longer match then,
          // and an edit asks for a fresh read of exactly those.
          if (spec) {
            const app={program:command.program,args:[...(input.args||[])]};
            const test=this.recorded(step,()=>runAppTest({command,app,spec,signal:abort,onOutput,progress,dataDir:this.dataDir,scope:folder.previewScope,
              recheck:async()=>{
                await recheck();
                if (revision!==folder.trustRevision) throw new HttpError(403,'Command trust changed. Review the app test again.');
                await this.check(folder);
              }}));
            this.runningApps.add(test);
            try {return await test} finally {this.runningApps.delete(test)}
          }
          const result=await this.recorded(step,()=>command.start(abort,onOutput,testing?240000:900000));
          if(direct && result.failed && result.artifact.terminal.exitCode!==null)
            result.failedCommand={program:command.program,args:input.args||[]};
          return result;
        };
        break;
      }
      case 'project_shell': {
        if(!this.confirmTests)throw fail('Open the Jarvis desktop app to run shell commands.');
        const shell=shellPlan(args), revision=folder.trustRevision;
        Object.assign(display,shell.display);
        execute=async()=>{
          // Trusting a folder covers ordinary commands. Risky ones still ask.
          const trusted=museScope && folder.commandTrust===museScope && !shell.risks.length;
          const decision=trusted || await this.confirmTests({folder:folder.root,command:shell.command,executable:shell.executable,
            ...(shell.risks.length && {steps:['Check carefully: '+shell.risks.join(' ')]})},{allowSession:!!museScope && !shell.risks.length});
          if (decision!==true && !(decision==='session' && museScope && !shell.risks.length))
            return {skipped:true,summary:'Command declined',text:'The command did not run. Do not retry.'};
          const step=await remember('program',shell.command);
          await this.check(folder);
          await recheck();
          abort.throwIfAborted();
          if (revision!==folder.trustRevision) throw fail('Command trust changed. Review the command again.');
          if (decision==='session') { folder.commandTrust=museScope;onTrust?.(); }
          if (shell.background) {
            const {job,ready}=await this.jobs.start(folder,shell,abort).catch(error=>{void step?.settle();throw error});
            if (step) job.recorded=job.done.then(async()=>{job.changes=await step.settle();job.step=step});
            return this.jobReport(job,ready?'':'The text to wait for has not appeared yet. Read the output again later.');
          }
          return this.recorded(step,()=>runProgram(folder.root,shell.executable,shell.argv,shell.command,abort,onOutput,shell.seconds*1000));
        };
        break;
      }
      case 'project_jobs': {
        const action=['list','read','stop'].includes(args.action)?args.action:'list';
        display.action=action;
        if(action!=='list'){display.job=this.jobs.get(args.job,folder.id).id;display.command=this.jobs.get(args.job,folder.id).command}
        execute=async()=>{
          await recheck();
          if(action==='list'){
            const list=this.jobs.list(folder.id);
            return {summary:list.length+(list.length===1?' program':' programs'),text:list.length?list.map(job=>job.id+' · '+job.state+' · '+job.command.slice(0,160)).join('\n'):'No background programs in this folder.'};
          }
          const job=action==='stop'?await this.jobs.stop(args.job,folder.id):this.jobs.get(args.job,folder.id);
          return this.jobReport(job);
        };
        break;
      }
      default: throw fail('Unknown project action.');
    }
    return {action,display,requireConfirm,run:async()=>{
      this.session(folder.id);
      abort.throwIfAborted();
      if(folder.busy)throw fail('The project is busy. Wait for the current action to finish.');
      folder.busy=true;
      try {
        await this.check(folder);
        const out=await execute();
        abort.throwIfAborted();
        return out;
      } catch(error) {
        if(error.expose || abort.aborted)throw error;
        throw fail('Could not complete the action. Check folder permissions and file locks.');
      } finally {folder.busy=false}
    }};
  }
}
