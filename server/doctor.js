// The health check behind /debug. Every check only reads, has its own time
// limit and runs beside the others. The texts never contain a path, address,
// name, key or foreign error message, so the owner can share them as they are.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {findBrowser} from './browser.js';
import {listModels} from './upstream.js';
import {isLocalUrl} from './store.js';
import {codexBinary} from './codex-agent.js';
import {runtimeMissing,RUNTIME_HELP} from './runtime-files.js';

const GB=1024**3, LIMIT=5000;
const size=bytes=>bytes>=GB?(bytes/GB).toFixed(1)+' GB':Math.max(1,Math.round(bytes/1024**2))+' MB';
const ok=text=>({state:'ok',text});
// Something Jarvis needs, and what to do about it.
const fix=(text,todo)=>({state:'fix',text,todo});
// Something that works only after the owner sets it up or turns it on.
const optional=(text,todo)=>({state:'optional',text,todo});

const PHONE={
  missing:['Phone access is on, but Tailscale is not installed on this PC.','Install Tailscale, then type /devices for the steps.'],
  disconnected:['Phone access is on, but Tailscale is not connected.','Open Tailscale on this PC and connect.'],
  connected:['Tailscale is connected, but does not lead to Jarvis yet.','Type /devices and follow step 2.'],
  unknown:['Tailscale did not answer.','Open Tailscale on this PC and check again.']
};

// SQLite answers in one go. A worker keeps a big file from holding up replies
// and can be stopped when it takes too long.
const DATABASE=`const {workerData,parentPort}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');
parentPort.postMessage(workerData.every(file=>{const db=new DatabaseSync(file,{readOnly:true});
try{return Object.values(db.prepare('PRAGMA quick_check(1)').get())[0]==='ok'}finally{db.close()}}));`;
function healthy(files,signal) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(DATABASE,{eval:true,workerData:files});
    const stop=()=>void worker.terminate();
    signal.addEventListener('abort',stop,{once:true});
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',()=>{signal.removeEventListener('abort',stop);reject(Error('stopped'))});
  });
}

// Adds up a folder without following links out of it.
async function measure(dir,signal,total={bytes:0,files:0}) {
  for (const entry of await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])) {
    if (signal.aborted) return total;
    const file=path.join(dir,entry.name);
    if (entry.isDirectory()) await measure(file,signal,total);
    else if (entry.isFile()) {total.bytes+=(await fs.lstat(file).catch(()=>null))?.size||0;total.files++}
  }
  return total;
}

function findGit(env) {
  const name=process.platform==='win32'?'git.exe':'git';
  return String(env.PATH||env.Path||'').split(path.delimiter).filter(dir=>path.isAbsolute(dir)).map(dir=>path.join(dir,name)).find(file=>fsSync.existsSync(file));
}

export function createDoctor({store,localModels,accounts,voice,phone,databases,env=process.env,limitMs=LIMIT,
  fetchImpl=fetch,browser=findBrowser,git=findGit,disk=fs.statfs,memory=()=>({free:os.freemem(),total:os.totalmem()}),listModelsImpl=listModels,noRuntime=runtimeMissing}) {
  const checks={
    async engine() {
      // Starting the engine takes GPU memory, so an idle one stays idle.
      const llama=localModels.runtime;
      if (!llama) {
        if (noRuntime()) return fix('Windows is missing a Microsoft component that local models need.',RUNTIME_HELP);
        try {import.meta.resolve('node-llama-cpp')}
        catch {return fix('The engine for local models is missing.','Install Jarvis again.')}
        return ok('Installed. It starts with the first local model.');
      }
      if (!llama.gpu) return fix('Local models run on the processor, which is slow.','Update the graphics driver and restart Jarvis.');
      const names=await llama.getGpuDeviceNames().catch(()=>[]);
      return ok('Running on '+(names.join(', ')||'the GPU')+'.');
    },
    async model(signal) {
      const settings=await store.getSettings(), active=settings.activeModel||{};
      if (active.type==='gguf') {
        const {id,phase}=localModels.loadState;
        if (id===active.id && phase==='error') return fix('The selected model could not be loaded.','Close programs that use the GPU or choose a smaller model.');
        if (!await localModels.resolve(active.id).catch(()=>null)) return fix('The file of the selected model is missing.','Choose another model in the message box.');
        return ok(localModels.loaded.has(active.id)?'The selected model is loaded.':id===active.id && phase==='loading'?'The selected model is loading.':'The selected model was found. It loads with the next message.');
      }
      if (active.type==='local') {
        // Only this PC is asked. A check never contacts a remote account.
        if (!isLocalUrl(settings.baseUrl)) return ok('A model server outside this PC is selected. The next message shows whether it answers.');
        const models=await listModelsImpl({baseUrl:settings.baseUrl,signal}).catch(()=>null);
        if (!models) return fix('The local model server does not answer.','Start it or choose another model in the message box.');
        if (!models.length || settings.model && !models.some(model=>model.id===settings.model)) return fix('The local model server runs, but the selected model is not loaded.','Load it there or choose another model.');
        return ok('The local model server answers.');
      }
      if (active.type==='account') {
        const found=(await accounts.list()).find(account=>account.provider===active.provider);
        return found?.connected?ok('The selected account is connected.'):fix('The selected account is not connected.','Sign in again in Settings.');
      }
      if (active.type==='agent') return codexBinary()?ok('The Codex agent is installed.'):fix('The Codex agent is not installed.','Install it or choose another model.');
      const found=String(active.id).startsWith('p:') || settings.cloudModels.some(entry=>entry.id===active.id);
      return found?ok('A cloud model is selected. The next message shows whether it answers.'):fix('The selected cloud model no longer exists.','Choose another model in the message box.');
    },
    async disk() {
      const {bavail,bsize}=await disk(store.dataDir), free=bavail*bsize, text=size(free)+' free on the drive with your Jarvis data.';
      return free<5*GB?fix(text,'Free some space. Chats cannot be saved on a full drive.'):ok(text);
    },
    async memory() {
      const {free,total}=memory(), text=size(free)+' of '+size(total)+' free.';
      return free<GB?fix(text,'Close programs you do not need. A local model can be slow otherwise.'):ok(text);
    },
    async browser() {
      const {executablePath}=await browser();
      return executablePath?ok((/edge/i.test(executablePath)?'Microsoft Edge':/google|chrome\.exe/i.test(executablePath) && !/playwright/i.test(executablePath)?'Google Chrome':'Chromium')+' is ready for web tasks.')
        :fix('No browser was found for web tasks.','Install Microsoft Edge or Google Chrome.');
    },
    async git(signal) {
      const file=git(env);
      if (!file) return optional('Git is not installed.','Get it from git-scm.com if you want to use it in code folders.');
      const answer=await new Promise((resolve,reject)=>execFile(file,['--version'],{windowsHide:true,signal,cwd:path.dirname(file)},(error,out)=>error?reject(error):resolve(out)));
      return ok('Version '+(/\d+(?:\.\d+)+/.exec(answer)?.[0]||'unknown')+' is installed.');
    },
    async phone(signal,{port,onThisPc}) {
      if (!onThisPc) return ok('This device is connected.');
      const {enabled,tailscale}=await phone.state(port);
      if (!enabled) return optional('Access from your phone is off.','Type /devices to turn it on.');
      if (tailscale.funnel || tailscale.rawTcp) return fix('Tailscale opens Jarvis further than it should.','Type /devices and follow the warning there.');
      return tailscale.state==='ready'?ok('Your phone can connect through Tailscale.'):fix(...PHONE[tailscale.state]||PHONE.unknown);
    },
    async voice() {
      const {listen,engine}=await voice.status();
      return listen?ok('Speech recognition is ready.'):optional(engine?'The speech engine is there, but its model file is missing.':'Speech recognition is not set up.','Settings shows what the voice folder needs.');
    },
    async search(signal) {
      const [settings,enabled]=await Promise.all([store.getRawSettings(),store.getEnabledToolMap()]);
      if (settings.toolPolicy==='off' || !enabled['web-search']) return optional('Web search is off.','Turn on Online Search in Plugins and allow tools in the message box.');
      // Only the start page, never a search. Any answer from an own service counts.
      const own=env.JARVIS_SEARCH_URL && new URL(env.JARVIS_SEARCH_URL.replaceAll('{query}','')).origin;
      const reach=async url=>{
        const response=await fetchImpl(url,{signal,redirect:own?'manual':'follow'});
        await response.body?.cancel();
        if (own?response.status>=500:!response.ok || response.status===202) throw Error('refused');
      };
      return Promise.any((own?[own]:['https://html.duckduckgo.com/html/','https://www.bing.com/']).map(reach))
        .then(()=>ok('A search service answers.'),()=>fix('No search service answers.','Check the internet connection and the firewall.'));
    },
    async database(signal) {
      return await healthy(databases(),signal)?ok('Tasks, memories and schedules are readable.')
        :fix('A database is damaged.','Quit Jarvis, copy its data folder to a safe place and restore a backup.');
    },
    async data(signal) {
      const stop=AbortSignal.any([signal,AbortSignal.timeout(limitMs*0.8)]);
      const all=await measure(store.dataDir,stop);
      const text=size(all.bytes)+' in '+all.files.toLocaleString('en-US')+(all.files===1?' file.':' files.');
      return ok(stop.aborted?'More than '+text:text);
    }
  };
  const labels={engine:'Model engine',model:'Model',disk:'Disk space',memory:'Memory',browser:'Browser engine',git:'Git',phone:'Phone access',
    voice:'Voice input',search:'Web search',database:'Databases',data:'Data folder'};

  async function limited(id,context) {
    const stop=new AbortController();
    let timer;
    const late=new Promise(resolve=>{timer=setTimeout(()=>resolve(fix('No answer within '+Math.round(limitMs/1000)+' seconds.','Check again.')),limitMs)});
    const result=await Promise.race([checks[id](stop.signal,context).catch(()=>fix('This check failed.','Check again. If it stays, restart Jarvis.')),late]);
    clearTimeout(timer);
    stop.abort();
    return {id,label:labels[id],...result};
  }

  const running=new Map();
  return {
    // Several clicks share one run.
    check({port,onThisPc}) {
      if (!running.has(onThisPc)) running.set(onThisPc,Promise.all(Object.keys(checks).map(id=>limited(id,{port,onThisPc})))
        .then(list=>({checkedAt:new Date().toISOString(),system:os.type()+' '+os.release()+' · Node '+process.versions.node,checks:list}))
        .finally(()=>running.delete(onThisPc)));
      return running.get(onThisPc);
    }
  };
}
