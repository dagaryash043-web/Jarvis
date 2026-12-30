// Tests the finished app on a simulated Android phone against a separate copy
// of Jarvis with made-up data. Needs no packages.
//
//   node android/test/phone-test.mjs --work <empty or earlier work folder>
//
// Add --pc-only to check just the PC side in a few seconds, without a phone.
//
// The app under test is android/build/jarvis.apk exactly as it is released. It
// only accepts https and Tailscale addresses, so the simulated phone gets a
// real-looking Tailscale number, 100.64.0.9, whose traffic it passes on to this
// PC. Port 3214 leads to Jarvis itself, as with a direct Tailscale address.
// Port 8443 leads to an https front, as with "tailscale serve". Its certificate
// is made for this run and trusted by this simulated phone only.
import {execFile,spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const android=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'), project=path.dirname(android);
const option=(name,fallback)=>{const i=process.argv.indexOf('--'+name);return i===-1?fallback:process.argv[i+1]};
const pcOnly=process.argv.includes('--pc-only');
if(!option('work'))throw Error('Add --work and a folder for the simulated phone (about 12 GB)');
const work=path.resolve(option('work')), sdk=path.join(work,'sdk'), home=path.join(work,'home'), shots=path.resolve(option('shots',path.join(work,'screens')));
const apk=path.join(android,'build','jarvis.apk'), PORT=Number(option('port',5584)), serial='emulator-'+PORT, APP='app.jarvis.phone', IP='100.64.0.9';
const word=()=>'w'+randomBytes(5).toString('hex');
const run=async(file,args,options={})=>(await promisify(execFile)(file,args,{maxBuffer:64*1024*1024,windowsHide:true,...options})).stdout;
const texts=Object.fromEntries([...(await fs.readFile(path.join(android,'res/values/strings.xml'),'utf8')).matchAll(/<string name="(\w+)">([\s\S]*?)<\/string>/g)].map(m=>[m[1],m[2]]));

// ---------------------------------------------------------------- simulated phone
const env={...process.env,ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk,ANDROID_SDK_HOME:home,ANDROID_USER_HOME:path.join(home,'.android'),ANDROID_EMULATOR_HOME:path.join(home,'.android'),
  ANDROID_AVD_HOME:path.join(work,'avd'),USERPROFILE:home,HOME:home,ANDROID_ADB_SERVER_PORT:'5139'};
const adbFile=path.join(sdk,'platform-tools',process.platform==='win32'?'adb.exe':'adb');
const adb=(args,options)=>run(adbFile,['-s',serial,...args],{env,timeout:120000,...options});
const sh=(command,options)=>adb(['shell',command],options);
let phone, phoneLog='';

async function prepare(){
  const downloads=path.join(android,'downloads'), tar=process.platform==='win32'?path.join(process.env.SystemRoot,'System32','tar.exe'):'tar';
  const exists=file=>fs.access(file).then(()=>true,()=>false);
  // Each part goes to a temporary name first, so an interrupted run starts over.
  for(const [zip,dir] of [['emulator-windows_x64-16970787.zip','emulator'],['platform-tools_r37.0.3-win.zip','platform-tools'],['x86_64-36_r07.zip','system-images/android-36/google_apis/x86_64']]){
    const target=path.join(sdk,dir);
    if(await exists(target))continue;
    console.log('Unpacking',zip);
    await fs.rm(target+'.part',{recursive:true,force:true});
    await fs.mkdir(target+'.part',{recursive:true});
    await run(tar,['-xf',path.join(downloads,zip),'-C',target+'.part','--strip-components','1']);
    await fs.rename(target+'.part',target);
  }
  for(const dir of [path.join(sdk,'platforms'),path.join(home,'.android'),path.join(work,'avd'),shots])await fs.mkdir(dir,{recursive:true});
  const avd=path.join(work,'avd','jarvis.avd');
  await fs.rm(avd,{recursive:true,force:true});
  await fs.mkdir(avd,{recursive:true});
  await fs.writeFile(path.join(work,'avd','jarvis.ini'),['avd.ini.encoding=UTF-8','path='+avd,'target=android-36',''].join('\n'));
  await fs.writeFile(path.join(avd,'config.ini'),['AvdId=jarvis','avd.ini.encoding=UTF-8','PlayStore.enabled=false','abi.type=x86_64','disk.dataPartition.size=3G','fastboot.forceColdBoot=yes','hw.accelerometer=yes',
    'hw.audioInput=no','hw.audioOutput=no','hw.camera.back=none','hw.camera.front=none','hw.cpu.arch=x86_64','hw.cpu.ncore=4','hw.gpu.enabled=yes','hw.gpu.mode=swiftshader_indirect','hw.keyboard=yes','hw.lcd.density=420',
    'hw.lcd.height=2400','hw.lcd.width=1080','hw.mainKeys=no','hw.ramSize=2560','image.sysdir.1=system-images/android-36/google_apis/x86_64/','tag.id=google_apis','vm.heapSize=256',''].join('\n'));
}

async function startPhone(){
  if(os.freemem()<4*1024**3)throw Error('Less than 4 GB of memory is free. Close other programs first.');
  await run(adbFile,['start-server'],{env});
  phoneLog='';
  phone=spawn(path.join(sdk,'emulator',process.platform==='win32'?'emulator.exe':'emulator'),['-avd','jarvis','-port',String(PORT),'-no-window','-no-audio','-no-boot-anim','-no-snapshot','-no-metrics','-gpu',option('gpu','swiftshader_indirect')],
    {env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  for(const stream of [phone.stdout,phone.stderr])stream.on('data',d=>{phoneLog=(phoneLog+d).slice(-4000)});
  for(let i=0;;i++){
    if(phone.exitCode!==null)throw Error('The simulated phone stopped:\n'+phoneLog);
    if(i>300)throw Error('The simulated phone did not start in 5 minutes:\n'+phoneLog);
    if((await sh('getprop sys.boot_completed',{timeout:10000}).catch(()=>'')).trim()==='1')break;
    await delay(1000);
  }
  await adb(['root']);
  await adb(['wait-for-device']);
  for(const setting of ['global window_animation_scale 0','global transition_animation_scale 0','global animator_duration_scale 0','system accelerometer_rotation 0','system user_rotation 0','secure show_ime_with_hard_keyboard 0','global stay_on_while_plugged_in 3'])await sh('settings put '+setting);
  await sh('input keyevent 82; wm dismiss-keyguard');
  await adb(['install','-r',apk]);
  if(process.argv.includes('--debug'))await sh('setprop log.tag.Jarvis DEBUG');
}

async function stopPhone(){
  if(!phone)return;
  await adb(['emu','kill'],{timeout:15000}).catch(()=>{});
  for(let i=0;i<20&&phone.exitCode===null;i++)await delay(500);
  // Only the process tree started above.
  if(phone.exitCode===null&&process.platform==='win32')await run(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/T','/F','/PID',String(phone.pid)]).catch(()=>{});
  await run(adbFile,['kill-server'],{env,timeout:15000}).catch(()=>{});
}

// ---------------------------------------------------------------- screen
const plain=text=>text.replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(n)).replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
async function screen(){
  for(let i=0;i<5;i++){
    const xml=await sh('rm -f /data/local/tmp/ui.xml; uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1; cat /data/local/tmp/ui.xml 2>/dev/null',{timeout:40000}).catch(()=>'');
    if(!xml.includes('</hierarchy>')){await delay(500);continue}
    return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([,list])=>{
      const a=Object.fromEntries([...list.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],plain(m[2])]));
      const [x1,y1,x2,y2]=(a.bounds.match(/-?\d+/g)||[0,0,0,0]).map(Number);
      return {text:a.text,desc:a['content-desc'],id:a['resource-id'].split('/').at(-1),cls:a.class,pkg:a.package,enabled:a.enabled==='true',x1,y1,x2,y2};
    }).filter(n=>n.x2>n.x1&&n.y2>n.y1);
  }
  if(phone?.exitCode!==null)throw Error('The simulated phone stopped with code '+phone?.exitCode+':\n'+phoneLog.slice(-1500));
  throw Error('The screen could not be read');
}
const fits=(node,want)=>Object.entries(want).every(([key,value])=>key==='label'?[node.text,node.desc].some(t=>value instanceof RegExp?value.test(t):t===value):value instanceof RegExp?value.test(node[key]):node[key]===value);
async function find(want,seconds=20){
  const end=Date.now()+seconds*1000;
  for(;;){
    const nodes=await screen(), node=nodes.find(n=>fits(n,want));
    if(node)return node;
    if(Date.now()>end)throw Error('Not on the screen: '+Object.entries(want).map(([k,v])=>k+' '+v).join(', ')+'. Visible: '+nodes.map(n=>n.text||n.desc).filter(Boolean).join(' | ').slice(0,500));
    await delay(400);
  }
}
const tap=node=>sh('input tap '+Math.round((node.x1+node.x2)/2)+' '+Math.round((node.y1+node.y2)/2));
const press=async(want,seconds)=>tap(await find(want,seconds));
const type=text=>{assert.match(text,/^[\w ./:?,-]*$/);return sh("input text '"+text.replaceAll(' ','%s')+"'")};
const clear=()=>sh('input keycombination 113 29; input keyevent 67');
let shot=0;
const picture=async name=>fs.writeFile(path.join(shots,String(++shot).padStart(2,'0')+'-'+name+'.png'),await adb(['exec-out','screencap','-p'],{encoding:'buffer'}));
const top=async()=>/(?:topResumedActivity|mResumedActivity|ResumedActivity)[=:].*?\s([\w.]+)\//.exec(await sh('dumpsys activity activities'))?.[1];
const start=(extra='')=>sh('am start -W -n '+APP+'/.MainActivity '+extra);
const stop=()=>sh('am force-stop '+APP);
const turn=async n=>{
  await sh('cmd window user-rotation lock '+n);
  // Android turns the picture a moment later.
  for(let i=0;i<20;i++){await delay(500);if(new RegExp('mCurrentRotation=ROTATION_'+(n?90:0)+'\\b').test(await sh('dumpsys window displays')))break}
  await delay(700);
};

async function connect(address,code){
  await find({label:/^connect$/i});
  const fields=(await screen()).filter(n=>n.cls==='android.widget.EditText').sort((a,b)=>a.y1-b.y1);
  assert.equal(fields.length,2,'Address and code fields');
  for(const [i,value] of [address,code].entries())if(value!==undefined){await tap(fields[i]);await clear();if(value)await type(value)}
  await press({label:/^connect$/i});
  await delay(500);
}
const says=(name,seconds)=>find({text:texts[name]},seconds);
// The message box exists behind the pairing screen too, so look for that first.
const requests=[];
async function onPage(){
  const box=await find({id:'prompt'},40);
  await delay(1200);
  if((await screen()).some(n=>/^Pair this browser$/.test(n.text)))throw Error('The page is not signed in. Last requests: '+requests.slice(-10).join(' | '));
  return box;
}
async function send(text){
  await tap(await onPage());
  await clear();
  await type(text);
  await press({id:'send-button',enabled:true});
}

// ---------------------------------------------------------------- Jarvis
const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'jarvis-phone-test-')), dataDir=path.join(temp,'data');
process.env.JARVIS_MODELS_DIRS=path.join(temp,'models');
const {startServer}=await import(pathToFileURL(path.join(project,'server','index.js')));
const model={type:'gguf',id:'d'.repeat(16)}, heard=[];
let jarvis, jarvisPort=0, clockShift=0, answer='', frontRequests=0;
async function startJarvis(){
  jarvis=await startServer({port:jarvisPort,host:'127.0.0.1',dataDir,allowRemote:true,preloadModel:false,webAuthOptions:{now:()=>Date.now()+clockShift},
    sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})},agent:async()=>{throw Error('No cloud calls')}});
  jarvisPort=jarvis.port;
  jarvis.server.prependListener('request',req=>{if(!/^(?:127|localhost)/.test(req.headers.host||''))requests.push(req.method+' '+req.url.slice(0,40)+' '+(/jarvis_session=/.test(req.headers.cookie||'')?'with key':'no key'))});
  await jarvis.store.updateSettings({activeModel:model,toolPolicy:'ask'});
  jarvis.localModels.resolve=async id=>({id,name:'Synthetic model'});
  jarvis.localModels.streamChat=async opts=>{heard.push(JSON.stringify(opts.messages));opts.onDelta?.(answer);return answer};
}
const stopJarvis=async()=>{const old=jarvis;jarvis=null;await old?.close()};
const newCode=()=>jarvis.agent.webAuth.createPairing().code;
const devices=()=>jarvis.agent.webAuth.listDevices().filter(d=>d.active);
const forget=()=>{for(const d of devices())jarvis.agent.webAuth.revoke(d.id)};
const onPc=async(route,body)=>{const r=await fetch(jarvis.url+'/api/'+route,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body&&JSON.stringify(body)});assert.ok(r.ok,route+' '+r.status);return r.json()};

// An https front like "tailscale serve": it keeps the host name, says that the
// visitor used https, and answers 502 while Jarvis is closed.
async function certificates(){
  const git='C:/Program Files/Git/usr/bin/openssl.exe', openssl=await fs.access(git).then(()=>git,()=>'openssl'), dir=path.join(temp,'tls'), at=name=>path.join(dir,name);
  await fs.mkdir(dir);
  await fs.writeFile(at('ca.cnf'),'[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=Jarvis phone test\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\n');
  await fs.writeFile(at('leaf.cnf'),'[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN='+IP+'\n');
  await fs.writeFile(at('leaf.ext'),'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:'+IP+'\n');
  await run(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','30','-config',at('ca.cnf'),'-keyout',at('ca.key'),'-out',at('ca.pem')]);
  await run(openssl,['req','-new','-newkey','rsa:2048','-nodes','-config',at('leaf.cnf'),'-keyout',at('leaf.key'),'-out',at('leaf.csr')]);
  await run(openssl,['x509','-req','-sha256','-days','30','-in',at('leaf.csr'),'-CA',at('ca.pem'),'-CAkey',at('ca.key'),'-CAcreateserial','-extfile',at('leaf.ext'),'-out',at('leaf.pem')]);
  return {ca:at('ca.pem'),hash:(await run(openssl,['x509','-subject_hash_old','-noout','-in',at('ca.pem')])).trim(),key:await fs.readFile(at('leaf.key')),cert:await fs.readFile(at('leaf.pem'))};
}
const tls=await certificates();
const front=https.createServer({key:tls.key,cert:tls.cert},(req,res)=>{
  frontRequests++;
  const up=http.request({host:'127.0.0.1',port:jarvisPort,method:req.method,path:req.url,headers:{...req.headers,'x-forwarded-proto':'https'}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});
  up.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});
  res.on('close',()=>up.destroy());
  req.pipe(up);
});
await new Promise(resolve=>front.listen(0,'127.0.0.1',resolve));

async function route(){
  for(const [from,to] of [[3214,jarvisPort],[8443,front.address().port]])await sh('iptables -t nat -A OUTPUT -p tcp -d '+IP+' --dport '+from+' -j DNAT --to-destination 10.0.2.2:'+to);
}
// Android keeps its trusted authorities read-only. Put a copy with the test
// authority over them, for apps that start from now on. Gone with the phone.
async function trust(){
  await adb(['push',tls.ca,'/data/local/tmp/'+tls.hash+'.0']);
  // In the view of the first process, then every app started after a restart of
  // the phone's system gets it.
  await fs.writeFile(path.join(temp,'trust.sh'),['set -e','A=/apex/com.android.conscrypt/cacerts','S=/system/etc/security/cacerts','T=/data/local/tmp/authorities','mkdir -p $T','cp $A/* $T/','cp /data/local/tmp/'+tls.hash+'.0 $T/',
    'mount -t tmpfs tmpfs $S','cp $T/* $S/','chown root:root $S/*','chmod 644 $S/*','chcon u:object_r:system_security_cacerts_file:s0 $S $S/*','mount --bind $S $A','ls $A/'+tls.hash+'.0',''].join('\n'));
  await adb(['push',path.join(temp,'trust.sh'),'/data/local/tmp/trust.sh']);
  await sh('nsenter --mount=/proc/1/ns/mnt -- /system/bin/sh /data/local/tmp/trust.sh');
  await sh('stop; sleep 3; start');
  for(let i=0;;i++){
    if(i>150)throw Error('The phone did not come back after its restart');
    await delay(1000);
    if(/package:/.test(await sh('pm path '+APP,{timeout:8000}).catch(()=>''))&&/mResumedActivity|ResumedActivity/.test(await sh('dumpsys activity activities',{timeout:8000}).catch(()=>'')))break;
  }
  await delay(6000);
  await sh('input keyevent 82; wm dismiss-keyguard');
}

// ---------------------------------------------------------------- checks
const results=[];
const until=option('until');
async function check(name,work){
  if(until&&results.some(r=>r.name===until))return;
  const began=Date.now();
  let problem;
  try{await work()}catch(error){problem=String(error.message).slice(0,900)}
  results.push({name,ok:!problem,seconds:Math.round((Date.now()-began)/1000),...(problem&&{problem})});
  console.log(problem?'FAILED':'ok    ',name,'('+results.at(-1).seconds+' s)',problem?'\n       '+problem:'');
  if(problem&&process.argv.includes('--debug'))console.log('       Phone time',(await sh('date')).trim(),'| cookies',(await sh('ls -la /data/data/'+APP+'/app_webview/Default/ | grep -i cook; strings /data/data/'+APP+'/app_webview/Default/Cookies | grep -a -i "jarvis\|100.64" | head -5').catch(e=>e.message)).replace(/\n/g,' / ').slice(0,500),'| log',(await sh('logcat -d -t 1500 | grep -i "cookie\|chromium.*ERR\|D Jarvis" | tail -12').catch(()=>'')).slice(0,1800));
  if(problem)await picture('failed-'+name.toLowerCase().replace(/[^a-z]+/g,'-').slice(0,40)).catch(()=>{});
}
const safe='https://'+IP+':8443', direct='http://'+IP+':3214';
// Every group can run even when an earlier check failed.
async function pairedPage(){
  await turn(0);
  await sh('settings put secure show_ime_with_hard_keyboard 0');
  await stop();await start();
  if(await find({id:'prompt'},15).catch(()=>null))return;
  await connect(direct,newCode());
  await onPage();
}

// Jarvis's page asks for news now and then, which is when the app finds out.
async function locked(){
  if(await says('need_code',30).catch(()=>null))return;
  await send('Hello').catch(()=>{});
  await says('need_code',30);
}

// The same requests that the app makes, sent from this PC.
async function pcSide(){
  const ca=await fs.readFile(tls.ca);
  const ask=(method,url,{cookie,body,trusted=true}={})=>new Promise((resolve,reject)=>{
    const data=body&&JSON.stringify(body);
    const r=https.request({host:'127.0.0.1',port:front.address().port,servername:'',method,path:url,agent:false,...(trusted&&{ca}),checkServerIdentity:(_,cert)=>/100\.64\.0\.9/.test(cert.subjectaltname)?undefined:Error('Wrong name'),
      headers:{Host:IP+':8443',...(cookie&&{Cookie:cookie}),...(data&&{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)})}},res=>{let text='';res.on('data',d=>{text+=d}).on('end',()=>{let json;try{json=JSON.parse(text)}catch{}resolve({status:res.statusCode,json,headers:res.headers})})});
    r.on('error',reject);r.end(data);
  });
  const pair=code=>ask('POST','/api/web/pair',{body:{code,deviceName:'Android · Test'}});
  await check('PC: an unknown certificate is refused',async()=>{await assert.rejects(ask('GET','/api/web/session',{trusted:false}),/certificate|issuer/i);assert.equal(frontRequests,0)});
  await check('PC: Jarvis treats the phone as remote',async()=>{const {status,json}=await ask('GET','/api/web/session');assert.equal(status,200);assert.deepEqual([json.paired,json.remote,json.remoteAccess],[false,true,true]);assert.equal((await ask('GET','/api/agent/memory')).status,401)});
  let cookie;
  await check('PC: codes work once and for ten minutes',async()=>{
    assert.match((await pair('ABCD-2345')).json.error,/invalid or expired/i);
    const old=newCode();clockShift+=11*60*1000;assert.match((await pair(old)).json.error,/invalid or expired/i);
    const code=newCode(), good=await pair(code);assert.equal(good.status,200);cookie=good.headers['set-cookie'].find(c=>c.startsWith('jarvis_session='));assert.match(cookie,/; Secure/);assert.match((await pair(code)).json.error,/invalid or expired|already used/i);
    cookie=cookie.split(';')[0];assert.equal((await ask('GET','/api/web/session',{cookie})).json.paired,true);
  });
  await check('PC: both downloads have content and a name',async()=>{
    const fact='Phone fact '+word()+' äöü €';await onPc('agent/memory',{text:fact});
    assert.ok(JSON.stringify((await ask('GET','/api/agent/memory?export=1',{cookie})).json.export).includes(fact));
    const all=await ask('GET','/api/export',{cookie});assert.match(all.headers['content-disposition'],/filename="jarvis-chats\.json"/);assert.equal(all.json.app,'Jarvis');
  });
  await check('PC: a removed phone is refused at once',async()=>{forget();assert.equal((await ask('GET','/api/agent/memory',{cookie})).status,401);assert.equal((await ask('GET','/api/web/session',{cookie})).json.paired,false)});
  await check('PC: a closed Jarvis gives 502 and comes back on the same port',async()=>{const port=jarvisPort;await stopJarvis();assert.equal((await ask('GET','/api/web/session')).status,502);await startJarvis();assert.equal(jarvisPort,port);assert.equal((await ask('GET','/api/web/session')).status,200)});
}

try{
  await startJarvis();
  if(pcOnly)await pcSide();else{
  await prepare();
  console.log('Starting the simulated phone');
  const booting=Date.now();
  await startPhone();
  await route();
  console.log('Ready after',Math.round((Date.now()-booting)/1000),'s, Android',(await sh('getprop ro.build.version.release')).trim());

  await start();
  await check('The first start asks for the address',async()=>{await find({text:texts.title});await picture('connect');await connect('');await says('bad_address')});
  await check('Unprotected addresses are refused',async()=>{for(const a of ['http://192.168.1.5:3214','http://jarvis.example.com']){await connect('');await says('bad_address');await connect(a);await says('not_private')}await picture('refused')});
  await check('The connection screen fits after turning the phone',async()=>{
    for(const n of [1,0]){await turn(n);const width=n?2400:1080;const f=(await screen()).filter(x=>x.cls==='android.widget.EditText');assert.equal(f.length,2);for(const x of f)assert.ok(x.x1>=0&&x.x2<=width&&x.x2-x.x1>width*.4,'Field from '+x.x1+' to '+x.x2+' of '+width)}
  });
  await check('An unknown certificate stops the connection before anything is sent',async()=>{const before=frontRequests;await connect(safe,'ABCD-2345');await says('not_secure');assert.equal(frontRequests,before)});
  await check('A wrong, an expired and a used code are refused',async()=>{
    await connect(IP,'ABCD-2345');await find({text:/invalid or expired/i});
    const old=newCode();clockShift+=11*60*1000;await connect(undefined,old);await find({text:/invalid or expired/i});
    const used=newCode();jarvis.agent.webAuth.claimPairing(used,'Another device','test');await connect(undefined,used);await find({text:/invalid or expired|already used/i});
    assert.equal(devices().filter(d=>/^Android/.test(d.name)).length,0);
  });
  await check('A new code pairs over a Tailscale number',async()=>{await connect(undefined,newCode());await onPage();assert.equal(devices().filter(d=>/^Android · /.test(d.name)).length,1)});
  await check('Removing the phone in Jarvis locks the open app',async()=>{forget();await locked();assert.ok(!(await screen()).some(n=>n.id==='prompt'))});

  await check('The same phone can be paired again, also after a restart of the app',async()=>{
    await connect(undefined,newCode());await onPage();
    forget();await stop();await start();await says('need_code',30);await connect(undefined,newCode());await onPage();
  });

  await check('A message gets its answer',async()=>{await pairedPage();answer='Answer '+word();const question='Question '+word();await send(question);await find({label:new RegExp(answer)});assert.ok(heard.some(h=>h.includes(question)));await picture('chat')});
  await check('Turning the phone keeps the page and the draft',async()=>{const draft='Draft '+word();await tap(await onPage());await type(draft);try{await turn(1);await find({id:'prompt',text:draft});await picture('landscape')}finally{await turn(0)}await find({id:'prompt',text:draft});await tap(await onPage());await clear()});
  await check('The keyboard does not cover the message box',async()=>{
    await pairedPage();
    await sh('settings put secure show_ime_with_hard_keyboard 1');
    await tap(await onPage());await delay(2500);
    assert.match(await sh('dumpsys input_method'),/mInputShown=true/);
    const box=await onPage();assert.ok(box.y2<2400*.72,'Message box ends at '+box.y2);await picture('keyboard');
    await sh('input keyevent 111; settings put secure show_ime_with_hard_keyboard 0');
  });
  await check('Links to other sites leave the app',async()=>{await pairedPage();const label='Site '+word();answer='['+label+'](https://jarvis-phone-test.invalid/)';await send('Give me a link');await press({label});await delay(3000);assert.notEqual(await top(),APP);await start();await onPage()});
  await check('Back leaves the app and returning keeps the page',async()=>{
    await pairedPage();const draft='Draft '+word();await tap(await onPage());await type(draft);await sh('input keyevent 4');await delay(1500);
    if(await top()===APP){await sh('input keyevent 4');await delay(1500)}
    assert.notEqual(await top(),APP);await start();await find({id:'prompt',text:draft});await tap(await onPage());await clear();
  });
  await check('Change PC opens the connection screen and back returns',async()=>{await pairedPage();await start('-a '+APP+'.CHANGE');await find({text:texts.title});await sh('input keyevent 4');await onPage()});
  await check('A file from the phone reaches Jarvis',async()=>{
    await pairedPage();const secret=word(), name='note-'+word()+'.txt', file=path.join(temp,name);
    await fs.writeFile(file,'The phone says '+secret+'.\n');await adb(['push',file,'/sdcard/Download/'+name]);
    await press({id:'composer-plus'});await press({label:'Attach files'});
    if(!await find({text:name},6).catch(()=>null)){await press({desc:/show roots/i});await press({text:/^downloads?$/i})}
    await press({text:name});await find({label:new RegExp(name.replace('.','\\.'))},25);
    answer='Read '+word();await tap(await onPage());await type('What does the file say?');await press({id:'send-button',enabled:true});await find({label:new RegExp(answer)});
    assert.ok(heard.some(h=>h.includes(secret)),'The text of the file did not arrive');await picture('upload');
  });
  const received=async name=>{for(let i=0;i<30;i++){if((await sh('ls /sdcard/Download')).split(/\s+/).includes(name))return adb(['exec-out','cat','/sdcard/Download/'+name]);await delay(500)}throw Error(name+' did not arrive. Downloads: '+await sh('ls /sdcard/Download'))};
  await check('A file that the page builds is saved unchanged',async()=>{
    await pairedPage();const fact='Phone fact '+word()+' äöü €';await onPc('agent/memory',{text:fact});
    await send('/memory');
    // The button is further down the page.
    for(let i=0;i<14&&!(await screen()).some(n=>n.text==='Export JSON');i++){await sh('input swipe 640 1900 640 900 250');await delay(700)}
    await press({label:'Export JSON'});
    const saved=JSON.parse(await received('jarvis-memories.json'));assert.ok(JSON.stringify(saved).includes(fact));
  });
  await check('A file that Jarvis sends is saved unchanged',async()=>{
    await pairedPage();await send('/export');
    const want=await onPc('export'), saved=JSON.parse(await received('jarvis-chats.json'));
    for(const x of [want,saved])for(const key of Object.keys(x))if(/at$/i.test(key))delete x[key];
    assert.deepEqual(saved,want);
  });
  await check('A restart needs no new code',async()=>{await pairedPage();await sh('input keyevent 3');await delay(1000);await stop();await start();await onPage()});
  await check('A closed Jarvis is explained and works again later',async()=>{
    await pairedPage();await sh('input keyevent 3');await stopJarvis();await stop();await start();await says('no_answer',40);await picture('closed');
    await startJarvis();await press({label:/^connect$/i});await onPage();
  });
  await check('An open page survives a restart of Jarvis',async()=>{await pairedPage();await stopJarvis();await delay(3000);await startJarvis();answer='Back '+word();await send('Are you there?');await find({label:new RegExp(answer)},40)});
  await check('Removing the phone ends the session for good',async()=>{await pairedPage();forget();await locked();await stop();await start();await says('need_code',40)});
  const crash=(await sh('logcat -d -b crash')).split('\n').filter(l=>l.includes(APP));
  // Last, because a phone that trusts a made-up authority needs a restart of
  // its system, after which its web pages lose their cookies.
  await trust();
  await stop();await start('-a '+APP+'.CHANGE');
  await check('A new code pairs over https',async()=>{await connect(safe,newCode());await onPage();await picture('jarvis')});
  await check('The app never crashed',async()=>assert.deepEqual(crash,[]));
  }
}catch(error){
  results.push({name:'Setup',ok:false,problem:String(error.stack||error).slice(0,1500)});
  console.log('FAILED Setup\n',error);
}finally{
  await stopPhone();
  front.closeAllConnections();front.close();
  await stopJarvis().catch(()=>{});
  await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:250}).catch(()=>console.log('Could not remove',temp));
  await fs.rm(path.join(work,'avd'),{recursive:true,force:true,maxRetries:8,retryDelay:500}).catch(()=>console.log('Could not remove the simulated phone'));
}
await fs.mkdir(work,{recursive:true});
await fs.writeFile(path.join(work,pcOnly?'pc-results.json':'phone-results.json'),JSON.stringify(results,null,1)+'\n');
const failed=results.filter(r=>!r.ok);
console.log(failed.length?failed.length+' of '+results.length+' checks failed':'All '+results.length+' checks passed',...(pcOnly?[]:['| screenshots in',shots]));
process.exit(failed.length?1:0);
