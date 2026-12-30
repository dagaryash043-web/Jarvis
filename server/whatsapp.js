import {randomUUID} from 'node:crypto';
import {HttpError} from './store.js';
import {readSecret,writeSecret,deleteSecret} from './secrets.js';

const secret='whatsapp-linked';
const group=id=>typeof id==='string' && /^\d+(?:-\d+)?@g\.us$/.test(id);
const clean=(value,n)=>String(value||'').replace(/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,n);
const conflict=message=>new HttpError(409,message);

// Persist only linked-device credentials and protocol keys. The inbox and
// selected groups are session-only, never training, memory or gateway inputs.
export async function protectedAuth(lib,dir,protect){
  if(!protect?.available?.())throw conflict('WhatsApp requires the Jarvis desktop app and secure storage.');
  const saved=await readSecret(dir,secret);
  let data;
  try{data=saved?JSON.parse(protect.decrypt(saved.encrypted),lib.BufferJSON.reviver):{creds:lib.initAuthCreds(),keys:{}}}
  catch{throw conflict('Cannot reopen this link. Disconnect and link the phone again.')}
  let pending=Promise.resolve(),closed=false;
  const save=()=>{
    if(closed)return Promise.resolve();
    pending=pending.catch(()=>{}).then(()=>writeSecret(dir,secret,{encrypted:protect.encrypt(JSON.stringify(data,lib.BufferJSON.replacer))}));
    return pending;
  };
  const keys={
    async get(type,ids){
      const out=Object.create(null);
      for(const id of ids){
        if(!Object.hasOwn(data.keys[type]||{},id))continue;
        const value=data.keys[type][id];
        out[id]=type==='app-state-sync-key'?lib.proto.Message.AppStateSyncKeyData.fromObject(value):value;
      }
      return out;
    },
    async set(changes){
      for(const [type,items] of Object.entries(changes)){
        const map=Object.assign(Object.create(null),data.keys[type]);
        for(const [key,value] of Object.entries(items))if(value==null)delete map[key];else map[key]=value;
        data.keys[type]=map;
      }
      await save();
    },
    async *list(type){yield* Object.entries(data.keys[type]||{})},
    async *listIds(type){yield* Object.keys(data.keys[type]||{})}
  };
  return {auth:{creds:data.creds,keys},save,close:async()=>{closed=true;await pending.catch(()=>{})}};
}

export class WhatsApp {
  constructor({dir,protect,approve,reply,connect,auth}){
    Object.assign(this,{dir,protect,approve,reply,connect,auth});
    this.phase='offline';this.generation=0;this.groups=new Map();this.selected=new Set();this.messages=[];
  }
  status(){
    return {phase:this.phase,error:this.error,qr:this.qr,groups:[...this.groups].map(([id,name])=>({id,name,enabled:this.selected.has(id)})),
      messages:this.messages,revision:this.generation};
  }
  async start(){
    if(!['offline','failed'].includes(this.phase))throw conflict('WhatsApp is already linking or connected.');
    const generation=++this.generation;
    this.phase='linking';this.error=null;this.qr=null;
    try{
      const lib=await import('@whiskeysockets/baileys');
      if(generation!==this.generation)return;
      const state=this.state ||= await (this.auth||protectedAuth)(lib,this.dir,this.protect);
      if(generation!==this.generation){await state.close();this.state=null;return}
      const socket=this.socket=(this.connect||lib.makeWASocket)({auth:state.auth,markOnlineOnConnect:false,
        syncFullHistory:false,shouldSyncHistoryMessage:()=>false,
        shouldIgnoreJid:jid=>jid==='status@broadcast'||(group(jid)&&!this.selected.has(jid)),
        logger:{level:'silent',child(){return this},trace(){},debug(){},info(){},warn(){},error(){},fatal(){}}});
      const active=()=>this.socket===socket && this.generation===generation;
      socket.ev.on('creds.update',()=>{if(active())void state.save().catch(()=>{if(active())this.fail('Secure storage failed. Link again.')})});
      socket.ev.on('messages.upsert',event=>{if(active() && event.type==='notify')for(const message of event.messages)this.receive(message)});
      socket.ev.on('connection.update',async update=>{
        if(!active())return;
        try{
          if(update.qr){
            const image=await (await import('qrcode')).default.toDataURL(update.qr,{width:270,margin:2});
            if(active()&&this.phase==='linking')this.qr=image;
          }
          if(update.connection==='open'){
            this.phase='online';this.qr=null;
            await this.refresh();
          }else if(update.connection==='close'){
            const code=update.lastDisconnect?.error?.output?.statusCode;
            if(code===lib.DisconnectReason.restartRequired && !this.retried){
              this.retried=true;this.phase='offline';this.socket=null;await this.start();return;
            }
            if(code===lib.DisconnectReason.loggedOut){await this.disconnect();return}
            this.fail('Connection closed. Reconnect to retrieve your groups.');
          }
        }catch{if(active())this.fail('Could not finish linking. Check the phone and reconnect.')}
      });
    }catch(error){
      if(generation===this.generation)this.fail(error instanceof HttpError?error.message:'Could not start the linked device.');
      throw conflict(this.error||'Link cancelled.');
    }
  }
  fail(message){
    this.phase='failed';this.error=message;this.qr=null;this.clear();
    const socket=this.socket;this.socket=null;void Promise.resolve(socket?.end()).catch(()=>{});
  }
  clear(){this.groups.clear();this.selected.clear();this.messages=[]}
  async refresh(){
    const socket=this.socket;
    if(this.phase!=='online'||!socket)throw conflict('Connect WhatsApp first.');
    const groups=await socket.groupFetchAllParticipating();
    if(socket!==this.socket)return;
    this.groups=new Map(Object.entries(groups).filter(([id])=>group(id)).map(([id,g])=>[id,clean(g.subject,100)||id]));
    for(const id of this.selected)if(!this.groups.has(id))this.select(id,false);
    this.retried=false;
  }
  select(id,on){
    if(on===true && this.groups.has(id) && this.phase==='online')this.selected.add(id);
    else if(on===false){this.selected.delete(id);this.messages=this.messages.filter(m=>m.group!==id)}
    else throw conflict('Select a group from the connected account.');
  }
  receive(message){
    const {key={},message:body}=message;
    if(!this.selected.has(key.remoteJid)||!key.id||this.phase!=='online')return;
    const text=clean(body?.conversation||body?.extendedTextMessage?.text,4000);
    if(!text || this.messages.some(m=>m.group===key.remoteJid && m.ref===key.id))return;
    const me=this.socket?.user;
    const mine=body?.extendedTextMessage?.contextInfo?.mentionedJid?.some(jid=>
      [me?.id,me?.lid].filter(Boolean).some(id=>id.replace(/:\d+@/,'@')===jid));
    this.messages.push({id:randomUUID(),ref:key.id,group:key.remoteJid,name:key.fromMe?'You':clean(message.pushName,80)||'Member',
      text,assigned:!key.fromMe && (!!mine||/\b(?:please|could you|can you|assigned to|todo|action required)\b/i.test(text)),time:Date.now()});
    if(this.messages.length>100)this.messages.shift();
  }
  async draft(id){
    const message=this.messages.find(m=>m.id===id);
    if(!message || !this.selected.has(message.group))throw conflict('This message is no longer available.');
    const text=await this.reply(message.text);
    if(!this.messages.includes(message))throw conflict('Group removed.');
    return {text:clean(text,4000)};
  }
  async send(groupId,text){
    const socket=this.socket,name=this.groups.get(groupId);
    const allowed=()=>this.phase==='online'&&socket&&this.socket===socket&&this.groups.get(groupId)===name&&name&&this.selected.has(groupId);
    if(!allowed())throw conflict('Enable this group first.');
    if(typeof text!=='string'||!text.trim()||text.length>4000)throw new HttpError(400,'Enter a message of 1–4,000 characters.');
    if(this.sending)throw conflict('Another send is pending.');
    this.sending=true;
    try{
      text=clean(text,4000);
      if(!text || !await this.approve?.(name,groupId,text))throw new HttpError(403,'Send cancelled.');
      if(!allowed())throw conflict('The group or connection changed.');
      const result=await socket.sendMessage(groupId,{text});
      if(!result?.key?.id)throw conflict('Delivery is uncertain. Check your phone before retrying.');
      if(allowed())this.receive({key:{id:result.key.id,remoteJid:groupId,fromMe:true},message:{conversation:text}});
    }finally{this.sending=false}
  }
  async disconnect(forget=true){
    this.generation++; this.phase='closing';this.qr=null;this.error=null;this.clear();
    const socket=this.socket,state=this.state;
    this.socket=null;this.state=null;
    if(forget&&socket)await Promise.race([socket.logout().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,3000).unref())]);
    await Promise.resolve(socket?.end()).catch(()=>{});
    await state?.close();
    if(forget)await deleteSecret(this.dir,secret);
    this.phase='offline';this.retried=false;
  }
}
