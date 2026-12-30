import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {Voice,checkWav} from '../server/voice.js';
import {toWav,speakable,pieces} from '../public/voice.js';
import {startServer} from '../server/index.js';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const wav=(seconds=1)=>Buffer.from(toWav(new Float32Array(16000*seconds).map((_,i)=>Math.sin(i/9)/4)));

test('text for reading aloud leaves out code, links and tables and comes in short pieces',()=>{
  const text=speakable('## Plan\n\n1. **Call** [Ann](https://x.test/a)\n2. See https://y.test/long\n\n| a | b |\n| - | - |\n\n```js\nsecret()\n```\nDone_now.');
  assert.equal(text,'Plan\nCall Ann\nSee link\nCode block.\nDonenow.');
  const long=pieces('One. '+'word '.repeat(120)+'End. Two!');
  assert.ok(long.length>=4&&long.every(p=>p.length<=220));
  assert.equal(long.join(' ').replace(/\s+/g,' '),('One. '+'word '.repeat(120)+'End. Two!').replace(/\s+/g,' '));
  assert.deepEqual(pieces(speakable('')),[]);
});

test('voice input accepts only its own recording format, runs one at a time and leaves no audio behind',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-voicetest-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  assert.equal(checkWav(wav(2)),2);
  const stereo=wav();stereo.writeUInt16LE(2,22);
  for(const bytes of [Buffer.from('nope'),stereo,wav(0.05),Buffer.concat([wav().subarray(0,44),Buffer.alloc(16000*2*601)])])assert.throws(()=>checkWav(bytes),{status:400});
  const runs=[];let active=0,most=0,code=0;
  const spawnImpl=(engine,args)=>{
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
    most=Math.max(most,++active);
    const file=args[args.indexOf('-f')+1];
    runs.push({engine,args,file});
    void fs.stat(file).then(({size})=>{runs.at(-1).size=size;setTimeout(()=>{child.stdout.end(' [BLANK_AUDIO]\n Call the dentist  \n (music) tomorrow.');setTimeout(()=>{active--;child.emit('close',code)},5)},10)});
    return child;
  };
  const voice=new Voice({dataDir:dir,env:{PATH:''},spawnImpl});
  assert.equal((await voice.status()).listen,false);
  await assert.rejects(voice.transcribe(wav()),{status:409});
  await fs.mkdir(path.join(dir,'voice'));
  await fs.writeFile(path.join(dir,'voice',process.platform==='win32'?'whisper-cli.exe':'whisper-cli'),'x');
  await fs.writeFile(path.join(dir,'voice','ggml-tiny.bin'),'x');
  await fs.writeFile(path.join(dir,'voice','ggml-base.bin'),'xx');
  assert.deepEqual([(await voice.status()).listen,(await voice.status()).model],[true,'ggml-base.bin']);
  const results=await Promise.all([voice.transcribe(wav()),voice.transcribe(wav(),{language:'en'})]);
  assert.deepEqual(results.map(r=>r.text),['Call the dentist tomorrow.','Call the dentist tomorrow.']);
  assert.equal(most,1);
  assert.ok(runs[0].size>30000);
  assert.ok(runs[1].args.includes('en'));
  for(const {file} of runs)await assert.rejects(fs.stat(path.dirname(file)));
  assert.throws(()=>voice.transcribe(wav(),{language:'en; del'}),{status:400});
  code=1;
  await assert.rejects(voice.transcribe(wav()),/failed/);
  await assert.rejects(voice.transcribe(wav(),{signal:AbortSignal.abort()}),{name:'AbortError'});
});

test('speaking a message fills the composer, reads the answer aloud and Stop ends it',{timeout:45000},async t=>{
  const {chromium}=await import('playwright');
  const {launchBrowser}=await import('../server/browser.js');
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-voicetest-'));
  const heard=[];
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,voice:{status:async()=>({listen:true,engine:true,model:'ggml-test.bin',folder:'x'}),
    transcribe:async bytes=>{heard.push(checkWav(bytes));return {text:'What is on my list?'}}}});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  await server.store.updateSettings({activeModel:{type:'gguf',id:'a'.repeat(16)}});
  server.localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  server.localModels.streamChat=async opts=>{opts.onDelta('You have **two** items. Call Ann. Buy milk.')};
  const probe=await launchBrowser(), executablePath=chromium.executablePath();
  await probe.close();
  const exists=await fs.stat(executablePath).then(()=>true,()=>false);
  const browser=await chromium.launch({headless:true,...(exists?{}:{channel:'msedge'}),args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    window.said=[];
    const synth={getVoices:()=>[{name:'Local',lang:'en-US',localService:true,default:true},{name:'Online',lang:'en-US',localService:false}],cancel(){window.said.push('[stop]')},
      speak(line){window.said.push(line.voice.name+': '+line.text);if(!window.holdVoice)setTimeout(()=>line.onend(),5)}};
    Object.defineProperty(window,'speechSynthesis',{value:synth});
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text}};
  });
  await page.goto(server.url);
  await page.locator('#voice-typing').click();
  await page.locator('#voice-typing[aria-pressed="true"]').waitFor();
  await page.waitForTimeout(1500);
  await page.locator('#voice-typing').click();
  await page.waitForFunction(()=>document.querySelector('#prompt').value==='What is on my list?');
  assert.ok(heard[0]>0.8&&heard[0]<8,String(heard));
  assert.equal(await page.locator('#send-button').isDisabled(),false);
  await page.press('#prompt','Enter');
  await page.waitForFunction(()=>window.said.filter(x=>x.startsWith('Local')).length===3);
  assert.deepEqual((await page.evaluate(()=>window.said)).filter(x=>x!=='[stop]'),['Local: You have two items.','Local: Call Ann.','Local: Buy milk.']);
  // A typed question stays silent, and one press stops a reading.
  await page.evaluate(()=>{window.said.length=0;window.holdVoice=true});
  await page.fill('#prompt','And typed?');
  await page.press('#prompt','Enter');
  await page.waitForFunction(()=>document.querySelectorAll('.read-aloud').length===2);
  assert.deepEqual(await page.evaluate(()=>window.said),[]);
  await page.locator('.read-aloud').last().click();
  assert.equal(await page.locator('.read-aloud').last().innerText(),'Stop reading');
  await page.locator('.read-aloud').last().click();
  assert.equal(await page.locator('.read-aloud').last().innerText(),'Read aloud');
  assert.equal(await page.evaluate(()=>window.said.at(-1)),'[stop]');
  assert.deepEqual(errors,[]);
});

test('electron: the Jarvis page may use the microphone but never the camera',{timeout:45000},async t=>{
  const {_electron:electron}=await import('playwright');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-voicetest-'));
  const env={...process.env,JARVIS_PORT:'0',JARVIS_SILENT:'1',JARVIS_DATA_DIR:path.join(root,'data'),JARVIS_MODELS_DIRS:root};
  delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:createRequire(import.meta.url)('electron'),cwd:ROOT,env,args:['.','--user-data-dir='+path.join(root,'profile'),'--use-fake-device-for-media-stream']});
  t.after(async()=>{await app.close();await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:200})});
  const page=await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const ask=constraints=>page.evaluate(async c=>{try{const s=await navigator.mediaDevices.getUserMedia(c);const kinds=s.getTracks().map(t=>t.kind);s.getTracks().forEach(t=>t.stop());return kinds.join()}catch(e){return e.name}},constraints);
  assert.equal(await ask({audio:true}),'audio');
  assert.equal(await ask({video:true}),'NotAllowedError');
  assert.equal(await ask({audio:true,video:true}),'NotAllowedError');
});
