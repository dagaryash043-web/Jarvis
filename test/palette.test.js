import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';
import {search} from '../public/palette.js';
import {chatMarkdown,chatFileName} from '../public/chat-export.js';

const activeModel={type:'gguf',id:'e'.repeat(16)};
async function app(t){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-palette-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,agent:async()=>assert.fail('No cloud calls')});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4})});
  await server.store.updateSettings({activeModel,toolPolicy:'ask'});
  server.localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  return server;
}
async function open(t,url,viewport={width:1200,height:800}){
  const browser=await launchBrowser(),errors=[];
  t.after(async()=>{await browser.close();assert.deepEqual(errors,[])});
  const page=await browser.newPage({viewport,acceptDownloads:true});
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(()=>document.activeElement?.id==='prompt');
  return page;
}
const message=(role,content,more={})=>({id:crypto.randomUUID(),role,content,createdAt:'2026-12-01T10:00:00.000Z',...more});
async function save(store,title,...messages){
  const chat=await store.createChat({title});
  chat.messages.push(...messages);
  return store.saveChat(chat);
}

test('palette: search needs every word and lists names that start with it first',()=>{
  const items=[{group:'Actions',label:'Open code folder',first:true},{group:'Chats',label:'Folder clean-up'},{group:'Commands',label:'/folder',words:'folder Choose a code folder'},{group:'Settings',label:'Appearance'}];
  assert.deepEqual(search(items,'').map(item=>item.label),['Open code folder']);
  assert.deepEqual(search(items,'folder').map(item=>item.label),['Folder clean-up','/folder','Open code folder']);
  assert.deepEqual(search(items,'code folder').map(item=>item.label).sort(),['/folder','Open code folder']);
  assert.deepEqual(search(items,'folder zebra'),[]);
  const commands=['/browse','/settings'].map(label=>({group:'Commands',label}));
  assert.equal(search(commands,'se')[0].label,'/settings');
  assert.equal(search(commands,'/se')[0].label,'/settings');
  assert.equal(search(Array.from({length:30},(_,i)=>({group:'Chats',label:'Note '+i})),'note').length,8);
});

test('export: one chat becomes readable Markdown without attachment text or broken blocks',()=>{
  const text=chatMarkdown({title:'Soil *plan*',createdAt:'x',messages:[
    message('user','Which soil?',{documents:[{name:'soil.txt',text:'SECRET BODY'}],recipient:'x'}),
    message('assistant','Use bark.\n```js\nlet a=1',{model:'Muse',stopped:true,artifacts:[{name:'plan.docx'}],sources:[{title:'A [good] page',url:'https://example.com/a b'}]}),
    message('user','Thanks')]},'Luna');
  assert.match(text,/^# Soil \*plan\*\n\n_3 messages_\n\n## You\n/);
  assert.match(text,/Attached: soil\.txt/);
  assert.ok(!text.includes('SECRET BODY'));
  assert.match(text,/## Luna\n\n_.* · Muse · Stopped_\n\nUse bark\.\n```js\nlet a=1\n\n```\n\nFiles: plan\.docx/);
  assert.ok(text.includes('1. [A \\[good\\] page](<https://example.com/a%20b>)'));
  assert.equal(chatFileName('A/B: "plan"?'),'A B plan.md');
  assert.equal(chatFileName('???'),'Jarvis chat.md');
});

test('pins: saved without changing the date, checked on the server and kept by later messages',async t=>{
  const {store,url}=await app(t);
  const chat=await save(store,'Old plan',message('user','Hi'));
  const patch=body=>fetch(url+'/api/chats/'+chat.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await patch({pinned:'yes'})).status,400);
  assert.equal((await patch({pinned:true,title:'X'})).status,400);
  assert.equal((await (await patch({pinned:true})).json()).pinned,true);
  const listed=async()=>(await (await fetch(url+'/api/chats')).json()).chats[0];
  assert.equal((await listed()).pinned,true);
  assert.equal((await listed()).updatedAt,chat.updatedAt);
  await store.updateChat(chat.id,{title:'New plan'});
  assert.equal((await listed()).pinned,true);
  assert.equal((await store.branchChat(chat.id,false,(await store.getChat(chat.id)).messages[0].id)).pinned,undefined);
  await patch({pinned:false});
  assert.equal((await store.getChat(chat.id)).pinned,undefined);
  const [person]=await store.listAssistants(),talk=await store.createAssistantChat({assistantId:person.id});
  assert.equal((await store.updateAssistantChat(talk.id,{pinned:true})).pinned,true);
  assert.equal((await store.listAssistantChats())[0].updatedAt,talk.updatedAt);
});

test('palette: opens chats, commands and pages by keyboard and keeps a draft',{timeout:90000},async t=>{
  const {store,url}=await app(t);
  await save(store,'Orchid notes',message('user','How much water'),message('assistant','A little bark mulch'));
  await save(store,'Holiday list',message('user','Pack socks'));
  const page=await open(t,url);
  const labels=()=>page.locator('#palette-list .palette-label').allInnerTexts();
  const isOpen=()=>page.evaluate(()=>document.querySelector('#palette').open);
  await page.keyboard.press('Control+k');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'palette-search');
  assert.deepEqual((await labels()).slice(0,2),['Holiday list','Orchid notes']);
  await page.keyboard.type('orch');
  await page.keyboard.press('Enter');
  await page.locator('.user-bubble',{hasText:'How much water'}).waitFor();
  assert.equal(await isOpen(),false);
  // Text inside messages is found too.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('socks');
  await page.locator('#palette-list .palette-note',{hasText:'Pack socks'}).waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.user-bubble',{hasText:'Pack socks'}).waitFor();
  // A draft becomes the text of a command that needs one.
  await page.fill('#prompt','plan my week');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('/background');
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#prompt'),'/background plan my week');
  // A command without text runs at once and leaves the draft alone.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('/about');
  await page.keyboard.press('Enter');
  await page.locator('#result-dialog[open]').waitFor();
  assert.equal(await page.inputValue('#prompt'),'/background plan my week');
  // Nothing happens inside another dialog.
  await page.keyboard.press('Control+k');
  assert.equal(await isOpen(),false);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('appearance');
  await page.locator('#palette-list .palette-label',{hasText:'Appearance'}).click();
  await page.locator('#settings-dialog[open]').waitFor();
  assert.equal(await page.locator('#settings-dialog [role="tab"][aria-selected="true"]').innerText(),'Appearance');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+k');
  assert.equal(await isOpen(),false);
  // Closed and opened again within one frame, it still has its rows.
  assert.ok(await page.evaluate(async()=>{
    const press=()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true}));
    press();press();press();
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    return document.querySelectorAll('#palette-list .menu-item').length;
  }));
  await page.keyboard.press('Control+k');
  // An input method that is still composing keeps its keys.
  await page.evaluate(()=>document.querySelector('#prompt').dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,isComposing:true,bubbles:true})));
  assert.equal(await isOpen(),false);
  await page.keyboard.press('Control+/');
  await page.locator('#settings-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+b');
  assert.equal(await page.locator('#sidebar-toggle').getAttribute('aria-expanded'),'false');
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+n');
  await until(async()=>(await store.listChats()).length===3);
});
async function until(check){for(const end=Date.now()+12000;Date.now()<end;await new Promise(r=>setTimeout(r,25)))if(await check())return;assert.fail('Timed out')}

test('/settings and /accounts open the settings',{timeout:60000},async t=>{
  const {url}=await app(t);
  for(const [command,title] of [['/settings','General'],['/accounts','Providers']]){
    const page=await open(t,url);
    await page.fill('#prompt',command);
    await page.press('#prompt','Escape');
    await page.press('#prompt','Enter');
    await page.locator('#settings-dialog h2, #settings-dialog h1, .settings h1, .settings h2',{hasText:title}).first().waitFor();
    await page.close();
  }
});

test('a phone on its side with the keyboard open still shows the message box',{timeout:60000},async t=>{
  const {url}=await app(t);
  const page=await open(t,url);
  for(const [width,height] of [[914,126],[740,150],[914,230],[390,420]]){
    await page.setViewportSize({width,height});
    await page.waitForTimeout(150);
    for(const id of ['#prompt','#send-button']){
      const box=await page.locator(id).boundingBox();
      assert.ok(box && box.y>=0 && box.y+box.height<=height,id+' at '+width+'x'+height+': '+JSON.stringify(box));
    }
  }
});

test('a message sent while a new chat is still opening never lands in the old chat',{timeout:60000},async t=>{
  const {store,url,localModels}=await app(t);
  localModels.streamChat=async opts=>{opts.onDelta('Like bark.');return 'Like bark.'};
  const old=await store.createChat({title:'Private plans'});
  const page=await open(t,url);
  await page.locator('[data-action="open-chat"]',{hasText:'Private plans'}).click();
  await page.waitForFunction(()=>document.querySelector('#chat-title').textContent.includes('Private plans'));
  await page.fill('#prompt','Unsent words of the old chat');
  let hold;
  await page.route('**/api/chats',async route=>{if(route.request().method()==='POST')await new Promise(resolve=>{hold=resolve});await route.continue()});
  await page.locator('.sidebar-nav [data-action="new-chat"]').click();
  await until(()=>hold);
  await page.fill('#prompt','Orchids need which soil');
  await page.press('#prompt','Enter');
  assert.equal(await page.locator('#messages .user-bubble').count(),0);
  hold();
  await page.locator('#messages .user-bubble',{hasText:'Orchids need which soil'}).waitFor();
  assert.equal((await store.getChat(old.id)).messages.length,0);
  assert.equal(await page.inputValue('#prompt'),'');
  await page.unroute('**/api/chats');
  await page.locator('[data-action="open-chat"]',{hasText:'Private plans'}).click();
  await until(async()=>await page.inputValue('#prompt')==='Unsent words of the old chat');
});

test('shortcuts: up arrow recalls the last message and only a second Esc stops a reply',{timeout:60000},async t=>{
  const {store,url,localModels}=await app(t);
  let running=0;
  localModels.streamChat=opts=>new Promise((_,reject)=>{running++;opts.onDelta('Working on it');opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true})});
  await save(store,'Private',message('user','Source of main.js',{privateTo:'another-model'}));
  const page=await open(t,url);
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.inputValue('#prompt'),'');
  await page.locator('[data-action="open-chat"]').click();
  await page.locator('.user-bubble').waitFor();
  await page.press('#prompt','ArrowUp');
  assert.equal(await page.inputValue('#prompt'),'');
  await page.locator('#toast',{hasText:'belongs to its model'}).waitFor();
  await page.locator('.sidebar-nav [data-action="new-chat"]').click();
  await page.fill('#prompt','Orchids need which soil');
  await page.press('#prompt','Enter');
  await until(()=>running===1);
  await page.locator('#messages .user-bubble',{hasText:'Orchids need which soil'}).waitFor();
  await until(async()=>{await page.press('#prompt','ArrowUp');return await page.inputValue('#prompt')==='Orchids need which soil'});
  await page.fill('#prompt','');
  const busy=()=>page.evaluate(()=>document.querySelector('#send-button').dataset.action==='stop-message');
  // Closing something with Esc does not count as the first press.
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await busy(),true);
  await page.locator('#toast',{hasText:'Press Esc again'}).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.querySelector('#send-button').dataset.action==='send-message');
});

test('chat menu: pin to the top and export, in both chats and on a phone',{timeout:90000},async t=>{
  const {store,url}=await app(t);
  const old=await save(store,'Orchid notes',message('user','How much water'),message('assistant','A little'));
  await save(store,'Holiday list',message('user','Pack socks'));
  const [person]=await store.listAssistants(),talk=await store.createAssistantChat({assistantId:person.id});
  talk.messages.push(message('user','Hello there'));
  await store.saveAssistantChat(talk);
  const page=await open(t,url);
  const titles=()=>page.locator('#chats-list .chat-item-title').allInnerTexts();
  const menu=async()=>{await page.locator('.chat-item',{hasText:'Orchid'}).hover();await page.locator('[data-action="toggle-chat-menu"][data-id="'+old.id+'"]').click()};
  assert.deepEqual(await titles(),['Holiday list','Orchid notes']);
  await menu();
  await page.locator('[data-action="pin-chat"]').click();
  await page.locator('#chats-list .chat-pin').waitFor();
  assert.deepEqual(await titles(),['Orchid notes','Holiday list']);
  await page.reload();
  await page.locator('#chats-list .chat-pin').waitFor();
  assert.deepEqual(await titles(),['Orchid notes','Holiday list']);
  await menu();
  const [file]=await Promise.all([page.waitForEvent('download'),page.locator('[data-action="export-chat"]').click()]);
  assert.equal(file.suggestedFilename(),'Orchid notes.md');
  assert.match(await fs.readFile(await file.path(),'utf8'),/# Orchid notes[\s\S]+How much water[\s\S]+## Jarvis[\s\S]+A little/);
  await page.setViewportSize({width:380,height:740});
  await page.locator('#assistants-nav').click();
  await page.locator('#assistant-chats-list [data-action="open-assistant-chat"]').click();
  await page.locator('#assistant-messages .user-bubble').waitFor();
  await page.locator('#assistant-chat-more').click();
  await page.locator('[data-action="pin-chat"]').click();
  await page.locator('#assistant-chats-list .chat-pin').waitFor();
  assert.equal((await store.getAssistantChat(talk.id)).pinned,true);
  await page.locator('#more-options').click();
  await page.locator('[data-action="open-palette"]').click();
  const fits=await page.evaluate(()=>{const box=document.querySelector('#palette').getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&document.querySelector('#palette-list').scrollWidth<=document.querySelector('#palette-list').clientWidth});
  assert.equal(fits,true);
  await page.locator('[data-action="close-palette"]').click();
});
