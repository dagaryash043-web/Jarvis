import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../server/index.js';
import {launchBrowser} from '../server/browser.js';

// The page runs against a real server. Replies are scripted inside the page, so
// each test decides when text, steps and errors arrive.
async function fixture(t,{context:options={},before}={}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-motion-test-'));
  const server=await startServer({port:0,host:'127.0.0.1',dataDir,allowRemote:false,
    sandboxOptions:{execProbe:async()=>({docker:{available:false},wsl:{available:false,distros:[]}})},
    agent:async()=>assert.fail('No cloud calls')});
  const {store,localModels,url}=server;
  await store.updateSettings({activeModel:{type:'gguf',id:'d'.repeat(16)},toolPolicy:'ask'});
  localModels.resolve=async id=>({id,name:'Synthetic GGUF'});
  localModels.streamChat=async opts=>{opts.onDelta('Saved reply');return 'Saved reply'};
  const browser=await launchBrowser();
  t.after(async()=>{
    await browser.close();
    await server.close();
    await fs.rm(dataDir,{recursive:true,force:true,maxRetries:4});
  });
  const context=await browser.newContext({viewport:{width:1200,height:760},serviceWorkers:'block',reducedMotion:'no-preference',...options});
  await context.addInitScript(()=>{
    const original=window.fetch;
    window.fetch=async(target,init)=>{
      if(!window.scripted || !String(target).endsWith('/stream'))return original(target,init);
      const {message}=JSON.parse(init.body);
      return new Response(new ReadableStream({start(controller){
        init.signal.addEventListener('abort',()=>{try{controller.error(new DOMException('Stopped','AbortError'))}catch{}});
        window.emit=event=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(event)+'\n\n'));
        window.emit({type:'meta',title:message.slice(0,30),userMessage:{id:'u-'+Math.random(),role:'user',content:message}});
      }}),{headers:{'Content-Type':'text/event-stream'}});
    };
    // Remember every mark, also those that are gone again after 200 ms.
    window.marks=new Set();
    new MutationObserver(records=>{
      for(const {target,type,addedNodes} of records)for(const node of type==='attributes'?[target]:addedNodes){
        if(node.nodeType===1)for(const n of [node,...node.querySelectorAll('[data-enter],[data-ticked],[data-flash]')])
          if(n.dataset.enter!==undefined || n.dataset.ticked!==undefined || n.dataset.flash!==undefined)window.marks.add(n);
      }
    }).observe(document,{subtree:true,childList:true,attributeFilter:['data-enter','data-ticked','data-flash']});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await before?.({page,server});
  await page.goto(url);
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='');
  const emit=event=>page.evaluate(e=>window.emit(e),event);
  const send=async text=>{
    await page.evaluate(()=>{window.scripted=true;window.marks.clear()});
    await page.fill('#prompt',text);
    await page.press('#prompt','Enter');
    await page.locator('#messages .is-streaming').waitFor();
  };
  const done=async content=>{
    await emit({type:'done',message:{id:'a-'+Math.random(),role:'assistant',content}});
    await page.locator('#messages .is-streaming').waitFor({state:'detached'});
  };
  const marks=()=>page.evaluate(()=>{const names=[...window.marks].map(n=>n.className||n.nodeName);window.marks.clear();return names});
  // Everything on screen is fully visible once the longest motion is over.
  const settled=async()=>{
    const faint=()=>page.evaluate(()=>[...document.querySelectorAll('#messages, #messages *, #chats-list *, .main, .app')]
      .filter(n=>n.checkVisibility() && !n.disabled && (getComputedStyle(n).opacity!=='1' || !['none','matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(n).transform)) && !n.matches('.chat-more'))
      .concat(...document.querySelectorAll('[data-enter],[data-ticked],[data-flash],.chat-ghost')).map(n=>n.className||n.nodeName));
    // Software rendering on a busy PC can be slow, but it has to end.
    for(let i=0;i<20 && (await faint()).length;i++)await page.waitForTimeout(200);
    assert.deepEqual(await faint(),[]);
  };
  return {...server,page,errors,emit,send,done,marks,settled};
}
const later=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('Motion marks only new messages, not an opened chat, a finished reply or a continued view',{timeout:60000},async t=>{
  const {page,send,emit,done,marks,settled,errors}=await fixture(t);
  await send('First question');
  assert.deepEqual((await marks()).filter(name=>/^message /.test(name)),['message user','message assistant is-streaming']);
  await emit({type:'delta',content:'One answer'});
  await page.getByText('One answer').waitFor();
  await settled();
  await marks();
  await done('One answer');
  assert.ok(!(await marks()).some(name=>/^message /.test(name)),'the finished reply does not rise again');
  await send('Second question');
  assert.equal((await marks()).filter(name=>/^message /.test(name)).length,2,'only the new pair');
  await done('Two');
  // Leave and come back: this is a chat that opens, nothing is new.
  await page.evaluate(()=>{window.scripted=false});
  await page.locator('[data-action="new-chat"]').click();
  await page.locator('#empty-state').waitFor();
  await page.fill('#prompt','Real');
  await page.press('#prompt','Enter');
  await page.getByText('Saved reply').waitFor();
  await page.locator('#send-button[data-action="send-message"]').waitFor();
  await page.locator('[data-action="new-chat"]').click();
  await page.locator('#empty-state').waitFor();
  await page.waitForTimeout(250);
  await marks();
  await page.locator('.chat-open',{hasText:'Real'}).click();
  await page.getByText('Saved reply').waitFor();
  assert.deepEqual(await marks(),[]);
  await settled();
  assert.deepEqual(errors,[]);
});

for(const way of ['system','setting'])test('Reduced motion from the '+way+' switches everything off',{timeout:60000},async t=>{
  const {page,send,emit,done,marks,errors}=await fixture(t,{context:{reducedMotion:way==='system'?'reduce':'no-preference'}});
  if(way==='setting')await page.evaluate(()=>{document.documentElement.dataset.motion='reduced'});
  // The older style sheet shortens instead of removing, which nobody can see.
  const moving=()=>page.evaluate(()=>document.getAnimations().filter(a=>a.effect.getComputedTiming().activeDuration>1).map(a=>(a.animationName||a.transitionProperty||'script')+' '+a.effect.target?.className));
  await send('Quiet please');
  assert.deepEqual(await moving(),[]);
  await emit({type:'tool',name:'web_search',callId:'1',status:'running'});
  await page.getByText('Searching the web').waitFor();
  assert.deepEqual(await moving(),[]);
  await page.locator('#messages .activity-bar > summary').click();
  await emit({type:'tool',name:'web_search',callId:'1',status:'done',summary:'Found it'});
  // Text appears whole, without being spread over frames.
  await emit({type:'delta',content:'Word '.repeat(100)+'end'});
  await page.waitForFunction(()=>document.querySelector('.is-streaming .message-content').textContent.endsWith('end'),null,{polling:'raf'});
  assert.deepEqual(await moving(),[]);
  await done('Done');
  await page.locator('#more-options').click();
  assert.deepEqual(await moving(),[]);
  await page.keyboard.press('Escape');
  await page.locator('#sidebar-toggle').click();
  await page.locator('#sidebar-toggle').click();
  await page.locator('[data-action="open-project-dialog"]').first().click();
  assert.deepEqual(await moving(),[]);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#project-dialog').isVisible(),false);
  await page.locator('.chat-item .chat-more').first().click();
  await page.locator('[data-action="delete-chat"]').click();
  await page.locator('#confirm-button').click();
  await page.locator('#toast').getByText('Chat deleted').waitFor();
  assert.deepEqual(await moving(),[]);
  assert.deepEqual(await marks(),[]);
  assert.deepEqual(errors,[]);
});

test('Nothing stays invisible after stop, an error, a chat switch or a hidden window',{timeout:90000},async t=>{
  const {page,send,emit,done,marks,settled,errors}=await fixture(t);
  await send('Stop early');
  await emit({type:'delta',content:'Partial **bold'});
  await page.getByText('Partial').waitFor();
  await page.locator('#send-button').click();
  await page.locator('.stopped-badge').waitFor();
  await settled();
  await send('Break');
  await emit({type:'error',error:'The model went away'});
  await page.getByText('The model went away').waitFor();
  assert.ok((await marks()).some(name=>name.includes('is-error')));
  await settled();
  // Switch away in the middle of the entrance and return while it still runs.
  await send('Keep going');
  await emit({type:'delta',content:'Alpha '});
  await page.locator('#plugins-nav').evaluate(node=>node.click());
  await page.locator('#plugins-screen').waitFor();
  await emit({type:'delta',content:'beta '});
  await page.locator('[data-action="close-plugins"]').click();
  await settled();
  const current=page.locator('.chat-item.is-active');
  assert.equal(await current.count(),1);
  await page.locator('[data-action="new-chat"]').click();
  await page.locator('#empty-state').waitFor();
  await emit({type:'delta',content:'gamma '});
  await marks();
  await page.locator('.chat-open',{hasText:'Keep going'}).click();
  await page.getByText('Alpha beta gamma').waitFor();
  assert.deepEqual((await marks()).filter(name=>/^message/.test(name)),[]);
  await emit({type:'delta',content:'delta'});
  await page.getByText('Alpha beta gamma delta').waitFor();
  await settled();
  // A hidden window starts nothing and rests its clock.
  const hide=value=>page.evaluate(hidden=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:hidden});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await done('Alpha beta gamma delta');
  await settled();
  await hide(true);
  await marks();
  await send('In the tray');
  await emit({type:'tool',name:'read_file',callId:'1',status:'running'});
  const clock=page.locator('.thinking .activity-time');
  await later(2300);
  assert.equal(await clock.textContent(),'','no timer runs while hidden');
  assert.deepEqual(await marks(),[]);
  await hide(false);
  assert.match(await clock.textContent(),/^[23] s$/,'and it is right at once afterwards');
  await emit({type:'delta',content:'Back again'});
  await page.getByText('Back again').waitFor();
  await settled();
  await done('Back again');
  await settled();
  assert.deepEqual(errors,[]);
});

test('The activity line names the step, counts seconds and ticks steps off in place',{timeout:60000},async t=>{
  const {page,send,emit,done,marks,settled,errors}=await fixture(t);
  await send('Check the notes');
  const bar=page.locator('#messages .activity-bar'),title=bar.locator('.activity-title'),clock=bar.locator('.activity-time');
  assert.equal(await title.innerText(),'Thinking');
  await clock.filter({hasText:'1 s'}).waitFor();
  assert.equal(await clock.getAttribute('aria-hidden'),'true','the live region does not read out every second');
  await bar.locator('summary').click();
  for(const [name,label] of [['fetch_page','Reading a web page'],['project_search','Searching'],['project_run','Running a command'],['call_app_action','Running a step'],['project_test','Checking'],['create_file','Writing']]){
    await emit({type:'tool',name,callId:name,status:'running'});
    await title.getByText(label,{exact:true}).waitFor();
    const count=await bar.locator('li').count();
    const kept=count>1 && await bar.locator('li').first().elementHandle();
    await marks();
    await emit({type:'tool',name,callId:name,status:'done',summary:label+' finished'});
    await bar.locator('li[data-status=done]',{hasText:label+' finished'}).waitFor();
    assert.deepEqual(await marks(),['LI'],'one step ticks off');
    if(kept)assert.ok(await kept.evaluate(node=>node.isConnected),'the other steps are not redrawn');
  }
  assert.equal(await title.innerText(),'Thinking');
  assert.match(await bar.locator('li').first().evaluate(node=>node.textContent),/^done · Reading a web page finished$/);
  await emit({type:'progress',text:'Reading matching document passages…'});
  await title.getByText('Reading matching document passages',{exact:true}).waitFor();
  await emit({type:'delta',content:'Fine'});
  await title.getByText('6 steps').waitFor();
  assert.equal(await clock.isVisible(),false);
  await settled();
  await done('Fine');
  assert.equal(await page.locator('.activity-time').count(),0);
  assert.deepEqual(errors,[]);
});

test('Streamed text ends up like the full text, keeps finished blocks and hides half-typed markup',{timeout:90000},async t=>{
  const {page,errors}=await fixture(t);
  const samples=['# Title\n\nSome **bold** and `code` with [a link](https://example.com/a).\n\n- one\n- two\n  - nested\n\n  more of two\n- three\n\n1. first\n2. second\n\nEnd.',
    'Text\n---\nafter\n\n| a | b |\n|---|---|\n| 1 | `x` |\n| 2 | **y** |\n\n```js\nconst a = "|";\n\n- not a list\n```\n\n> quote\n> more\n\nLast 42',
    'Before\n\n<details>\n<summary>More</summary>\n\nInside **here**\n\n</details>\n\nAfter\n\n***\n\n10. ten\n11. eleven 😀😀\n\n```\nopen fence\n1',
    'The year\n1995 was dry\n+ plus\n\n    indented code\n\nA * star and 2 ** 3\n\r\nWindows line\r\n\r\nNext'];
  const results=await page.evaluate(async samples=>{
    const {streamMarkdown}=await import('/motion.js'),{setMarkdown}=await import('/markdown.js');
    const frame=()=>new Promise(requestAnimationFrame);
    const plain=node=>{
      const copy=node.cloneNode(true);
      for(const n of [copy,...copy.querySelectorAll('*')]){n.removeAttribute('data-enter');for(const c of [...n.childNodes])if(c.nodeType===3 && !c.data.trim())c.remove()}
      return copy.innerHTML.trim();
    };
    const out=[];
    let seed=11;
    for(const text of samples)for(const size of [1,3,17,400]){
      const box=document.createElement('div'),full=document.createElement('div');
      document.body.append(box);
      let shown='',raw='';
      for(let at=0;at<text.length;){
        seed=(seed*48271)%2147483647;
        at=Math.min(text.length,at+1+seed%size);
        streamMarkdown(box,text.slice(0,at));
        shown=box.textContent;
        if(/\]\(http|\*\*bold/.test(shown))raw=shown;
        if(size>3)await frame();
      }
      // The held-back end is shown as soon as something follows it.
      for(let n=0;n<400 && !streamMarkdown(box,text+'\n\nZ');n++)await frame();
      setMarkdown(full,text+'\n\nZ');
      out.push({size,same:plain(box)===plain(full),box:plain(box),full:plain(full),raw});
      box.remove();
    }
    const box=document.createElement('div');
    document.body.append(box);
    const all='First paragraph\n\nSecond one grows';
    for(let n=0;n<200 && !streamMarkdown(box,all);n++)await frame();
    const [first,second]=box.children;
    for(let n=0;n<200 && !streamMarkdown(box,all+' longer\n\n```js\nx');n++)await frame();
    const kept=box.children[0]===first && box.children[1]===second && second.textContent==='Second one grows longer';
    // A reply that is already on screen continues, it does not start over.
    const later=document.createElement('div');
    setMarkdown(later,all);
    streamMarkdown(later,all+'!');
    const steps=[document.createElement('div'),0];
    while(!streamMarkdown(steps[0],'word '.repeat(60))){steps[1]++;await frame()}
    return {out,kept,resumed:later.textContent.includes('Second one grows'),marks:later.querySelectorAll('[data-enter]').length,frames:steps[1]};
  },samples);
  for(const item of results.out){
    assert.equal(item.box,item.full,'chunks of up to '+item.size);
    assert.equal(item.raw,'','half-typed markup stays hidden');
  }
  assert.ok(results.kept && results.resumed);
  assert.equal(results.marks,0);
  assert.ok(results.frames>2 && results.frames<40,'a burst is spread over a few frames: '+results.frames);
  assert.deepEqual(errors,[]);
});

test('Finishing a reply keeps the place of someone who scrolled up to read',{timeout:60000},async t=>{
  const {page,send,emit,done}=await fixture(t);
  const text=Array.from({length:60},(_,i)=>'Paragraph '+i).join('\n\n');
  await send('Long one');
  await emit({type:'delta',content:text});
  await page.getByText('Paragraph 59').waitFor();
  const top=()=>page.locator('#chat-scroll').evaluate(node=>Math.round(node.scrollTop));
  await page.locator('#chat-scroll').evaluate(node=>{node.scrollTop=300});
  await done(text);
  assert.equal(await top(),300);
  await send('And another');
  assert.ok(await page.locator('#chat-scroll').evaluate(node=>node.scrollHeight-node.scrollTop-node.clientHeight<2),'a new message is always in view');
});

test('Dialogs trap and return focus, and a closed one never blocks the next click',{timeout:60000},async t=>{
  const {page,errors}=await fixture(t);
  const opener=page.locator('.section-head [data-action="open-project-dialog"]');
  await opener.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.activeElement.id==='project-name');
  await page.keyboard.type('Garden');
  for(let i=0;i<8;i++){
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement===document.body || !!document.activeElement.closest('#project-dialog')),'focus stays inside');
  }
  assert.equal(await page.inputValue('#project-name'),'Garden','typing during the entrance is not lost');
  await page.keyboard.press('Escape');
  const after=await page.evaluate(()=>({open:document.getElementById('project-dialog').open,back:document.activeElement.dataset.action,
    seen:document.getElementById('project-dialog').checkVisibility({visibilityProperty:true}),
    hit:document.elementFromPoint(innerWidth/2,innerHeight/2).closest('dialog')?.id??null}));
  assert.deepEqual(after,{open:false,back:'open-project-dialog',seen:false,hit:null});
  // Open and close again at once: the last call wins.
  await page.evaluate(()=>{const d=document.getElementById('project-dialog');d.showModal();d.close();d.showModal()});
  await page.waitForFunction(()=>{const d=document.getElementById('project-dialog');return d.open && getComputedStyle(d).opacity==='1'});
  await page.keyboard.press('Escape');
  await page.locator('#composer-plus').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#composer-menu').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'composer-plus');
  assert.deepEqual(errors,[]);
});

test('Sidebar chats move for one change only, and starting up is calm and never blank',{timeout:60000},async t=>{
  const {page,errors,url}=await fixture(t,{before:async({server})=>{for(let i=0;i<5;i++)await server.store.createChat()}});
  const moves=()=>page.evaluate(()=>document.querySelectorAll('#chats-list').length && document.getAnimations().filter(a=>a.effect.target?.matches?.('.chat-item,.chat-ghost')).length);
  assert.equal(await moves(),0);
  await page.locator('[data-action="new-chat"]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.chat-item').length===6,null,{polling:'raf'});
  assert.equal(await moves(),6,'the new row slides in and the others make room');
  await page.waitForFunction(()=>!document.getAnimations().some(a=>a.effect.target?.matches?.('.chat-item')));
  await page.locator('#search-chats-button').click();
  await page.fill('#chat-search','zzz');
  await page.getByText('No matching chats').waitFor();
  assert.equal(await moves(),0);
  // Saved data that never arrives must not leave the window black.
  const slow=await page.context().newPage();
  await slow.route('**/api/chats',()=>{});
  await slow.goto(url);
  await slow.waitForFunction(()=>getComputedStyle(document.querySelector('.app')).opacity==='1',null,{timeout:3000});
  assert.equal(await slow.evaluate(()=>document.documentElement.dataset.ready),undefined);
  assert.deepEqual(errors,[]);
});
