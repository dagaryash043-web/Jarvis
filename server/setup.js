import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {HttpError} from './store.js';
import {inspectMagma} from './magma.js';

const G=2**30;
const root=fileURLToPath(new URL('../',import.meta.url));
export const MUSE='Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf';
export const catalog=[
  ['0.6B','Q8_0',639446688,'23749fefcc72300e3a2ad315e1317431b06b590a','9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031','Quick replies on small computers'],
  ['1.7B','Q8_0',1834426016,'90862c4b9d2787eaed51d12237eafdfe7c5f6077','061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a','Everyday writing'],
  ['4B','Q4_K_M',2497280256,'bc640142c66e1fdd12af0bd68f40445458f3869b','7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5','Documents and general chat'],
  ['8B','Q4_K_M',5027783488,'7c41481f57cb95916b40956ab2f0b139b296d974','d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785','Coding and reasoning'],
  ['14B','Q4_K_M',9001752960,'530227a7d994db8eca5ab5ced2fb692b614357fd','500a8806e85ee9c83f3ae08420295592451379b4f8cf2d0f41c15dffeb6b81f0','Multi-step tasks on larger GPUs']
].map(([scale,quant,size,revision,sha256,note])=>{
  const id='Qwen3-'+scale, file=id+'-'+quant+'.gguf';
  return {id,file,size,sha256,note,quant,url:'https://huggingface.co/Qwen/'+id+'-GGUF/resolve/'+revision+'/'+file};
});
catalog.push({id:'Muse Glimmer 30B',quant:'Q4_K_M',size:18010616192,file:MUSE,
  note:'Tested Muse weights for Magma on AMD. 21.5 GiB free VRAM required for Magma.',
  sha256:'bcbd19bdb01bb5b6418ce3ccd7bb5b1125d31106527bbe70e122077e29ec4afb',
  url:'https://huggingface.co/Abiray/Muse-Glimmer-1.5-30B-Uncensored-abliterated-i1-GGUF/resolve/f85d1bbc658a889d5663f97ea6b04be9663aaea7/'+MUSE});

export function recommend({vramFree,ramFree,diskFree},items=catalog) {
  const free=vramFree>0?vramFree:ramFree*0.65;
  return items.filter(m=>m.size*1.15+G<free && (m.file!==MUSE || vramFree>=21.5*G) && (diskFree==null||m.size+G<diskFree)).at(-1)?.id || null;
}

export async function optimize(models,id){
  const info=await models.modelSettings(id);
  if(info.problem)throw new HttpError(400,info.problem);
  const max=Math.min(262144,info.limits.contextSize||8192);
  const plans=[];
  const base={...info.load};
  delete base.gpuLayers;
  for(const contextSize of new Set([max,131072,65536,32768,16384,8192,4096,2048].filter(v=>v<=max))){
    const estimate=await models.estimate(id,{...base,contextSize}).catch(()=>null);
    if(estimate?.busy)throw new HttpError(409,'Wait for the model to finish loading.');
    if(!estimate?.fits || estimate.ram+Math.min(G,estimate.ramTotal*0.12)>estimate.ramFree)continue;
    if(estimate.gpu && estimate.gpu+Math.min(512*2**20,estimate.gpuTotal*0.05)>estimate.gpuFree)continue;
    plans.push(estimate);
    if(!info.limits.gpu || estimate.layers===info.limits.gpuLayers)break;
  }
  const best=plans.sort((a,b)=>b.layers-a.layers||b.contextSize-a.contextSize)[0];
  if(!best)throw new HttpError(409,'No safe estimate fits. Free memory or choose a smaller model.');
  await models.settings.update(id,{load:{contextSize:best.contextSize,gpuLayers:best.layers}});
  return best;
}

export class ModelSetup {
  constructor(models){this.models=models;this.jobs=new Map();this.engine={phase:'stopped'}}
  async overview(){
    const runtime=await this.models.runtimeInfo();
    const gpu=await this.models.gpuStatus();
    const disk=await fs.statfs(this.models.dataDir).catch(()=>null);
    const hardware={backend:gpu.backend,devices:gpu.devices,vramFree:gpu.vram?.free||0,vram:gpu.vram?.total||0,
      ram:os.totalmem(),ramFree:os.freemem(),threads:os.availableParallelism(),diskFree:disk?disk.bavail*disk.bsize:null};
    const {models}=await this.models.scan({refresh:false});
    const installed=models.map(({id,name,size,loaded})=>({id,name,size,loaded}));
    return {hardware,runtime,installed,catalog,recommended:recommend(hardware),...await this.status()};
  }
  async status(){
    const ready=await inspectMagma();
    return {jobs:[...this.jobs.values()].map(({controller,...job})=>job),magma:{...this.engine,owned:!!this.child,ready:!!ready}};
  }
  async download(id){
    const entry=catalog.find(m=>m.id===id);
    if(!entry)throw new HttpError(404,'Unknown catalog entry.');
    if([...this.jobs.values()].some(j=>j.phase==='downloading'))throw new HttpError(409,'Finish the current download first.');
    const controller=new AbortController();
    const job={id,bytes:0,phase:'downloading',controller};
    this.jobs.set(id,job);
    try{
      const stat=await fs.statfs(this.models.dataDir);
      if(stat.bavail*stat.bsize<entry.size+G)throw new HttpError(409,'Free some disk space first.');
      const {models}=await this.models.scan({refresh:true});
      if(models.some(m=>m.name===entry.file))throw new HttpError(409,'This file is already on your computer.');
      this.models.download({url:entry.url,name:entry.file,expected:entry,signal:controller.signal,
        onProgress:n=>{job.bytes=n}}).then(result=>{job.phase='installed';job.modelId=result.id})
        .catch(error=>{job.phase=controller.signal.aborted?'cancelled':'failed';job.error=controller.signal.aborted?'Download cancelled.':error.message});
    }catch(e){this.jobs.delete(id);throw e}
    return {id};
  }
  async start(id){
    const model=await this.models.resolve(id);
    if(model.name!==MUSE)throw new HttpError(400,'Choose the original Muse Glimmer 1.5 30B Q4_K_M file.');
    if(this.models.loaded.size||this.models.waiting)throw new HttpError(409,'Unload your current GGUF before starting Magma.');
    const ready=await inspectMagma();
    if(this.child||ready||this.stopped)throw new HttpError(409,'Magma is already running or starting.');
    const bundled=process.resourcesPath && !process.defaultApp && process.versions.electron;
    const base=bundled?path.join(process.resourcesPath,'backend'):root;
    const exe=bundled?path.join(base,'python/python.exe'):'python';
    const args=['-IBu',path.join(base,bundled?'launch.py':'tools/magma.py'),'--model',model.path];
    if(bundled)args.push('--root',base);
    const child=this.child=spawn(exe,args,{cwd:base,windowsHide:true,stdio:['ignore','pipe','pipe']});
    this.engine={phase:'starting'};
    let tail='';
    child.stdout.on('data',chunk=>{
      if(this.child===child && String(chunk).includes('Magma ready'))this.engine={phase:'running'};
    });
    child.stderr.on('data',chunk=>{tail=(tail+String(chunk)).slice(-2000)});
    const finish=()=>{
      if(this.child!==child)return;
      this.child=null;
      const why=/Unload other GPU|GiB plus/.test(tail)?'Free at least 21.5 GiB of VRAM.':
        /Expected a 262K/.test(tail)?'The GGUF metadata does not match the 262K Muse model.':
        /port 3218/.test(tail)?'Port 3218 is occupied.':'Check your AMD HIP and rocBLAS installation, GPU memory and Muse model.';
      this.engine={phase:'failed',error:why};
    };
    child.once('error',finish); child.once('exit',finish);
    return this.engine;
  }
  stop(){
    this.child?.kill();this.child=null;this.engine={phase:'stopped'};
  }
  close(){
    this.stopped=true;
    this.stop();
    for(const job of this.jobs.values())job.controller.abort();
  }
}
