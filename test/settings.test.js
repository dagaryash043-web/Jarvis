import { protect } from './test-protection.js';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {existsSync} from 'node:fs';
import http from 'node:http';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {fakeProviders} from './fake-providers.js';
import {fakeEngine} from './fake-engine.js';

// The settings screens and the model picker in a real browser with the real
// server. Only the provider routes are imitated (test/fake-providers.js).
const PAGES=['general','appearance','background','shortcuts','providers','models','local','market','answers','tools','devices','whatsapp','migrate','usage','data','about'];
let browser,server,dataDir;
before(async()=>{
  dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-settings-test-'));
  process.env.JARVIS_MODELS_DIRS=path.join(dataDir,'none');
  await fs.mkdir(path.join(dataDir,'models'),{recursive:true});
  await fs.writeFile(path.join(dataDir,'models','Harbor-1B.gguf'),'not a real model');
  server=await startServer({protect,port:0,host:'127.0.0.1',dataDir,preloadModel:false,allowRemote:false,agent:async()=>assert.fail('No cloud calls'),
    sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})}});
  browser=await launchBrowser();
});
after(async()=>{
  await browser?.close();
  await server?.close();
  await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4});
});

async function open(t,{fake={},real=false,width=1280,height=860,desktop=true,init,...options}={}){
  const context=await browser.newContext({viewport:{width,height},serviceWorkers:'block',...options});
  t.after(()=>context.close());
  context.setDefaultTimeout(8000);
  await context.route(url=>url.hostname!=='127.0.0.1',route=>route.abort());
  const db=real?null:await fakeProviders(context,fake);
  await context.addInitScript(desktop=>{
    window.opened=[];window.open=url=>{window.opened.push(url);return null};
    if(!desktop)return;
    let login=false;
    window.jarvisDesktop={platform:'win32',versions:{electron:'45'},onSchedule(){},onDownload(){},copyText:async text=>{window.copied=text},
      background:async(operation,value)=>{if(operation==='login')login=value;return {canStartAtLogin:true,startAtLogin:login}}};
  },desktop);
  if(init)await context.addInitScript(init);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.goto(server.url);
  await page.waitForFunction(()=>document.querySelector('#user-name').textContent && document.querySelector('.set-tab') && document.activeElement.id==='prompt');
  const go=async(id,row)=>{
    if(!await page.locator('#settings-dialog').evaluate(d=>d.open))await page.locator('.settings-button').click();
    if(await page.locator('#tab-'+id).isVisible())await page.locator('#tab-'+id).click();
    else await page.selectOption('#settings-page-picker',id);
    await page.locator('#settings-page[aria-labelledby="tab-'+id+'"]').waitFor();
    return row&&page.locator('[data-row="'+row+'"]');
  };
  const saved=async key=>(await server.store.getSettings())[key];
  return {page,db,go,saved,press:(name,scope=page)=>scope.locator('[data-press="'+name+'"]')};
}
const until=async check=>{for(let i=0;i<80;i++){if(await check())return;await new Promise(r=>setTimeout(r,50))}assert.fail('Timed out: '+check)};

test('every page opens by click and by keyboard, and each one says what it is',async t=>{
  const {page,go}=await open(t,{fake:{connected:{openai:'Account'}}});
  for(const id of PAGES){
    await go(id);
    assert.equal(await page.locator('#tab-'+id).getAttribute('aria-selected'),'true');
    assert.equal(await page.locator('#settings-title').innerText(),await page.locator('#tab-'+id).innerText());
    await page.waitForFunction(()=>document.querySelector('.set-body').children.length>0 && !document.querySelector('.set-body .is-waiting'));
    const nameless=await page.evaluate(()=>[...document.querySelectorAll('#settings-dialog :is(button,input,select,textarea)')].filter(node=>node.checkVisibility() &&
      !(node.ariaLabel||node.getAttribute('aria-labelledby')||node.labels?.length||node.textContent.trim())).map(node=>node.outerHTML.slice(0,120)));
    assert.deepEqual(nameless,[],id+' has controls without a name');
  }
  await page.locator('#tab-general').focus();
  await page.keyboard.press('Home');
  for(const id of PAGES.slice(1)){
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'tab-'+id);
    assert.equal(await page.locator('#settings-page').getAttribute('aria-labelledby'),'tab-'+id);
  }
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'tab-general');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#settings-dialog').evaluate(d=>d.open),false);
});

test('search finds settings and providers and marks what it opened',async t=>{
  const {page,go,press}=await open(t);
  await go('general');
  await page.fill('#settings-search','gpu');
  await page.keyboard.press('Enter');
  await page.locator('[data-row="gpu"].is-found').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.closest('[data-row]').dataset.row),'gpu');
  await page.fill('#settings-search','cedar 9');
  await press('result').filter({hasText:'Cedar 9'}).first().click();
  await page.locator('[data-press="connect"][data-id="service-8"]').waitFor();
  await page.fill('#settings-search','qwertz');
  assert.match(await page.locator('#settings-results').innerText(),/Nothing found/);
  await page.focus('#settings-search');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#settings-search'),'');
  assert.equal(await page.locator('#settings-dialog').evaluate(d=>d.open),true,'the first Escape only empties the search');
});

test('changes are saved at once, and a failed change shows the stored value again',async t=>{
  const {page,db,go,saved}=await open(t);
  await go('general');
  await page.fill('#settings-user-name','Robin');
  await page.keyboard.press('Enter');
  await until(async()=>await saved('userName')==='Robin');
  await page.locator('#settings-saved.is-on').waitFor();
  assert.equal(await page.locator('#user-name').textContent(),'Robin');
  await page.selectOption('#settings-start','last');
  await until(async()=>await saved('startWith')==='last');
  await page.fill('#settings-system-prompt','Answer briefly.');
  await page.keyboard.press('Escape');
  await until(async()=>await saved('systemPrompt')==='Answer briefly.');
  await go('answers');
  await page.locator('label',{hasText:'Slowest and most careful'}).click();
  await until(async()=>await saved('thinking')==='high');
  await page.fill('#settings-temperature','5');
  await page.keyboard.press('Tab');
  assert.match(await page.locator('[data-row="temperature"] [role="alert"]').innerText(),/between 0 and 2/);
  assert.equal(await page.inputValue('#settings-temperature'),'0.7');
  await page.fill('#settings-max-tokens','1024');
  await page.keyboard.press('Tab');
  await until(async()=>await saved('maxTokens')===1024);
  db.fail.settings='The disk is full.';
  await page.locator('label',{hasText:'Thinks very little'}).click();
  await page.locator('[role="alert"]',{hasText:'The disk is full.'}).waitFor();
  assert.equal(await page.locator('[name="set-thinking"][value="high"]').isChecked(),true);
  await go('background');
  const gpu=page.locator('[data-press="gpu"]');
  await gpu.click();
  await page.locator('[data-row="gpu"] [role="alert"]').waitFor();
  assert.equal(await gpu.getAttribute('aria-checked'),'true');
  db.fail={};
  await gpu.click();
  await until(async()=>await saved('releaseGpu')===false);
  assert.equal(await page.locator('[data-row="gpu"] [role="alert"]').count(),0);
  await page.locator('#background-login').click();
  await page.waitForFunction(()=>document.querySelector('#background-close').value==='on');
  assert.equal(await saved('keepRunning'),'on');
  await server.store.updateSettings({userName:'Sam',startWith:'new',systemPrompt:'',keepRunning:'ask',releaseGpu:true,thinking:'auto'});
});

test('Jarvis can start with the last chat',async t=>{
  await server.store.createChat({title:'Garden plans'});
  await assert.rejects(server.store.updateSettings({startWith:'nothing'}),/new chat or the last one/);
  const {page}=await open(t);
  assert.equal(await page.locator('#chat-title').textContent(),'New chat');
  await server.store.updateSettings({startWith:'last'});
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#chat-title').textContent==='Garden plans');
  await server.store.updateSettings({startWith:'new'});
});

test('background settings appear only when they exist and only in the desktop app',async t=>{
  const one=await open(t);
  let extra={notifyFinished:undefined,stayAwake:undefined};
  await one.page.route('**/api/settings',async route=>{const response=await route.fetch();await route.fulfill({response,json:{...await response.json(),...extra}})});
  await one.page.reload();
  await one.page.waitForFunction(()=>document.activeElement.id==='prompt');
  await one.go('background');
  assert.equal(await one.page.locator('[data-row="finished"]').count(),0);
  extra={notifyFinished:true,stayAwake:false};
  await one.page.reload();
  await one.page.waitForFunction(()=>document.activeElement.id==='prompt');
  await one.go('background');
  assert.equal(await one.press('finished').getAttribute('aria-checked'),'true');
  assert.equal(await one.press('awake').getAttribute('aria-checked'),'false');
  const web=await open(t,{desktop:false});
  await web.go('general');
  assert.equal(await web.page.locator('#tab-background').isVisible(),false);
});

test('a model on this PC is set up, loaded, changed over and unloaded on the Models page',async t=>{
  const file=path.join(dataDir,'models','Quartz-3B.gguf'), {localModels}=server, engine=fakeEngine(localModels);
  await fs.writeFile(file,'GGUF and nothing else');
  t.after(async()=>{engine.hold=null;await engine.restore();await fs.rm(file,{force:true});await server.store.updateSettings({activeModel:{type:'local'},temperature:0.7})});
  const {page,go,press,saved}=await open(t);
  // From the list of files there is a direct way to the settings of one.
  await go('local');
  await page.locator('[aria-label="Settings of Quartz 3B"]').click();
  await page.locator('#settings-page[aria-labelledby="tab-models"]').waitFor();
  const {id}=(await localModels.scan()).models.find(item=>item.name==='Quartz-3B.gguf'), card=page.locator('[data-row="file-'+id+'"]'), own=async()=>localModels.settings.get(id);
  await card.locator('.set-memory strong').waitFor();
  assert.equal(await press('file-settings',card).getAttribute('aria-expanded'),'true');
  assert.match(await card.locator('.set-memory').innerText(),/About 18\.0 GB of graphics memory · 24\.0 GB of 24\.0 GB available/);
  assert.equal(await page.getAttribute('#file-contextSize','placeholder'),'131072');
  await page.waitForFunction(()=>document.querySelector('#file-gpuLayers').placeholder==='40');
  assert.equal(await page.getAttribute('#file-temperature','placeholder'),'0.7','the general value');
  // Typing, the slider and the Automatic button.
  await page.fill('#file-contextSize','100');
  await page.keyboard.press('Tab');
  assert.match(await card.locator('[data-row="file-contextSize"] [role="alert"]').innerText(),/whole number between 512 and 131,072/);
  await page.fill('#file-contextSize','8192');
  await page.keyboard.press('Tab');
  await until(async()=>(await own()).load.contextSize===8192);
  await card.getByText('A short context').waitFor();
  await page.getByLabel('Context length slider').focus();
  await page.keyboard.press('ArrowRight');
  await until(async()=>(await own()).load.contextSize===16384);
  assert.equal(await page.inputValue('#file-contextSize'),'16384');
  await page.getByLabel('Temperature slider').focus();
  await page.keyboard.press('Home');
  await until(async()=>(await own()).answer.temperature===0);
  assert.equal(await saved('temperature'),0.7,'the general temperature stays');
  await page.locator('[data-press="file-auto"][data-id="contextSize"]').click();
  await until(async()=>(await own()).load.contextSize===undefined);
  assert.equal(await page.inputValue('#file-contextSize'),'');
  await press('file-more',card).first().click();
  await page.selectOption('#file-cacheType','q8');
  await until(async()=>(await own()).load.cacheType==='q8');
  await page.selectOption('#file-flashAttention','off');
  assert.match(await card.locator('[data-row="file-flashAttention"] [role="alert"]').innerText(),/needs flash attention/);
  assert.equal(await page.inputValue('#file-flashAttention'),'','a refused choice goes back');
  await press('file-more',card).last().click();
  await page.fill('#file-stop','END, Done');
  await page.keyboard.press('Tab');
  await until(async()=>(await own()).answer.stop?.join()==='END,Done');
  // Loading, with the state in the list.
  let release;
  engine.hold=new Promise(resolve=>{release=resolve});
  await press('file-load',card).click();
  await card.getByText(/^Loading \d+%$/).waitFor();
  assert.deepEqual(await saved('activeModel'),{type:'gguf',id});
  release();engine.hold=null;
  await card.getByText('Loaded',{exact:true}).waitFor();
  assert.match(await card.locator('.set-row-note').first().innerText(),/131,072 context · 40 GPU layers/);
  await page.fill('#file-contextSize','32768');
  await page.keyboard.press('Tab');
  await card.getByText('Changing over takes a few seconds').waitFor();
  await press('file-apply',card).click();
  await card.getByText(/32,768 context/).waitFor();
  await press('file-apply',card).waitFor({state:'hidden'});
  assert.equal(engine.calls.filter(([name])=>name==='model').length,1,'the weights stayed in place');
  // /temp follows the model that has its own temperature.
  await press('close').last().click();
  await page.fill('#prompt','/temp 0.4');
  await page.keyboard.press('Enter');
  await until(async()=>(await own()).answer.temperature===0.4);
  assert.equal(await saved('temperature'),0.7);
  await go('models');
  await press('file-unload',card).click();
  await press('file-load',card).waitFor();
  if(!await press('file-reset',card).isVisible())await press('file-settings',card).click();
  await press('file-reset',card).click();
  await until(async()=>{const now=await own();return !Object.keys(now.load).length && !Object.keys(now.answer).length});
  await until(()=>press('file-reset',card).isDisabled());
  // The search of the settings leads here.
  await page.fill('#settings-search','top k');
  await page.locator('.set-result',{hasText:'Load and answer settings'}).click();
  await page.locator('[data-row="files"]').waitFor();
});

test('a model whose file cannot be read says so and keeps its answer settings usable',async t=>{
  const {page,go,press}=await open(t);
  await go('models');
  const card=page.locator('.set-card',{hasText:'Harbor 1B'}).first();
  await press('file-settings',card).click();
  await card.getByText('could not read the limits of this file').waitFor();
  await page.fill('#file-temperature','0.5');
  await page.keyboard.press('Tab');
  const {id}=(await server.localModels.scan()).models.find(item=>item.name==='Harbor-1B.gguf');
  await until(async()=>(await server.localModels.settings.get(id)).answer.temperature===0.5);
  await press('file-reset',card).click();
});

test('the local page finds, tests and removes models and manages the server address',async t=>{
  const {page,go,saved}=await open(t);
  const asked=[];
  await page.route('**/api/local-models/*/test',route=>{asked.push('test');return route.fulfill({json:{reply:'Loaded and answered.'}})});
  await page.route('**/api/local-models/download',route=>{asked.push(route.request().postDataJSON());return route.fulfill({status:201,json:{name:'maple.gguf'}})});
  await page.route('**/api/models**',route=>route.fulfill({json:{ok:true,models:['swift','maple']}}));
  await go('local');
  await page.locator('[data-action="test-local-model"]').click();
  await page.getByText('Loaded and answered.').waitFor();
  await page.locator('#local-download-button').click();
  assert.equal(await page.locator('#local-download-status').innerText(),'Enter the model URL.');
  await page.fill('#local-download-url','https://huggingface.co/a/b/maple.gguf');
  await page.locator('#local-download-button').click();
  await page.getByText('Downloaded maple.gguf').waitFor();
  assert.deepEqual(asked,['test',{url:'https://huggingface.co/a/b/maple.gguf',name:''}]);
  await page.fill('#settings-base-url','ftp://bad');
  await page.keyboard.press('Tab');
  assert.match(await page.locator('[data-row="server"] [role="alert"]').innerText(),/must start with http/);
  await page.fill('#settings-base-url','http://127.0.0.1:4555/v1/');
  await page.locator('[data-action="test-connection"]').click();
  await until(async()=>await saved('baseUrl')==='http://127.0.0.1:4555/v1');
  await page.locator('[data-action="refresh-models"]').click();
  await page.waitForFunction(()=>document.querySelector('#model-status').textContent==='Found 2 models.');
  await page.selectOption('#settings-model','maple');
  await until(async()=>await saved('model')==='maple');
  await page.locator('[data-action="remove-local-model"]').click();
  await page.locator('#confirm-button').click();
  await page.locator('#local-models-empty').waitFor();
  await assert.rejects(fs.stat(path.join(dataDir,'models','Harbor-1B.gguf')));
  await server.store.updateSettings({model:'',baseUrl:'http://127.0.0.1:3215/v1'});
});

test('tools, permissions, saved connections, devices, data and about keep working in their new places',async t=>{
  const {page,go,press,saved}=await open(t);
  await go('tools');
  await page.locator('label',{hasText:'Searches and reads pages without asking'}).click();
  await until(async()=>await saved('toolPolicy')==='web');
  await page.locator('label',{hasText:'You review every action'}).click();
  await until(async()=>await saved('toolPolicy')==='ask');
  const calc=page.locator('[data-press="switch-tool"][data-id="calculator"]'),before=await calc.getAttribute('aria-checked');
  await calc.click();
  await until(async()=>String((await server.store.getTools()).find(tool=>tool.id==='calculator').enabled)!==before);
  await calc.click();
  await page.fill('#settings-plugin-search','github');
  const github=page.locator('[data-press="switch-plugin"][data-id="github"]');
  assert.equal(await github.getAttribute('aria-checked'),'true');
  await github.click();
  await until(async()=>(await server.store.getPlugins()).find(item=>item.id==='github').enabled===false);
  await github.click();
  await server.store.addCloudModel({name:'Gateway',baseUrl:'https://gateway.example/v1',model:'maple',apiKey:'synthetic'});
  await page.reload();
  await page.waitForFunction(()=>document.activeElement.id==='prompt');
  await go('providers');
  assert.equal(await page.locator('.set-body .set-row',{hasText:'Gateway'}).count(),1,'an earlier connection is listed once');
  await press('choose-model').first().click();
  await press('use-model').first().click();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Gateway');
  await page.locator('.set-badge',{hasText:'In use'}).waitFor();
  await press('disconnect').first().click();
  await page.locator('#confirm-button').click();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Local model' && !document.querySelector('[data-press="disconnect"]'));
  await go('devices');
  await page.locator('.set-devices [data-action="agent-device-token"]').click();
  await page.locator('.set-devices .is-secret').waitFor();
  await page.locator('.set-devices [data-action="agent-device-revoke"]').first().click();
  await page.getByText('Access revoked').waitFor();
  assert.equal(await page.locator('#toast').evaluate(node=>node.matches(':popover-open')),true,'a notice shows above the open window');
  await go('data');
  assert.equal(await page.locator('.is-secret').count(),0,'a token is gone when the page is left');
  const download=page.waitForEvent('download');
  await page.locator('[data-action="export-chats"]').click();
  assert.equal((await download).suggestedFilename(),'jarvis-chats.json');
  await go('about');
  await press('copy-diagnostics').click();
  const info=JSON.parse(await page.evaluate(()=>window.copied));
  assert.equal(info.version,JSON.parse(await fs.readFile('package.json','utf8')).version);
  await go('appearance');
  await page.locator('[data-action="set-accent"][data-accent="mint"]').click();
  await until(async()=>await saved('accent')==='mint');
  await page.locator('[data-action="set-accent"][data-accent="gold"]').click();
  await until(async()=>await saved('accent')==='gold');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector(':popover-open'));
});

test('connecting with a key: wrong key, right key, late answer, choosing a model, disconnecting',async t=>{
  const {page,db,go,press}=await open(t);
  await go('providers');
  assert.match(await page.locator('.set-body').innerText(),/Nothing is connected yet/);
  const dialog=page.locator('#connect-dialog');
  await page.locator('[data-press="connect"][data-id="azure"]').click();
  await dialog.locator('.is-main').click();
  assert.match(await dialog.locator('[role="alert"]').innerText(),/Enter this: Resource name/);
  await page.fill('#connect-resource','mine');
  await dialog.locator('.is-main').click();
  assert.match(await dialog.locator('[role="alert"]').innerText(),/Enter the API key/);
  await page.fill('#connect-key','wrong');
  await dialog.locator('.is-main').click();
  await dialog.getByText('Azure did not accept this key').waitFor();
  assert.equal(await page.inputValue('#connect-key'),'wrong','the text stays');
  assert.equal(await dialog.getByRole('link',{name:'Get a key'}).getAttribute('href'),'https://keys.example/azure');
  // The answer for a dialog that was closed must not come back later.
  db.delay=700;
  await page.fill('#connect-key','good-key');
  await dialog.locator('.is-main').click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
  assert.equal(await dialog.evaluate(node=>node.open),false);
  await page.locator('[data-press="disconnect"][data-id="azure"]').waitFor();
  db.delay=0;
  db.providers.find(item=>item.id==='google').modelCount=12;
  await page.locator('[data-press="connect"][data-id="google"]').click();
  await page.fill('#connect-key','good-key');
  await page.keyboard.press('Enter');
  await page.fill('#connect-model-search','maple');
  await press('use-model',dialog).first().click();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Maple 2');
  assert.equal(await dialog.evaluate(node=>node.open),false);
  assert.ok(!(await page.content()).includes('good-key'));
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Maple 2');
  await go('providers');
  assert.match(await page.locator('[data-row="google"]').innerText(),/API key/);
  await page.locator('[data-press="disconnect"][data-id="google"]').click();
  assert.match(await page.locator('#confirm-message').innerText(),/on this PC is deleted/);
  await page.locator('#confirm-button').click();
  await page.locator('[data-press="connect"][data-id="google"]').waitFor();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Local model');
  assert.equal(await page.getByRole('link',{name:'Open your account there'}).getAttribute('href'),'https://keys.example/revoke');
});

test('signing in with an account waits, takes a pasted code, shows failures and cancels',async t=>{
  const {page,db,go,press}=await open(t);
  db.userCode='WXYZ-1234';
  await go('providers');
  const dialog=page.locator('#connect-dialog'),start=async()=>{await page.locator('[data-press="connect"][data-id="openai"]').click();await press('method',dialog).first().click();await dialog.getByText('Waiting for you').waitFor()};
  await start();
  assert.deepEqual(await page.evaluate(()=>window.opened),['https://signin.example/start?n=1']);
  await press('copy-code-text',dialog).click();
  assert.equal(await page.evaluate(()=>window.copied),'WXYZ-1234');
  await press('open-again',dialog).click();
  assert.equal(await page.evaluate(()=>window.opened.length),2);
  await page.mouse.click(5,5);
  assert.equal(await dialog.evaluate(node=>node.open),true,'a click outside does not end a sign-in');
  db.signIns.get('1').status='failed';db.signIns.get('1').error='The account refused.';
  await dialog.getByText('The account refused.').waitFor();
  await press('retry-sign-in',dialog).click();
  await dialog.getByText('Waiting for you').waitFor();
  await dialog.locator('summary').click();
  await page.fill('#connect-code','nonsense');
  await page.keyboard.press('Enter');
  await dialog.getByText('This code does not fit').waitFor();
  await page.fill('#connect-code','right-code');
  await page.keyboard.press('Enter');
  await dialog.getByText('OpenAI is connected').waitFor();
  await press('connect-later',dialog).click();
  await page.locator('[data-press="disconnect"][data-id="openai"]').click();
  await page.locator('#confirm-button').click();
  await page.locator('[data-press="connect"][data-id="openai"]').waitFor();
  await start();
  await page.keyboard.press('Escape');
  await until(()=>db.signIns.get('3').status==='cancelled');
  // A key from the environment can be disconnected as well, and warnings are shown.
  db.providers.find(item=>item.id==='groq').connection={method:'env',label:'Environment',detail:'GROQ_API_KEY',needsSignIn:false};
  db.providers.find(item=>item.id==='google').connection={method:'chatgpt',label:'Account',detail:'Plan',needsSignIn:true,manageUrl:'https://keys.example/manage'};
  await go('general');await go('providers');
  assert.equal(await page.getByRole('link',{name:'Manage'}).getAttribute('href'),'https://keys.example/manage');
  assert.equal(await press('sign-in-again').count(),1);
  await page.locator('[data-press="disconnect"][data-id="groq"]').click();
  assert.match(await page.locator('#confirm-message').innerText(),/environment variable itself stays/);
  await page.locator('#confirm-button').click();
  await page.locator('[data-press="connect"][data-id="groq"]').waitFor();
  // On a phone the browser cannot come back to the PC, so pasting comes first.
  db.paste=true;
  await start();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'connect-code');
});

test('an installed program shows its state and command, and unsupported providers say why',async t=>{
  const {page,db,go,press}=await open(t);
  await go('providers');
  await page.locator('[data-press="connect"][data-id="anthropic"]').click();
  const dialog=page.locator('#connect-dialog'),program=press('method',dialog).first();
  assert.equal(await program.isDisabled(),true);
  assert.match(await program.innerText(),/nobody is signed in/);
  await page.keyboard.press('Escape');
  await press('all-providers').click();
  await page.fill('#provider-search','fjord 6');
  const odd=page.locator('#provider-list [data-row="service-5"]');
  assert.match(await odd.innerText(),/protocol Jarvis cannot speak/);
  assert.equal(await odd.locator('button').count(),0);
  await page.fill('#provider-search','');
  assert.ok(await page.locator('#provider-list .set-row').count()<120,'long lists arrive in pieces');
  db.fail.list='The list is damaged.';
  await press('refresh-providers').click();
  await page.getByText('The list is damaged.').waitFor();
  db.fail={};
  await press('retry').click();
  await page.getByText('Nothing is connected yet').waitFor();
});

test('your own provider: errors below the fields, models, headers and editing',async t=>{
  const {page,db,go,press}=await open(t);
  await page.route('**/api/models/test',route=>route.fulfill({json:{ok:true,models:['maple-1','maple-2']}}));
  await go('providers');
  await press('custom-provider').click();
  const form=page.locator('#custom-form'),save=()=>form.locator('.is-main').click();
  await save();
  assert.match(await form.locator('[role="alert"]').innerText(),/Enter a name/);
  await page.fill('#custom-name','My gateway');
  await page.fill('#custom-base-url','gateway');
  await save();
  assert.match(await form.locator('[role="alert"]').innerText(),/http:\/\/ or https/);
  await page.fill('#custom-base-url','https://gateway.example/v1');
  await save();
  assert.match(await form.locator('[role="alert"]').innerText(),/at least one model/);
  await press('find-models',form).click();
  await form.getByText('Found 2').waitFor();
  await press('remove-pair',form).nth(1).click();
  await page.fill('#custom-key','synthetic');
  await form.getByText('Add a header').click();
  await form.getByLabel('Header name').fill('X-Team');
  await form.getByLabel('Value').fill('blue');
  await save();
  await page.locator('[data-row="my-gateway"]').waitFor();
  const [,sent]=db.calls.findLast(([name])=>name==='POST /api/providers/custom');
  assert.deepEqual(sent,{name:'My gateway',baseUrl:'https://gateway.example/v1',key:'synthetic',headers:[{name:'X-Team',value:'blue'}],models:[{id:'maple-1'}]});
  await press('edit-provider').click();
  assert.equal(await page.inputValue('#custom-key'),'');
  await page.fill('#custom-name','Team gateway');
  await save();
  await page.locator('[data-row="my-gateway"]',{hasText:'Team gateway'}).waitFor();
  assert.equal(db.calls.findLast(([name])=>name==='POST /api/providers/custom')[1].id,'my-gateway');
  assert.equal(db.calls.findLast(([name])=>name==='POST /api/providers/custom')[1].key,undefined);
});

test('your own provider and its models work with the real provider server',{skip:!existsSync('server/providers.js') && 'the provider server is not part of this copy'},async t=>{
  const seen=[];
  const upstream=http.createServer((req,res)=>{seen.push([req.url,req.headers.authorization,req.headers['x-team']]);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'maple-1'},{id:'maple-2'}]}))});
  await new Promise(done=>upstream.listen(0,'127.0.0.1',done));
  t.after(()=>{upstream.closeAllConnections();upstream.close()});
  const {page,go,press}=await open(t,{real:true});
  await go('providers');
  await press('connect').first().waitFor();
  assert.ok(await press('connect').count()>=5,'popular providers are offered');
  await press('custom-provider').click();
  await page.fill('#custom-name','Workshop');
  await page.fill('#custom-base-url','http://127.0.0.1:'+upstream.address().port+'/v1');
  await page.fill('#custom-key','synthetic-key-123456');
  await press('find-models').click();
  await page.getByText('Found 2').waitFor();
  await page.getByText('Add a header').click();
  await page.getByLabel('Header name').fill('X-Team');
  await page.getByLabel('Value').fill('blue');
  await page.locator('#custom-form .is-main').click();
  const row=page.locator('.set-row',{hasText:'Workshop'});
  await row.waitFor();
  await press('edit-provider',row).click();
  assert.equal(await page.inputValue('#custom-base-url'),'http://127.0.0.1:'+upstream.address().port+'/v1');
  assert.equal(await page.getByLabel('Header name').inputValue(),'X-Team');
  assert.equal(await page.getByLabel('Value').inputValue(),'','a saved header value never comes back');
  await page.fill('#custom-name','Workshop two');
  await page.locator('#custom-form .is-main').click();
  await page.locator('.set-row',{hasText:'Workshop two'}).waitFor();
  assert.ok(seen.some(([,key,team])=>key==='Bearer synthetic-key-123456' && team==='blue'),JSON.stringify(seen));
  await press('choose-model').first().click();
  await press('use-model').filter({hasText:'maple-2'}).click();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='maple-2');
  await go('models');
  await press('model-shown').first().click();
  await page.locator('#settings-saved.is-on').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press("Control+'");
  await page.locator('.pick-row.is-active',{hasText:'maple-2'}).waitFor();
  await page.keyboard.press('Control+f');
  await page.locator('.pick-title',{hasText:'Favourites'}).waitFor();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='maple-2');
  await go('usage');
  await page.getByText('No requests to connected providers').waitFor();
  await go('providers');
  await press('disconnect').first().click();
  await page.locator('#confirm-button').click();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Local model');
  assert.ok(!(await page.content()).includes('synthetic-key-123456'));
});

test('models page: groups, search, one switch, a whole provider and a failure',async t=>{
  const {page,db,go,press}=await open(t,{fake:{connected:{openai:'Account',openrouter:'API key'},modelsEach:{openai:10,openrouter:400}}});
  await go('models');
  await press('fold').first().waitFor();
  assert.deepEqual(await press('fold').evaluateAll(list=>list.map(node=>node.getAttribute('aria-expanded'))),['true','false']);
  const maple=page.locator('[data-press="model-shown"][data-id="p:openai/maple-2"]');
  await maple.click();
  await until(()=>db.hidden.get('p:openai/maple-2')===true);
  await page.getByText('8 of 10').waitFor();
  await press('provider-shown').first().click();
  await page.getByText('0 of 10').waitFor();
  assert.equal(await maple.getAttribute('aria-checked'),'false');
  db.fail.picker='Not saved.';
  await maple.click();
  await page.locator('[role="alert"]',{hasText:'Not saved.'}).waitFor();
  assert.equal(await maple.getAttribute('aria-checked'),'false');
  await page.fill('#model-filter','orion 398');
  assert.equal(await page.locator('.set-models-group').count(),1);
  assert.match(await page.locator('.set-models-group').innerText(),/OpenRouter[\s\S]*Orion 398/);
});

test('picker: order, search with a typo, hidden models, favourites and the keyboard',async t=>{
  const {page,db}=await open(t,{fake:{connected:{openai:'Account',openrouter:'API key'},modelsEach:{openai:10,openrouter:40}}});
  db.favourites=['p:openrouter/maple-7'];db.recent=['p:openai/orion-3','p:openrouter/maple-7'];
  await page.focus('#prompt');
  await page.keyboard.press("Control+'");
  await page.locator('.pick-title',{hasText:'Recent'}).waitFor();
  assert.deepEqual((await page.locator('.pick-title').allInnerTexts()).slice(0,3),['Favourites','Recent','On this PC']);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'model-search');
  await page.fill('#model-search','hrabor 10');
  await page.fill('#model-search','harbr 10');
  await page.locator('.pick-row',{hasText:'Harbor 10'}).first().waitFor();
  await page.keyboard.press('Control+f');
  await until(()=>db.favourites.length===2);
  await page.fill('#model-search','quartz 4');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  const marked=await page.evaluate(()=>document.getElementById(document.getElementById('model-search').getAttribute('aria-activedescendant')).dataset.id);
  assert.equal(marked,'p:openai/quartz-4');
  assert.match(await page.locator('.pick-facts').innerText(),/128K[\s\S]*\$1 in · \$6 out/);
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Quartz 4' && !document.querySelector('#model-dialog').open);
  await page.waitForFunction(()=>document.activeElement.id==='prompt');
  // The menu that held the button has closed, so its own button gets the focus.
  await page.locator('#composer-plus').click();
  await page.locator('#composer-menu .choice-model').click();
  await page.locator('#model-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.activeElement.id==='composer-plus');
  await page.locator('#assistants-nav').click();
  await page.locator('#assistant-plus').click();
  await page.locator('#assistant-menu .choice-model').click();
  await page.locator('#model-list [data-type="local"]').click();
  await page.waitForFunction(()=>document.querySelector('#model-chip-label').textContent==='Local model');
  await page.keyboard.press('Control+,');
  await page.locator('#settings-dialog[open]').waitFor();
});

test('the picker stays quick with 2,000 models',async t=>{
  const {page}=await open(t,{fake:{connected:{openai:'Account',openrouter:'API key',google:'API key',groq:'API key'},modelsEach:500}});
  await page.keyboard.press("Control+'");
  await page.waitForFunction(()=>document.querySelector('#model-list [role="option"]')?.getAttribute('aria-setsize')>1700);
  assert.ok(await page.locator('#model-list *').count()<700,'only the rows in view exist');
  const times=await page.evaluate(async()=>{
    const field=document.getElementById('model-search'),frame=()=>new Promise(done=>requestAnimationFrame(()=>setTimeout(done)));
    const measure=async work=>{const from=performance.now();work();document.body.offsetWidth;const spent=performance.now()-from;await frame();return spent};
    const type=text=>()=>{field.value=text;field.dispatchEvent(new Event('input',{bubbles:true}))},key=name=>()=>field.dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
    const typing=[],moving=[];
    for(const text of ['m','ma','map','mapl','maple','maple 4','maplr 47','zzzz',''])typing.push(await measure(type(text)));
    for(let i=0;i<30;i++)moving.push(await measure(key(i%3?'ArrowDown':'PageDown')));
    return {typing:Math.max(...typing),moving:Math.max(...moving)};
  });
  t.diagnostic('slowest key while typing '+times.typing.toFixed(1)+' ms, while moving '+times.moving.toFixed(1)+' ms');
  assert.ok(times.typing<150 && times.moving<100,JSON.stringify(times));
});

test('usage adds up requests, tokens and cost, and explains an empty or missing list',async t=>{
  const {page,db,go}=await open(t);
  await go('usage');
  await page.locator('.set-bar').first().waitFor();
  assert.equal(await page.locator('.set-bar').count(),30);
  assert.match(await page.locator('.set-table').innerText(),/Maple 2[\s\S]*OpenAI[\s\S]*\$/);
  await page.selectOption('#usage-days','7');
  await page.waitForFunction(()=>document.querySelectorAll('.set-bar').length===7);
  db.fail.noUsage=true;
  await page.selectOption('#usage-days','30');
  await page.getByText('No requests to connected providers').waitFor();
  db.fail={usage:true};
  await page.selectOption('#usage-days','90');
  await page.locator('[role="alert"]',{hasText:'did not load'}).waitFor();
});

test('all pages, dialogs and the picker fit 380 px',async t=>{
  const {page,go,press}=await open(t,{width:380,height:760,hasTouch:true,isMobile:true,fake:{connected:{openai:'Account',openrouter:'API key'},modelsEach:30}});
  const fits=async name=>assert.deepEqual(await page.evaluate(()=>[document.documentElement,document.querySelector('.set-shell'),...document.querySelectorAll('dialog[open],dialog[open] .set-dialog-body,.pick-view')]
    .filter(node=>node && node.scrollWidth>node.clientWidth+1).map(node=>node.className||node.tagName)),[],name+' scrolls sideways');
  for(const text of ['normal','larger']){
    await page.evaluate(text=>window.jarvisLook.set('text',text),text);
    for(const id of PAGES){await go(id);await page.waitForTimeout(120);await fits(id+' '+text)}
    await go('providers');
    await page.locator('[data-press="connect"][data-id="azure"]').click();
    await fits('connect');
    await page.keyboard.press('Escape');
    await press('custom-provider').click();
    await fits('custom provider');
    await page.keyboard.press('Escape');
    await press('close').filter({visible:true}).click();
    await page.keyboard.press("Control+'");
    await page.locator('#model-list [role="option"]').first().waitFor();
    await fits('picker');
    await page.keyboard.press('Escape');
  }
});

test('the focus goes back to where it was',async t=>{
  const {page,go}=await open(t);
  await page.locator('.settings-button').focus();
  await page.keyboard.press('Enter');
  await page.locator('#settings-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.activeElement.classList.contains('settings-button'));
  await page.focus('#prompt');
  await page.keyboard.press('Control+,');
  await go('providers');
  await page.locator('[data-press="connect"][data-id="google"]').click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.activeElement.dataset.press==='connect' && document.activeElement.dataset.id==='google');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.activeElement.id==='prompt');
});

test('themes keep 4.5:1, survive a reload and never flash; motion can be reduced here',async t=>{
  const {page,go}=await open(t,{fake:{connected:{openai:'Account'}}});
  await go('appearance');
  for(const theme of ['light','dark','black']){
    await page.locator('.set-theme[data-theme="'+theme+'"]').click();
    for(const id of ['appearance','providers','models','answers','devices','usage','data']){
      await go(id);
      await page.waitForTimeout(260);
      const weak=await page.evaluate(()=>{
        const canvas=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
        // Lay every background from the outside in, then the text on top.
        const paint=colours=>{canvas.clearRect(0,0,1,1);for(const colour of colours){canvas.fillStyle=colour;canvas.fillRect(0,0,1,1)}return [...canvas.getImageData(0,0,1,1).data].slice(0,3)};
        const light=rgb=>{const [r,g,b]=rgb.map(v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4});return .2126*r+.7152*g+.0722*b};
        const bad=[];
        for(const node of document.querySelectorAll('#settings-dialog *')){
          if(![...node.childNodes].some(child=>child.nodeType===3 && child.textContent.trim()) || !node.checkVisibility({opacityProperty:true}) || node.closest(':disabled,option'))continue;
          const chain=[];for(let at=node;at;at=at.parentElement)chain.unshift(getComputedStyle(at).backgroundColor);
          const ground=light(paint(chain)),ink=light(paint([...chain,getComputedStyle(node).color])),ratio=(Math.max(ground,ink)+.05)/(Math.min(ground,ink)+.05);
          if(ratio<4.5)bad.push(ratio.toFixed(2)+' '+node.className+' '+node.textContent.trim().slice(0,30));
        }
        return bad;
      });
      assert.deepEqual(weak,[],theme+' '+id);
    }
    await go('appearance');
  }
  await page.locator('.set-theme[data-theme="light"]').click();
  await page.selectOption('#settings-motion','reduced');
  await page.selectOption('#settings-density','compact');
  assert.ok(await page.evaluate(()=>parseFloat(getComputedStyle(document.querySelector('.set-tab')).transitionDuration))<0.01);
  await page.reload({waitUntil:'commit'});
  await page.waitForFunction(()=>document.body);
  assert.deepEqual(await page.evaluate(()=>({...document.documentElement.dataset})),{theme:'light',text:'normal',density:'compact',motion:'reduced'});
  const system=await open(t,{reducedMotion:'reduce',colorScheme:'light',init:()=>localStorage.setItem('jarvis.look.theme','system')});
  assert.deepEqual(await system.page.evaluate(()=>[document.documentElement.dataset.theme,document.documentElement.dataset.motion]),['light','reduced']);
});

test('Store shows hardware, experimental Magma control and download status. Hermes imports only selected items.',async t=>{
  const {page,go}=await open(t);
  const press=name=>page.locator('[data-press="'+name+'"]').first();
  const downloads=[];
  await page.route('**/api/agent/setup/download',async route=>{
    downloads.push(route.request().postDataJSON().id);
    return route.fulfill({json:{ok:true}});
  });
  await go('local');
  await press('open-market').click();
  await page.locator('[data-row="machine"]').waitFor({timeout:30000});
  assert.equal(await page.locator('[data-press="get-model"]').count(),6);
  await press('get-model').click();
  await until(()=>downloads.length===1);
  assert.deepEqual(downloads,['Qwen3-0.6B']);
  await go('migrate');
  const selected=page.waitForEvent('filechooser');
  await press('pick-hermes').click();
  await (await selected).setFiles([
    {name:'USER.md',mimeType:'text/plain',buffer:Buffer.from('Prefer tea with lunch.')},
    {name:'config.yaml',mimeType:'text/plain',buffer:Buffer.from('temperature: 0.2\napi_key: do-not-transfer')}
  ]);
  await page.locator('.setup-import').first().waitFor();
  assert.equal(await page.locator('.setup-import').count(),2);
  assert.doesNotMatch(await page.locator('.set-body').innerText(),/do-not-transfer/);
  await page.getByLabel('Import preference',{exact:true}).check();
  await press('import-hermes').click();
  await page.getByText(/1 imported/).waitFor();
  const result=await page.evaluate(async()=>await (await fetch('/api/agent/memory')).json());
  assert.ok(result.proposals.some(m=>m.text==='Prefer tea with lunch.'));
});

test('WhatsApp settings limit the inbox to selected groups and require a review before handoff',async t=>{
  const previous=await server.store.getSettings();
  await server.store.updateSettings({activeModel:{type:'local'},model:'Muse Glimmer · Magma 262K',baseUrl:'http://127.0.0.1:3218/v1'});
  t.after(()=>server.store.updateSettings({activeModel:previous.activeModel,model:previous.model,baseUrl:previous.baseUrl}));
  const {page,go}=await open(t);
  const press=name=>page.locator('[data-press="'+name+'"]').first();
  const group={id:'56789@g.us',name:'Sample team',enabled:false},events=[];
  await page.route('**/api/agent/setup/whatsapp**',async route=>{
    const req=route.request(),op=req.url().split('/').pop();
    if(req.method()==='POST')events.push(op);
    if(op==='select')group.enabled=req.postDataJSON().on;
    if(op==='draft')return route.fulfill({json:{text:'Draft for review'}});
    return route.fulfill({json:{phase:'online',groups:[group],messages:group.enabled?[
      {id:'1',group:group.id,text:'Please prepare the meeting agenda.',name:'Teammate',time:1,assigned:true}]:[]}});
  });
  await go('whatsapp');
  await page.getByRole('switch',{name:'Allow Sample team'}).click();
  await press('reply-wa').click();
  await press('draft-wa').click();
  await page.waitForFunction(()=>document.querySelector('.setup-composer')?.value==='Draft for review');
  assert.deepEqual(events,['select','draft']);
  await press('discard-wa').click();
  await press('task-wa').click();
  assert.match(await page.locator('.setup-composer').inputValue(),/agenda/);
  await press('discard-wa').click();
  await page.getByRole('switch',{name:'Allow Sample team'}).click();
  await page.locator('[data-press="task-wa"]').waitFor({state:'detached'});
  assert.deepEqual(events,['select','draft','select']);
  let submitted;
  await page.route('**/api/chat/*/stream',async route=>{
    submitted=route.request();
    await route.fulfill({contentType:'text/event-stream',body:'data: {"type":"error","error":"Synthetic end of turn"}\n\n'});
  });
  await page.getByRole('switch',{name:'Allow Sample team'}).click();
  await press('task-wa').click();
  await page.locator('.setup-composer').fill('Write a meeting agenda in plain text.');
  assert.equal(submitted,undefined);
  await press('run-assignment').click();
  await until(()=>submitted);
  const payload=submitted.postDataJSON();
  assert.match(payload.message,/Write a meeting agenda/);
  assert.doesNotMatch(payload.message,/Please prepare/);
  assert.deepEqual(payload.files,[]);
  assert.equal(submitted.headers()['x-jarvis-muse'],undefined);
  assert.deepEqual(events,['select','draft','select','select']);
});
