import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {LocalModels} from '../server/local-models.js';

const require=createRequire(import.meta.url);
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const createBackground=require('../background.cjs');

function fakes(options={}){
  const log=[], app=Object.assign(new EventEmitter(),{quit:()=>log.push('quit')});
  const settings={keepRunning:'ask',releaseGpu:true,...options.settings};
  let answer=options.answer??0, idle=false;
  class Window extends EventEmitter{
    shown=true;isDestroyed(){return false}isVisible(){return this.shown}isMinimized(){return false}
    hide(){this.shown=false;log.push('hide')}show(){this.shown=true;log.push('show')}focus(){}
    // Electron asks listeners first and closes only when nobody objects.
    tryClose(){let stopped=false;this.emit('close',{preventDefault(){stopped=true}});return !stopped}
  }
  class Tray extends EventEmitter{constructor(){super();if(options.noTray)throw Error('No tray');log.push('tray')}setToolTip(){}setContextMenu(){}popUpContextMenu(menu){log.push(menu)}}
  const background=createBackground({app,Tray,Menu:{buildFromTemplate:items=>items},nativeImage:{createFromPath:()=>({resize:()=>'icon'})},
    Notification:Object.assign(class extends EventEmitter{constructor({title}){super();this.title=title}show(){log.push('note '+this.title)}},{isSupported:()=>true}),
    dialog:{showMessageBox:async()=>{log.push('ask');return {response:answer}}},icon:'x',settings:()=>settings,
    saveSettings:async patch=>{Object.assign(settings,patch);log.push('save '+patch.keepRunning)},summary:()=>'1 schedule',stopWork:()=>log.push('stop work'),
    models:{idle:()=>idle,unload:async()=>log.push('unload'),reload:()=>log.push('reload')},openWindow:()=>log.push('open window'),checkMs:15,...options.extra});
  const window=new Window();
  if(!options.hidden)background.attach(window);
  return {background,window,log,settings,app,setIdle:value=>{idle=value},setAnswer:value=>{answer=value}};
}

test('the first close asks once, remembers the choice and cancel keeps the window',async()=>{
  const a=fakes({answer:2});
  assert.equal(a.window.tryClose(),false);
  await delay(5);
  assert.deepEqual(a.log,['ask']);
  a.setAnswer(0);
  a.window.tryClose();
  await delay(5);
  assert.deepEqual(a.log.slice(1),['ask','save on','tray','hide','note Jarvis is still running']);
  a.background.show();
  assert.equal(a.window.tryClose(),false);
  assert.deepEqual(a.log.slice(-2),['show','hide']);
  const b=fakes({answer:1});
  b.window.tryClose();
  await delay(5);
  assert.deepEqual(b.log,['ask','save off','quit']);
  assert.equal(b.settings.keepRunning,'off');
});

test('quitting, Windows sign-out and the quit setting always close, and no tray means no hidden window',async()=>{
  const off=fakes({settings:{keepRunning:'off'}});
  assert.equal(off.window.tryClose(),true);
  const out=fakes({settings:{keepRunning:'on'}});
  out.window.emit('session-end');
  assert.equal(out.window.tryClose(),true);
  const quit=fakes({settings:{keepRunning:'on'}});
  quit.app.emit('before-quit');
  assert.equal(quit.window.tryClose(),true);
  const none=fakes({settings:{keepRunning:'on'},noTray:true});
  none.window.tryClose();
  assert.deepEqual(none.log,['quit']);
});

test('an idle model leaves the GPU only while hidden and returns with the window',async()=>{
  const a=fakes({settings:{keepRunning:'on'}});
  a.setIdle(true);
  await a.background.checkIdle();
  assert.ok(!a.log.includes('unload'));
  a.window.tryClose();
  await delay(50);
  assert.equal(a.log.filter(x=>x==='unload').length,1);
  // A phone chat loaded it again. It goes idle once more.
  a.background.modelUsed();
  await delay(50);
  assert.equal(a.log.filter(x=>x==='unload').length,2);
  a.background.show();
  assert.ok(a.log.includes('reload'));
  const kept=fakes({settings:{keepRunning:'on',releaseGpu:false}});
  kept.setIdle(true);
  kept.window.tryClose();
  await delay(40);
  assert.ok(!kept.log.includes('unload'));
  kept.background.show();
});

test('a start at sign-in stays in the tray only with permission and opens on request',()=>{
  const denied=fakes({hidden:true});
  assert.equal(denied.background.startHidden(),false);
  const a=fakes({hidden:true,settings:{keepRunning:'on'}});
  assert.equal(a.background.startHidden(),true);
  a.background.show();
  assert.deepEqual(a.log,['tray','open window','reload']);
});

test('local models report idle time and free themselves between requests',async()=>{
  const models=new LocalModels({dataDir:os.tmpdir()});
  const gone=[];
  const record={model:{dispose:async()=>gone.push('model')},context:{dispose:async()=>gone.push('context')}};
  assert.equal(models.idle(0),false);
  models.loaded.set('a',record);
  const gate=Promise.withResolvers();
  const running=models.enqueue(()=>gate.promise);
  assert.equal(models.idle(0),false);
  const unloading=models.unload();
  await delay(10);
  assert.deepEqual(gone,[],'Never unload during a reply');
  gate.resolve();
  await running;await unloading;
  assert.deepEqual(gone,['context','model']);
  assert.equal(models.loaded.size,0);
  assert.equal(models.loadState.phase,'idle');
  models.loaded.set('a',record);
  await delay(20);
  assert.equal(models.idle(10),true);
  assert.equal(models.idle(60000),false);
});

test('electron: closing the window keeps the server working, starting again reopens it and quit ends it',{timeout:90000},async t=>{
  const {_electron:electron}=await import('playwright');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-tray-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:200}));
  const env={...process.env,JARVIS_PORT:'0',JARVIS_SILENT:'1',JARVIS_DATA_DIR:path.join(root,'data'),JARVIS_MODELS_DIRS:root};
  delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:require('electron'),cwd:ROOT,env,args:['.','--user-data-dir='+path.join(root,'profile')]});
  let exited=false;
  app.on('close',()=>{exited=true});
  t.after(()=>{if(!exited)return app.close()});
  // Never register a real sign-in item from a test.
  await app.evaluate(({app:main})=>{let on=false;main.setLoginItemSettings=v=>{globalThis.loginItem=v;on=v.openAtLogin};main.getLoginItemSettings=()=>({openAtLogin:on})});
  const page=await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const url=new URL(page.url()).origin;
  await page.locator('.settings-button').click();
  await page.locator('#tab-background').click();
  await page.locator('#background-login-row').waitFor();
  assert.equal(await page.inputValue('#background-close'),'ask');
  await page.click('#background-login');
  await page.waitForFunction(()=>document.querySelector('#background-close').value==='on');
  const item=await app.evaluate(()=>globalThis.loginItem);
  assert.equal(item.openAtLogin,true);
  assert.equal(item.args.at(-1),'--hidden');
  const settings=async()=>(await fetch(url+'/api/settings')).json();
  assert.equal((await settings()).keepRunning,'on');
  const visible=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>w.isVisible()));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await delay(400);
  assert.equal(exited,false);
  assert.deepEqual(await visible(),[false]);
  assert.equal((await fetch(url+'/api/settings')).status,200);
  await app.evaluate(({app:main})=>main.emit('second-instance'));
  await delay(200);
  assert.deepEqual(await visible(),[true]);
  await page.selectOption('#background-close','off');
  for(let i=0;i<40&&(await settings()).keepRunning!=='off';i++)await delay(50);
  await app.evaluate(({BrowserWindow})=>{setTimeout(()=>BrowserWindow.getAllWindows()[0].close(),50)});
  for(let i=0;i<100&&!exited;i++)await delay(100);
  assert.equal(exited,true);
  await assert.rejects(fetch(url+'/api/settings'));
});

test('electron: a reply keeps the PC awake, a notice opens its chat and a recent folder opens again without trust',{timeout:90000},async t=>{
  const {_electron:electron}=await import('playwright');
  const http=await import('node:http');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-notice-'))), folder=path.join(root,'shop');
  fs.mkdirSync(folder);
  // A model server that lists a model and then never finishes its answer.
  const models=http.createServer((req,res)=>{
    if(req.method==='GET')return res.end('{"data":[{"id":"slow"}]}');
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: {"choices":[{"delta":{"content":"Thinking"}}]}\n\n');
  });
  await new Promise(resolve=>models.listen(0,'127.0.0.1',resolve));
  let app;
  // The window has files in this folder, so it closes first.
  t.after(async()=>{await app?.close();models.closeAllConnections();models.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:200})});
  const env={...process.env,JARVIS_PORT:'0',JARVIS_SILENT:'1',JARVIS_DATA_DIR:path.join(root,'data'),JARVIS_MODELS_DIRS:root};
  delete env.ELECTRON_RUN_AS_NODE;
  app=await electron.launch({executablePath:require('electron'),cwd:ROOT,env,args:['.','--user-data-dir='+path.join(root,'profile')]});
  await app.evaluate(({powerSaveBlocker,dialog},dir)=>{
    globalThis.awake=[];
    const {start,stop}=powerSaveBlocker;
    powerSaveBlocker.start=kind=>{const id=start.call(powerSaveBlocker,kind);globalThis.awake.push([kind,powerSaveBlocker.isStarted(id)]);return id};
    powerSaveBlocker.stop=id=>{stop.call(powerSaveBlocker,id);globalThis.awake.push(['released',powerSaveBlocker.isStarted(id)])};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});
  },folder);
  const page=await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const url=new URL(page.url()).origin;
  const send=async(route,method,body)=>(await fetch(url+'/api/'+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).json();
  await send('settings','PUT',{keepRunning:'off',baseUrl:'http://127.0.0.1:'+models.address().port+'/v1',model:'slow'});
  const other=await send('chats','POST',{title:'Opened by a notice'});
  await page.reload();
  const awake=async state=>{for(let i=0;i<120;i++){const last=(await app.evaluate(()=>globalThis.awake)).at(-1);if(last?.[0]===state)return last;await delay(100)}assert.fail('No change to '+state)};
  await page.fill('#prompt','Hello there');
  await page.press('#prompt','Enter');
  await page.getByText('Thinking',{exact:true}).waitFor();
  assert.deepEqual(await awake('prevent-app-suspension'),['prevent-app-suspension',true]);
  await page.locator('#send-button').click();
  assert.deepEqual(await awake('released'),['released',false]);
  await app.evaluate(({BrowserWindow},id)=>BrowserWindow.getAllWindows()[0].webContents.send('jarvis:open',{kind:'chat',id,assistant:false}),other.id);
  await page.getByText('Thinking',{exact:true}).waitFor({state:'hidden'});
  // Choose the folder once, reload, then open it from the list.
  await page.locator('#composer .choice-folder').evaluate(node=>node.click());
  await page.locator('#folder-dialog [data-action="choose-folder"]').click();
  await page.waitForFunction(()=>document.querySelector('#folder-path').textContent.endsWith('shop'));
  await page.reload();
  await page.locator('#composer .choice-folder').evaluate(node=>node.click());
  assert.equal(await page.locator('#folder-path').innerText(),'No folder selected');
  await page.locator('.recent-folder-open').click();
  await page.waitForFunction(()=>document.querySelector('#folder-path').textContent.endsWith('shop'));
  assert.equal(await page.locator('#command-trust').isVisible(),false);
});
