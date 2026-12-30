import {parse as parseCsv} from 'csv-parse/sync';
import {parse as parseCode} from '@babel/parser';
import {HttpError} from './store.js';
import {fileAction, workspaceFile, workspaceList} from './workspace.js';
import {outputVersion} from './output-version.js';

// Only the person starting a task can choose a destination. Models can supply
// contents, never a directory, replacement target, or another destination.
export function taskFilename(value, index=0, count=1) {
  if(value==null || value==='')return '';
  if(typeof value!=='string' || (count>1 && !value.includes('{n}')))
    throw new HttpError(400,'For a batch, include {n} in the output name for a unique number per task.');
  const name=value.trim().replaceAll('{n}',String(index+1));
  if(!/^[\p{L}\p{N}_][\p{L}\p{N}_ .()\-]{0,108}\.(txt|md|json|csv|tsv|js|ts|py|sql|css|xml|yaml|docx|pdf|xlsx|pptx)$/iu.test(name)
    || /^(?:aux|prn|con|nul|com\d|lpt\d)\s*\./i.test(name))
    throw new HttpError(400,'Choose a simple workspace filename with a supported extension.');
  return name;
}

export async function checkDestinations(dir,names) {
  if(!names.some(Boolean))return;
  const existing=new Set((await workspaceList(dir)).map(f=>f.name.toLowerCase()));
  for(const name of names.filter(Boolean)){
    if(existing.has(name.toLowerCase()))throw new HttpError(409,'File already exists. Choose another name for '+name+'.');
    existing.add(name.toLowerCase());
  }
}

export function outputFields(name,fields) {
  if(fields==null || Array.isArray(fields)&&fields.length===0)return [];
  if(!/\.(csv|tsv|json)$/i.test(name))throw new HttpError(400,'Choose a CSV, TSV or JSON output for a field check.');
  if(!Array.isArray(fields)||fields.length>50||fields.some(f=>typeof f!=='string'||!f.trim()||f.length>80||/[\x00-\x1f]/.test(f)))
    throw new HttpError(400,'Provide at most 50 nonempty field names.');
  const trimmed=fields.map(f=>f.trim());
  if(new Set(trimmed).size!==trimmed.length)throw new HttpError(400,'Each required field must be unique.');
  return trimmed;
}

export function validateDraft(name,content,fields=[]) {
  if(typeof content!=='string' || !content.trim() || content.length>80000 || content.includes('\0'))
    throw new HttpError(422,'Provide 1 to 80,000 characters of actual file content.');
  let actual;
  try{
    if(/\.json$/i.test(name)){
      const value=JSON.parse(content);
      if(fields.length)actual=value && typeof value==='object' && !Array.isArray(value)?Object.keys(value):[];
    }
    if(/\.(csv|tsv)$/i.test(name)) {
      const rows=parseCsv(content,{delimiter:/\.tsv$/i.test(name)?'\t':',',skip_empty_lines:true,bom:true});
      if(!rows.length)throw Error('Empty table');
      actual=rows[0];
    }
    if(/\.[jt]s$/i.test(name))parseCode(content,{sourceType:'unambiguous',plugins:/\.ts$/i.test(name)?['typescript']:[]});
  }catch{
    throw new HttpError(422,'Invalid '+name.split('.').at(-1).toUpperCase()+' structure. Check syntax, delimiters and quoting. Omit Markdown fences.');
  }
  if(fields.length && (actual?.length!==fields.length || fields.some((key,i)=>/\.json$/i.test(name)?!actual.includes(key):actual[i]!==key)))
    throw new HttpError(422,'The result does not match the requested fields. Use exactly '+JSON.stringify(fields)+'.');
  return content;
}

// A checkpoint stores file identity, not a copy of private data. Recheck
// versions before using previous evidence, including after a restart.
export async function verifySources(plan,dir) {
  for(const {name,version} of plan.sources||[]){
    const bytes=await workspaceFile(dir,name).catch(()=>null);
    if(!bytes || outputVersion(bytes)!==version)
      throw new HttpError(409,'A source file changed or was removed. Start a new task to use the latest data.');
  }
}

export function trackSource(plan,name,version) {
  const sources=plan.sources??=[];
  const old=sources.find(f=>f.name===name);
  if(old && old.version!==version)throw new HttpError(409,'Source changed during this task.');
  if(!old)sources.push({name,version});
}

// The only file commit is after the final stage. Save the expected bytes
// fingerprint first, so even a crash immediately after creation is recoverable.
export async function publishDraft(job,dir,authorize){
  const {plan,signal}=job;
  const {name,content}=plan.pending;
  if(taskFilename(name)!==name || name!==plan.outputName)throw new HttpError(409,'Output destination changed.');
  validateDraft(name,content,plan.fields);
  await authorize();
  await verifySources(plan,dir);
  signal.throwIfAborted();
  let artifact;
  if(plan.pending.version){
    const bytes=await workspaceFile(dir,name).catch(()=>null);
    if(bytes){
      if(outputVersion(bytes)!==plan.pending.version)throw new HttpError(409,'The output file changed. Existing content was preserved.');
      artifact={name,bytes:bytes.length,version:plan.pending.version};
    }
  }
  if(!artifact){
    const result=await fileAction('create_file',{name,content},dir,undefined,signal,undefined,undefined,{beforeCreate:async bytes=>{
      await verifySources(plan,dir);
      await authorize();
      signal.throwIfAborted();
      plan.pending.version=outputVersion(bytes);
      job.checkpoint(plan);
    }});
    artifact=result.artifact;
  }
  const bytes=await workspaceFile(dir,name);
  if(!artifact?.version || outputVersion(bytes)!==artifact.version)throw new HttpError(409,'Output verification failed.');
  plan.artifact=artifact;
  delete plan.pending;
  job.checkpoint(plan);
  job.onEvent('verified',{name,bytes:artifact.bytes});
}
