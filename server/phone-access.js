// Access from other devices: the switch in the Devices panel, which requests
// count as coming from this PC, and what Tailscale says about the connection.
// Jarvis only reads Tailscale's state and never changes its settings.
import {execFile} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs/promises';

const KEY='phone-access';
const LOCAL_HOST=/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
const LOOPBACK=new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
const FORWARDED=['forwarded','via','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-real-ip','tailscale-user-login','tailscale-funnel-request'];

// A proxy on this PC also connects from 127.0.0.1, and Tailscale passes on
// whatever Host the other device sent, even "localhost". Its forwarding headers
// give it away. They can only take trust away, so nobody gains by faking them.
export function requestIsLocal(req) {
  return LOCAL_HOST.test(String(req.headers.host||'')) && LOOPBACK.has(req.socket.remoteAddress) &&
    !FORWARDED.some(name=>req.headers[name]!==undefined);
}

function programs() {
  if (process.platform==='win32') return [path.join(process.env.ProgramFiles||'C:\\Program Files','Tailscale','tailscale.exe')];
  if (process.platform==='darwin') return ['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale'];
  return ['/usr/bin/tailscale','/usr/local/bin/tailscale'];
}

async function ask(args) {
  for (const file of programs()) {
    if (!await fs.access(file).then(()=>true,()=>false)) continue;
    const stdout=await new Promise((resolve,reject)=>
      execFile(file,args,{timeout:4000,windowsHide:true,maxBuffer:4*1024*1024},(error,out)=>error?reject(error):resolve(out)));
    return JSON.parse(stdout||'{}');
  }
  return null;
}

// Proxy targets may be written as 3214, localhost:3214 or a complete address.
function targetsPort(target,port) {
  const text=String(target||'');
  if (text===String(port)) return true;
  try {
    const url=new URL(/^[a-z+]+:\/\//i.test(text)?text.replace(/^https\+insecure:/i,'https:'):'http://'+text);
    return ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && Number(url.port||(url.protocol==='https:'?443:80))===port;
  } catch {return false}
}

export function readServe(config,port) {
  const found={address:null,funnel:false,rawTcp:false,taken:false};
  for (const part of [config,...Object.values(config?.Foreground||{})]) {
    for (const [at,handler] of Object.entries(part?.TCP||{})) {
      if (targetsPort(handler?.TCPForward,port)) found.rawTcp=true;
      if (at==='443' && handler?.TCPForward) found.taken=true;
    }
    for (const [name,site] of Object.entries(part?.Web||{})) {
      const cut=name.lastIndexOf(':'), host=name.slice(0,cut), at=name.slice(cut+1), root=site?.Handlers?.['/'];
      if (!root) continue;
      if (!targetsPort(root.Proxy,port)) {if(at==='443')found.taken=true;continue}
      const secure=!part.TCP?.[at]?.HTTP, address=(secure?'https://':'http://')+host+(at===(secure?'443':'80')?'':':'+at);
      // Prefer the encrypted address when there are several.
      if (!found.address || secure && !found.address.startsWith('https:')) found.address=address;
      if (part.AllowFunnel?.[name]) found.funnel=true;
    }
  }
  return found;
}

export async function tailscaleState(port,run=ask) {
  try {
    const [status,serve]=await Promise.all([run(['status','--json','--peers=false']),run(['serve','status','--json']).catch(()=>null)]);
    if (!status) return {state:'missing'};
    if (status.BackendState!=='Running') return {state:'disconnected',signIn:status.BackendState==='NeedsLogin'};
    const name=String(status.Self?.DNSName||'').replace(/\.$/,'');
    const {address,...rest}=readServe(serve,port);
    return {state:address?'ready':'connected',address:address||(name?'https://'+name:null),...rest};
  } catch {return {state:'unknown'}}
}

export class PhoneAccess {
  constructor({db,forced=false,run,now=()=>Date.now(),usualPort=3214}) {
    // forced is "start" or "environment" when something outside the panel decides.
    Object.assign(this,{db,forced,run,now,usualPort,open:new Set(),cached:null});
    this.saved=db.getJson(KEY,false)===true;
  }
  get enabled(){return Boolean(this.forced)||this.saved}
  set(on) {
    this.db.setJson(KEY,on);
    this.saved=on;
    // A reply that is still running must not outlive the switch.
    if (!this.enabled) {
      for (const res of this.open) res.socket?.destroy();
      this.open.clear();
    }
  }
  track(res) {
    this.open.add(res);
    res.once('close',()=>this.open.delete(res));
  }
  // Only for this PC: starts Tailscale's own program to ask for its state.
  async state(port,fresh=false) {
    let tailscale;
    if (this.enabled) {
      if (fresh || !this.cached || this.cached.port!==port || this.now()-this.cached.at>=5000) this.cached={at:this.now(),port,answer:tailscaleState(port,this.run)};
      tailscale=await this.cached.answer;
    }
    return {enabled:this.enabled,forced:this.forced||null,port,usualPort:this.usualPort,...(tailscale && {tailscale})};
  }
}
