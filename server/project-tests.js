import {spawn} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {commandLog,commandExcerpt} from './command-output.js';
import { HttpError } from './store.js';

const windows=process.platform==='win32';
const invalid=message=>new HttpError(400,message);
const usage='Use /run followed by a program and its arguments, for example /run npm run build.';
const unsafe=/[\0\r\n\u0001-\u001f\u007f\u2028-\u202e\u2066-\u2069]/;
const format=arg=>/^[a-zA-Z0-9_@:/.,=+-]+$/.test(arg)?arg:JSON.stringify(arg);

// Quotes group arguments. Never send the input through a shell or expand
// variables, globs, redirects or command substitutions here.
export function parseCommand(raw) {
  const fields=[];
  let quote='',word='',started=false;
  const source=raw.trim();
  if (!source || unsafe.test(source)) throw invalid(usage);
  for (let i=0;i<source.length;i++) {
    const ch=source[i];
    if (!quote && /\s/.test(ch)) {
      if (started) fields.push(word);
      started=false;word='';
      continue;
    }
    started=true;
    if (ch===quote) quote='';
    else if (!quote && (ch==='"'||ch==="'")) quote=ch;
    else if (quote==='"' && ch==='\\' && source[i+1]==='"') {word+='"';i++}
    else if (!quote && /[|;&<>]/.test(ch)) throw invalid('Run one program at a time. Quote literal arguments containing shell operators.');
    else word+=ch;
  }
  if (quote) throw invalid('Close the quoted argument and try again.');
  if (started) fields.push(word);
  const [program,...args]=fields;
  return {program,args};
}

function outside(root,file) {
  const rel=path.relative(root,file);
  return path.isAbsolute(rel) || rel==='..' || rel.startsWith('..'+path.sep);
}

async function identity(root,candidate) {
  try {
    const file=await fs.realpath(candidate);
    if (!outside(root,file))return null;
    const info=await fs.stat(file,{bigint:true});
    if (!info.isFile())return null;
    return {file,dev:info.dev,ino:info.ino,size:info.size,mtime:info.mtimeNs};
  } catch {return null}
}

async function installed(root,program) {
  // Resolve by system PATH before review. Never prefer a project-local
  // namesake or let Windows choose an executable from the working folder.
  const dirs=(process.env.PATH||'').split(path.delimiter)
    .map(dir=>dir.replace(/^"(.*)"$/,'$1')).filter(dir=>path.isAbsolute(dir) && outside(root,dir));
  const npm=program==='npm';
  const names=npm?['node']:windows && program==='python3'?['python3','python']:[program];
  for (const name of names) for (const dir of dirs) {
    if (windows && /[\\/]Microsoft[\\/]WindowsApps$/i.test(dir))continue;
    const binary=await identity(root,path.join(dir,windows?name+'.exe':name));
    if (!binary) continue;
    if (!windows && !(await fs.access(binary.file,fs.constants.X_OK).then(()=>true,()=>false))) continue;
    if (!npm)return [binary];
    const cli=await identity(root,path.join(dir,windows?'node_modules/npm/bin/npm-cli.js':'npm'));
    if (cli?.file.endsWith('npm-cli.js')) return [binary,cli];
  }
  throw invalid('Could not find '+program+' on the system path outside the selected folder.');
}

export async function prepareCommand(root,input) {
  if (typeof input?.program!=='string' || !/^[a-zA-Z0-9][\w.+-]{0,99}$/.test(input.program) ||
      /[.]$/.test(input.program) || /^((aux|prn|con|nul|com\d|lpt\d)(\.|$))/i.test(input.program)) throw invalid(usage);
  const program=windows?input.program.toLowerCase().replace(/\.exe$/,''):input.program;
  const args=input.args===undefined?[]:input.args;
  if (!Array.isArray(args) || args.some(arg=>typeof arg!=='string' || unsafe.test(arg)) ||
      JSON.stringify(args).length>24000) throw invalid('Use a list of single-line text arguments under 24,000 characters.');
  const command=[program,...args.map(format)].join(' ');
  const files=await installed(root,program);
  const executable=files[0].file;
  const argv=[...files.slice(1).map(item=>item.file),...args];
  const display={command,executable,...(files[1] && {launcher:files[1].file})};
  return {program,display,verify:async()=>{
    const latest=await installed(root,program);
    if (!isDeepStrictEqual(latest,files))throw invalid('The installed program changed. Review the command again.');
  },start:(signal,onOutput,timeoutMs,port)=>runProgram(root,executable,argv,command,signal,onOutput,timeoutMs,port)};
}

// Host programs have the user's OS permissions. Only run after a native
// desktop decision and the server's final check of the folder and policy.
export function runProgram(root,executable,args,command,signal,onOutput,timeoutMs=900000,port) {
  signal.throwIfAborted();
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(path|pathext|home|temp|tmp|tmpdir|userprofile|systemroot|windir|comspec|appdata|localappdata|lang|systemdrive)$/i.test(k)));
  if (port!==undefined) {
    // Only the app-test runner supplies a port. Expand placeholders in
    // individual arguments, preserving their boundaries and shell:false.
    env.PORT=String(port);
    env.HOST='127.0.0.1';
    env.BROWSER='none';
    args=args.map(value=>value.replaceAll('{port}',env.PORT));
  }
  return new Promise((resolve,reject)=>{
    const started=Date.now();
    const child=spawn(executable,args,{cwd:root,env:{...env,CI:'true',NO_COLOR:'1',PYTHONUTF8:'1',PYTHONUNBUFFERED:'1',GIT_TERMINAL_PROMPT:'0'},
      windowsHide:true,stdio:['ignore','pipe','pipe'],shell:false,detached:!windows});
    let timeout=false,update,settled=false,stopping=false;
    const {write,output}=commandLog();
    function emit(status,exitCode) {
      onOutput?.({command,output:output(),status,exitCode,elapsedMs:Date.now()-started});
    }
    function stop(){
      if (stopping || settled) return;
      stopping=true;
      if(child.pid && child.exitCode===null) {
        if(windows) {
          const kill=spawn(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/T','/F','/PID',String(child.pid)],{windowsHide:true,stdio:'ignore'});
          kill.on('error',()=>child.kill());
          kill.on('exit',code=>{if(code)child.kill()});
        } else {
          try {process.kill(-child.pid,'SIGKILL')}catch{child.kill()}
        }
      }
      // A child that inherited stdout must not prevent Stop from settling.
      child.stdout.destroy();
      child.stderr.destroy();
    }
    const timer=setTimeout(()=>{timeout=true;stop()},timeoutMs);
    function finish(error,code,reason) {
      if (settled)return;
      settled=true;
      clearTimeout(timer);
      clearTimeout(update);
      signal.removeEventListener('abort',stop);
      const failed=timeout || !!error || code!==0;
      const status=signal.aborted?'Stopped':error?'Could not start':timeout?'Timed out after '+timeoutMs/60000+' minutes':
        code===0?'Completed with exit code 0':'Failed · '+(reason||'exit code '+code);
      emit(status,code);
      if(signal.aborted)return reject(signal.reason);
      if(error)return reject(invalid('Could not start the program. Check the executable and folder permissions.'));
      const summary=command.slice(0,180)+' · '+status;
      const terminal={command,output:output(),status,exitCode:code,elapsedMs:Date.now()-started,failed};
      const excerpt=commandExcerpt(terminal.output);
      resolve({summary,text:summary+'\n'+excerpt,failed,artifact:{terminal},
        answer:failed?'The command failed. See the output below.':'The command completed successfully.'});
    }
    signal.addEventListener('abort',stop,{once:true});
    child.once('error',error=>finish(error));
    child.once('close',(code,reason)=>finish(null,code,reason));
    for(const stream of [child.stdout,child.stderr])stream.setEncoding('utf8').on('data',chunk=>{
      write(chunk);
      if(!update && onOutput)update=setTimeout(()=>{update=null;emit('Running')},120);
    });
    emit('Running');
    if(signal.aborted)stop();
  });
}
