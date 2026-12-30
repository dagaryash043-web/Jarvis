import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {desktopShell} from './desktop-shell.js';

const createRecentFolders=createRequire(import.meta.url)('../recent-folders.cjs');

async function fixture(t,options={}){
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-recent-')));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:6}));
  const f={tmp,file:path.join(tmp,'recent-folders.json'),settings:{},attached:[],
    folder:async name=>{const dir=path.join(tmp,name);await fs.mkdir(dir,{recursive:true});return dir}};
  f.recent=createRecentFolders({file:f.file,settings:()=>f.settings,attach:async dir=>{f.attached.push(dir);return options.attach?.(dir)||{id:'grant-'+f.attached.length,name:path.basename(dir),path:dir}}});
  return f;
}

test('the last eight folders are kept once each, newest first, and survive a restart',async t=>{
  const f=await fixture(t);
  for(let i=0;i<10;i++)await f.recent.remember({path:await f.folder('p'+i)});
  await f.recent.remember({path:path.join(f.tmp,'p5')});
  const names=['p5','p9','p8','p7','p6','p4','p3','p2'];
  const list=await f.recent.list();
  assert.deepEqual(list.map(x=>x.name),names);
  assert.ok(list.every(x=>x.available));
  const next=createRecentFolders({file:f.file,settings:()=>({}),attach:()=>assert.fail('Listing opens nothing')});
  assert.deepEqual(await next.list(),list);
  // Two changes at once do not lose each other.
  await Promise.all([f.recent.remove(list[0].id),f.recent.remove(list[1].id)]);
  assert.deepEqual((await f.recent.list()).map(x=>x.name),names.slice(2));
  // A damaged file is an empty list, not a crash.
  for(const text of ['{','null','{"folders":[1,{"id":"x","path":"relative"},{"path":"C:/x"}]}']){
    await fs.writeFile(f.file,text);
    assert.deepEqual(await f.recent.list(),[]);
  }
});

test('only an ID from the list opens a folder, and only while it leads to the same place',async t=>{
  const f=await fixture(t), dir=await f.folder('shop'), other=await f.folder('other');
  await f.recent.remember({path:dir});
  const [{id}]=await f.recent.list();
  for(const bad of [dir,other,'../other','0'])assert.match((await f.recent.open(bad)).error,/no longer in the list/);
  assert.deepEqual(f.attached,[]);
  const folder=await f.recent.open(id);
  assert.equal(folder.path,dir);
  await fs.rename(dir,dir+'-moved');
  const [gone]=await f.recent.list();
  assert.deepEqual([gone.name,gone.available],['shop',false]);
  assert.match((await f.recent.open(id)).error,/not available/);
  // Somebody replaced the folder by a link to another one.
  await fs.symlink(other,dir,'junction');
  assert.match((await f.recent.open(id)).error,/another place/);
  assert.equal(f.attached.length,1);
  await f.recent.remove(id);
  assert.deepEqual(await f.recent.list(),[]);
  assert.deepEqual(await fs.readdir(other),[],'Removing an entry leaves the files alone');
});

test('the last folder opens at start only when that is on, it was not disconnected and none is picked',async t=>{
  const f=await fixture(t);
  await f.recent.remember({path:await f.folder('shop')});
  assert.equal(await f.recent.restore(()=>true),null);
  f.settings.reopenFolder=true;
  assert.equal(await f.recent.restore(()=>false),null);
  assert.equal((await f.recent.restore(()=>true)).name,'shop');
  await f.recent.closed();
  assert.equal(await f.recent.restore(()=>true),null);
  assert.equal((await f.recent.list()).length,1);
  assert.equal(f.attached.length,1);
});

test('the desktop program checks a recent folder again and never restores command trust',{timeout:60000},async t=>{
  const shell=await desktopShell(t);
  const dir=await fs.realpath(shell.tmp).then(root=>path.join(root,'shop'));
  await fs.mkdir(dir);
  const call=(...args)=>shell.invoke('jarvis:folder',...args);
  await shell.tell('set',{picked:dir});
  const first=await call('choose');
  assert.equal(first.path,dir);
  const [{id}]=await call('recent');
  for(const as of ['frame','other','site'])for(const args of [['recent'],['reopen',id],['forget',id],['restore']])
    await assert.rejects(shell.invokeAs(as,'jarvis:folder',...args),/from the Jarvis window/);
  await assert.rejects(call('reopen',{path:dir}),/Unknown folder action/);
  assert.match((await call('reopen',dir)).error,/no longer in the list/);
  const again=await call('reopen',id);
  assert.notEqual(again.id,first.id,'A new grant, so approvals for the old one are void');
  assert.deepEqual(Object.keys(again).sort(),['id','name','path','previewScope']);
  // Off by default, also after a reload, which disconnects the folder.
  await shell.tell('reload');
  assert.equal(await call('restore'),null);
  await fetch(shell.url+'/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{"reopenFolder":true}'});
  const restored=await call('restore');
  assert.equal(restored.path,dir);
  assert.equal(await call('restore'),null,'It never replaces an open folder');
  await call('detach',restored.id);
  assert.equal(await call('restore'),null);
  // The same safety rules as for the picker apply to an edited list.
  const file=path.join(shell.dataDir,'recent-folders.json');
  await fs.writeFile(file,JSON.stringify({folders:[{id:'home',path:os.homedir()},{id:'data',path:await fs.realpath(shell.dataDir)}]}));
  for(const bad of ['home','data'])assert.match((await call('reopen',bad)).error,/outside system folders/);
});

test('the Folder panel shows recent folders, opens and removes them by ID and marks missing ones',{timeout:60000},async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-recent-ui-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:6})});
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:760}}), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    let folders=[{id:'1',name:'shop',path:'D:\\code\\'+'very-long-'.repeat(12)+'\\shop',available:true},{id:'2',name:'<b>old</b>',path:'E:\\old',available:false}];
    window.calls=[];
    window.jarvisDesktop={onSchedule(){},latestEdit:async()=>null,chooseFolder:async()=>null,detachFolder:async()=>{},restoreFolder:async()=>null,
      recentFolders:async()=>folders,
      openRecentFolder:async(...args)=>{window.calls.push(['open',...args]);const f=folders.find(x=>x.id===args[0]);return {id:'grant',name:f.name,path:f.path,previewScope:'s'}},
      forgetFolder:async(...args)=>{window.calls.push(['forget',...args]);folders=folders.filter(x=>x.id!==args[0])}};
  });
  await page.goto(server.url);
  await page.fill('#prompt','/folder');
  await page.press('#prompt','Enter');
  const rows=page.locator('.recent-folder');
  await rows.nth(1).waitFor();
  assert.match(await rows.nth(1).innerText(),/<b>old<\/b>\s+Not available · E:\\old/);
  assert.equal(await rows.nth(1).locator('.recent-folder-open').isDisabled(),true);
  assert.ok(await page.evaluate(()=>{const d=document.querySelector('#folder-dialog');return d.scrollWidth<=d.clientWidth+1}),'No sideways scrolling on a narrow screen');
  await page.getByRole('button',{name:'Remove <b>old</b> from recent folders'}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.recent-folder').length===1);
  assert.ok(await page.evaluate(()=>document.activeElement.classList.contains('recent-folder-open')));
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#folder-path').textContent.endsWith('shop'));
  // The open folder needs no second entry.
  await page.waitForFunction(()=>document.querySelector('#recent-folders').hidden);
  assert.equal(await page.locator('#command-trust').isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>window.calls),[['forget','2'],['open','1']]);
  assert.deepEqual(errors,[]);
});
