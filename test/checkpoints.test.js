import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {ProjectFiles,projectRequest} from '../server/project-files.js';
import {Checkpoints} from '../server/checkpoints.js';
import {holdsCredentials} from '../server/project-names.js';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';

const SECRET='very private 8231';
async function fixture(t,options={}) {
  const top=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-history-')), root=path.join(top,'shop'), dataDir=path.join(top,'data');
  const f={root,dataDir,store:path.join(dataDir,'checkpoints'),open:[]};
  t.after(async()=>{
    for (const projects of f.open) await projects.stopApps();
    await fs.rm(top,{recursive:true,force:true,maxRetries:6});
  });
  f.write=async(name,body)=>{await fs.mkdir(path.dirname(path.join(root,name)),{recursive:true});await fs.writeFile(path.join(root,name),body)};
  f.read=name=>fs.readFile(path.join(root,name),'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error});
  await fs.mkdir(dataDir);
  await f.write('src/a.js','export const a=1;\n');
  await f.write('src/b.js','export const b=1;\n');
  await f.write('logo.png',Buffer.from([137,80,78,71,0,1,2,255]));
  await f.write('.env',SECRET);
  await f.write('secrets.json',SECRET);
  await f.write('server.pem',SECRET);
  await f.write('config/api-keys.yaml',SECRET);
  await f.write('node_modules/x/index.js',SECRET);
  await f.write('dist/app.js',SECRET);
  // Every start stands for a restart of Jarvis with the same data.
  f.start=async(extra={})=>{
    const history=new Checkpoints(dataDir,{...options,...extra}), projects=new ProjectFiles(dataDir,async()=>true,history);
    f.open.push(projects);
    const {id}=await projects.attach(root), folder=projects.session(id);
    const turn=(reads=new Map(),signal=new AbortController().signal)=>{
      const plan=(name,args={},more={})=>projects.plan(folder,'project_'+name,args,{reads,signal,recheck:async()=>{},direct:true,...more});
      const run=async(...args)=>(await plan(...args)).run();
      return {plan,run,patch:changes=>run('patch',{changes_json:JSON.stringify(changes)}),
        node:code=>run('run',{program:'node',args:['-e',code]})};
    };
    return {history,projects,id,folder,turn,states:()=>history.list(folder),restart:async()=>{await projects.stopApps();return f.start(extra)}};
  };
  return f;
}
const edit=(name,find,replacement)=>[{path:name,find,replacement}];
const stored=async dir=>{
  const all=[];
  for (const name of await fs.readdir(dir,{recursive:true}).catch(()=>[])) {
    const file=path.join(dir,name);
    if ((await fs.stat(file)).isFile()) all.push([name,await fs.readFile(file)]);
  }
  return all;
};
const card=result=>result.files?.find(file=>file.folderChanges)?.folderChanges;

test('a program is undone after a restart, with added, changed, deleted and binary files',async t=>{
  const f=await fixture(t);
  let jarvis=await f.start();
  const result=await jarvis.turn().node(`const fs=require('fs');fs.writeFileSync('src/a.js','broken');fs.unlinkSync('src/b.js');fs.unlinkSync('logo.png');fs.mkdirSync('gen/x',{recursive:true});fs.writeFileSync('gen/x/n.js','new')`);
  assert.deepEqual(card(result),{added:['gen/x/n.js'],changed:['src/a.js'],deleted:['logo.png','src/b.js'],counts:{added:1,changed:1,deleted:2}});
  assert.match(result.text,/Files changed while it ran: added gen\/x\/n\.js; changed src\/a\.js; deleted logo\.png, src\/b\.js\./);
  jarvis=await jarvis.restart();
  assert.equal(jarvis.projects.latestEdit(jarvis.id),null);
  const [state]=await jarvis.states();
  assert.equal(state.count,4);
  assert.equal(state.kind,'program');
  const saved=await jarvis.projects.review(jarvis.id);
  assert.equal(saved.files,4);
  assert.match(saved.preview,/-export const a=1;\n(?:.*\n)?\+broken/);
  assert.equal(jarvis.projects.hasReview(jarvis.id,saved.id),true);
  const plan=await jarvis.turn().plan('undo',{},{editId:saved.id});
  assert.equal(plan.action,'project_patch');
  assert.equal(plan.requireConfirm,false);
  assert.match(plan.display.changes,/Remove file added later: gen\/x\/n\.js/);
  await plan.run();
  assert.equal(await f.read('src/a.js'),'export const a=1;\n');
  assert.equal(await f.read('src/b.js'),'export const b=1;\n');
  assert.equal(await f.read('gen/x/n.js'),null);
  assert.deepEqual([...await fs.readFile(path.join(f.root,'logo.png'))],[137,80,78,71,0,1,2,255]);
  // The existing undo takes the restore back in this session.
  await jarvis.turn().run('undo');
  assert.equal(await f.read('src/a.js'),'broken');
  assert.equal(await f.read('logo.png'),null);
  assert.equal(await f.read('gen/x/n.js'),'new');
});

test('restoring is undoable after another restart',async t=>{
  const f=await fixture(t);
  let jarvis=await f.start();
  await jarvis.turn().patch(edit('src/a.js','a=1','a=2'));
  jarvis=await jarvis.restart();
  await jarvis.turn().run('undo');
  assert.equal(await f.read('src/a.js'),'export const a=1;\n');
  jarvis=await jarvis.restart();
  // Undo never repeats an edit that is already gone.
  assert.equal(await jarvis.projects.review(jarvis.id),null);
  const [restored]=await jarvis.states();
  assert.equal(restored.kind,'restore');
  await jarvis.turn().run('undo',{history:true},{editId:'saved:'+restored.id+':mine'});
  assert.equal(await f.read('src/a.js'),'export const a=2;\n');
});

test('one state per turn, and steps without changes do not push older states out',async t=>{
  const f=await fixture(t), jarvis=await f.start(), turn=jarvis.turn();
  await turn.patch(edit('src/a.js','a=1','a=2'));
  await turn.patch(edit('src/a.js','a=2','a=3'));
  const result=await turn.node("require('fs').writeFileSync('src/c.js','c')");
  assert.deepEqual(card(result).counts,{added:1,changed:0,deleted:0});
  assert.equal((await jarvis.states()).length,1);
  assert.equal((await jarvis.states())[0].count,2);
  for (let i=0;i<4;i++) assert.equal(card(await jarvis.turn().node('0')),undefined);
  assert.equal((await jarvis.states()).length,2);
});

test('files changed outside of Jarvis are kept, or shown by name and asked about',async t=>{
  const f=await fixture(t);
  let jarvis=await f.start();
  await jarvis.turn().patch([...edit('src/a.js','a=1','a=2'),...edit('src/b.js','b=1','b=2')]);
  await f.write('src/b.js','my own work');
  await f.write('notes.md','mine');
  // A later turn sees the outside work as part of the folder, not as its own.
  await jarvis.turn().patch(edit('src/a.js','a=2','a=3'));
  jarvis=await jarvis.restart();
  const oldest=(await jarvis.states()).at(-1);
  const changes=await jarvis.history.changes(jarvis.folder,oldest.id);
  assert.deepEqual(changes.files,[{name:'notes.md',kind:'added',outside:true},{name:'src/a.js',kind:'changed',outside:false},{name:'src/b.js',kind:'changed',outside:true}]);
  const all=await jarvis.turn().plan('undo',{},{editId:'saved:'+oldest.id+':all'});
  assert.equal(all.requireConfirm,true);
  assert.match(all.display.changed_outside_jarvis,/^2 files were changed later outside of Jarvis\. .*: notes\.md, src\/b\.js$/);
  await jarvis.turn().run('undo',{},{editId:'saved:'+oldest.id+':mine'});
  assert.equal(await f.read('src/a.js'),'export const a=1;\n');
  assert.equal(await f.read('src/b.js'),'my own work');
  assert.equal(await f.read('notes.md'),'mine');
  const one=await jarvis.turn().plan('undo',{},{editId:'saved:'+oldest.id+':file:src/b.js'});
  assert.equal(one.requireConfirm,true);
  await f.write('src/b.js','edited while the question was open');
  await assert.rejects(one.run(),/changed/);
  assert.equal(await f.read('src/b.js'),'edited while the question was open');
});

test('credentials, dependencies, build output, large files and links are never stored or removed',async t=>{
  const f=await fixture(t,{limits:{file:2000}});
  await f.write('big.txt',SECRET+'x'.repeat(4000));
  await f.write('../outside/private.txt',SECRET);
  await fs.symlink(path.join(f.root,'../outside'),path.join(f.root,'linked'),'junction');
  const jarvis=await f.start();
  await jarvis.turn().node("const fs=require('fs');fs.writeFileSync('big.txt','small now');fs.writeFileSync('src/a.js','x')");
  const [state]=await jarvis.states();
  assert.equal(state.skipped.large,1);
  assert.equal(state.skipped.links,1);
  assert.equal(state.skipped.credentials,3);
  assert.equal(state.skipped.dependencies,1);
  assert.equal(state.skipped.output,1);
  for (const [name,bytes] of await stored(f.store)) assert.equal(bytes.includes(SECRET),false,name);
  // A file that was not covered does not look like one that was added.
  await jarvis.turn().run('undo',{},{editId:'saved:'+state.id+':all'});
  assert.equal(await f.read('big.txt'),'small now');
  assert.equal(await f.read('src/a.js'),'export const a=1;\n');
  for (const name of ['token','db-password.txt','apiKeys.json','id_dsa','prod.env','client.p12','service_account.json']) assert.equal(holdsCredentials(name),true,name);
  for (const name of ['tokenizer.json','keyboard.js','password-form.tsx','README.md']) assert.equal(holdsCredentials(name),false,name);
});

test('unchanged contents are stored once and cleaning keeps the limits',async t=>{
  const f=await fixture(t,{limits:{states:3}}), jarvis=await f.start();
  await f.write('large.txt','L'.repeat(200000));
  for (let i=0;i<6;i++) await jarvis.turn().patch(edit('src/a.js','a='+(i+1),'a='+(i+2)));
  const size=(await jarvis.history.size()).bytes;
  assert.ok(size<260000,'stored once, but '+size);
  await jarvis.history.prune();
  const states=await jarvis.states();
  assert.equal(states.length,3);
  await jarvis.turn().run('undo',{},{editId:'saved:'+states.at(-1).id+':all'});
  assert.equal(await f.read('src/a.js'),'export const a=4;\n');
  // Too old, then too large.
  const [id]=await fs.readdir(f.store), old=path.join(f.store,id,states.at(-1).id+'.json');
  const later=await jarvis.restart();
  await later.projects.stopApps();
  await fs.writeFile(old,JSON.stringify({...JSON.parse(await fs.readFile(old,'utf8')),time:Date.now()-15*864e5}));
  const aged=await f.start();
  await aged.history.prune();
  assert.equal((await aged.states()).some(state=>state.id===states.at(-1).id),false);
  await aged.projects.stopApps();
  const small=await f.start({limits:{total:1000}});
  await small.history.prune();
  assert.deepEqual(await small.history.size(),{bytes:0,states:0,folders:0});
});

test('damaged entries and leftovers of a crash are ignored and cleaned',async t=>{
  const f=await fixture(t,{crashMs:0});
  let jarvis=await f.start();
  await jarvis.turn().patch(edit('src/a.js','a=1','a=2'));
  await jarvis.turn().patch(edit('src/b.js','b=1','b=2'));
  const [newest,oldest]=await jarvis.states(), dir=path.join(f.store,(await fs.readdir(f.store))[0]);
  await jarvis.projects.stopApps();
  await fs.writeFile(path.join(dir,newest.id+'.json'),'{"v":1,');
  const stray='00000000-0000-4000-8000-000000000000';
  await fs.writeFile(path.join(dir,stray+'.pack.tmp'),'half');
  await fs.writeFile(path.join(dir,stray+'.pack'),'half');
  jarvis=await f.start();
  assert.deepEqual((await jarvis.states()).map(state=>state.id),[oldest.id]);
  await new Promise(resolve=>setTimeout(resolve,20));
  await jarvis.history.prune();
  const left=await fs.readdir(dir);
  assert.equal(left.some(name=>name.startsWith(stray) || name.startsWith(newest.id)),false);
  // Contents that no longer match their SHA-256 are refused, not written.
  await jarvis.projects.stopApps();
  const pack=path.join(dir,left.find(name=>name.endsWith('.pack'))), bytes=await fs.readFile(pack);
  bytes.fill(0,0,200);
  await fs.writeFile(pack,bytes);
  jarvis=await f.start();
  await assert.rejects(jarvis.turn().run('undo',{},{editId:'saved:'+oldest.id+':mine'}),/damaged|missing/);
  assert.equal(await f.read('src/a.js'),'export const a=2;\n');
});

test('a slow folder does not hold a program back, and the result says it is not covered',async t=>{
  const f=await fixture(t,{limitMs:0}), jarvis=await f.start();
  const started=Date.now(), result=await jarvis.turn().node("require('fs').writeFileSync('src/a.js','x')");
  assert.equal(result.failed,false);
  assert.ok(Date.now()-started<4000);
  assert.match(card(result).note,/^This step is not covered by History\. It took too long to read the folder\. Jarvis tries again at the next step\.$/);
  assert.deepEqual(await jarvis.states(),[]);
  assert.match(card(await jarvis.turn().patch(edit('src/b.js','b=1','b=2'))).note,/not covered/);
});

test('background programs tell what they changed when they end, and Stop leaves a trace',async t=>{
  const f=await fixture(t), jarvis=await f.start(), turn=jarvis.turn();
  await f.write('later.cjs',"setTimeout(()=>require('fs').writeFileSync('src/made.js','x'),2500)");
  const started=await turn.run('shell',{command:'node later.cjs',background:true});
  assert.equal(card(started),undefined);
  const job=jarvis.projects.jobs.get(1);
  await job.done;
  assert.deepEqual(card(await turn.run('jobs',{action:'read',job:1})).added,['src/made.js']);
  const stop=new AbortController(), stopped=jarvis.turn(new Map(),stop.signal);
  const running=stopped.node("require('fs').writeFileSync('src/a.js','half done');setTimeout(()=>{},60000)");
  while (await f.read('src/a.js')!=='half done') await new Promise(resolve=>setTimeout(resolve,50));
  stop.abort();
  await assert.rejects(running);
  assert.equal((await jarvis.states())[0].count,1);
});

test('typed and invented requests cannot restore anything by themselves',async t=>{
  const f=await fixture(t), jarvis=await f.start();
  await jarvis.turn().patch(edit('src/a.js','a=1','a=2'));
  const [state]=await jarvis.states();
  assert.deepEqual(projectRequest('Restore project file src/a.js from history · 1 Jan, 10:00'),{name:'project_undo',args:{history:true}});
  await assert.rejects(jarvis.turn().plan('undo',{history:true}),/choose a state under History/);
  await assert.rejects(jarvis.turn().plan('undo',{},{editId:'saved:'+state.id+':mine',direct:false}),/changed|available/);
  for (const id of ['saved:../../x:mine','saved:'+state.id+':other','saved:00000000-0000-4000-8000-000000000000:mine']) assert.equal(jarvis.projects.hasReview(jarvis.id,id),false);
  await assert.rejects(jarvis.turn().plan('undo',{},{editId:'saved:'+state.id+':file:../data/settings.json'}),/Nothing to restore/);
});

test('History in the Folder panel and the Data page work in the app',async t=>{
  const f=await fixture(t);
  const server=await startServer({port:0,host:'127.0.0.1',dataDir:f.dataDir,preloadModel:false,allowRemote:false,confirmTests:async()=>true,agent:async()=>assert.fail('No cloud calls')});
  const browser=await launchBrowser();
  f.open.push({stopApps:async()=>{await browser.close();await server.close()}});
  const {projects}=server.app.locals, folder=await projects.attach(f.root);
  const page=await browser.newPage({viewport:{width:380,height:760}}), errors=[];
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.exposeFunction('reviewForTest',(id,editId)=>projects.review(id,editId));
  await page.addInitScript(folder=>{window.jarvisDesktop={onSchedule:()=>()=>{},restoreFolder:async()=>folder,chooseFolder:async()=>folder,detachFolder:async()=>{},latestEdit:(...args)=>window.reviewForTest(...args)}},folder);
  await page.goto(server.url);
  const approve=async()=>{await page.locator('#approval-dialog[open]').waitFor();const text=await page.innerText('#approval-args');await page.locator('[data-action="approve-step"]').click();return text};
  const type=async text=>{await page.fill('#prompt',text);await page.press('#prompt','Enter')};
  // The folder is connected again at the end of the start.
  await page.waitForFunction(()=>document.querySelector('#folder-history:not([hidden])'));
  await type(`/run node -e "require('fs').writeFileSync('src/a.js','<b>x</b>')"`);
  await approve();
  await page.locator('.program-changes summary').waitFor();
  assert.match(await page.locator('.program-changes').textContent(),/1 file changed while it ran · 1 changed.*src\/a\.js/);
  await f.write('src/b.js','mine');
  await type('/folder');
  await page.locator('#folder-dialog[open]').waitFor();
  // The undo button falls back to the saved state.
  await page.locator('#folder-changes').waitFor();
  assert.match(await page.innerText('#folder-undo-info'),/^From History/);
  await page.locator('#folder-history > summary').click();
  await page.locator('.folder-state').first().click();
  await page.locator('.folder-state-files li').nth(1).waitFor();
  assert.match(await page.locator('.folder-state-files').innerText(),/src\/b\.js[\s\S]*Changed later outside of Jarvis/);
  await page.locator('[data-file="src/a.js"]').click();
  await page.locator('.folder-lines .added').waitFor();
  assert.match(await page.locator('.folder-lines .added').textContent(),/\+<b>x<\/b>/);
  assert.equal(await page.evaluate(()=>document.querySelector('#folder-dialog').scrollWidth<=document.querySelector('#folder-dialog').clientWidth),true);
  await page.getByRole('button',{name:'Restore 1 file',exact:true}).click();
  assert.doesNotMatch(await approve(),/src\/b\.js/);
  for (let i=0;i<100 && await f.read('src/a.js')!=='export const a=1;\n';i++) await page.waitForTimeout(100);
  assert.equal(await f.read('src/a.js'),'export const a=1;\n');
  assert.equal(await f.read('src/b.js'),'mine');
  await page.getByText('Restored from History and verified 1 file(s)').filter({visible:true}).first().waitFor();
  // The list of changed files stays out of an export. The command itself is chat.
  const exported=await (await fetch(server.url+'/api/export')).text();
  assert.match(exported,/The command completed successfully/);
  assert.doesNotMatch(exported,/folderChanges|export const a=1/);
  // Data page: size, switch and delete.
  await page.locator('[data-action="open-settings"]').first().evaluate(node=>node.click());
  await page.locator('#settings-dialog[open]').waitFor();
  await page.locator('#tab-data').evaluate(node=>node.click());
  await page.locator('[data-row="historySize"]',{hasText:/\d KB · 2 states/}).waitFor();
  await page.locator('[data-row="history"] [role="switch"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-row="history"] [role="switch"]').getAttribute('aria-checked')==='false');
  assert.equal((await server.store.getSettings()).folderHistory,false);
  await page.locator('[data-row="historySize"] button').click();
  await page.locator('#confirm-dialog[open] [data-action="confirm-action"]').click();
  await page.locator('[data-row="historySize"]',{hasText:'Empty'}).waitFor();
  assert.deepEqual(await stored(f.store),[]);
  assert.equal(await projects.checkpoints.before(projects.session(folder.id),{turn:{},kind:'edit',cause:'x'}),null);
  // Another device gets neither names nor contents.
  const blocked=await fetch(server.url+'/api/folder-history/states',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({folderId:'wrong'})});
  assert.equal(blocked.status,400);
  assert.deepEqual(errors,[]);
});
