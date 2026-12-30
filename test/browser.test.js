import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {startServer} from '../server/index.js';
import {BrowserTask} from '../server/browser.js';
import {BrowserSessions, browserRequest} from '../server/browser-sessions.js';
import {workEvidence,confirmActions} from '../server/work-evidence.js';

const url='https://192.0.2.31/';
const fixture='<title>Catalog</title><h1>First section</h1>'+
  '<form onsubmit="event.preventDefault();document.querySelector(\'p\').textContent=qty.value+fruit.value">'+
  '<label for="qty">Quantity</label><input id="qty"><input type="password" placeholder="Password">'+
  '<select id="fruit" aria-label="Fruit"><option>Apple</option><option>Pear</option></select>'+
  '<button>Show</button></form><p></p><a href="/next">Next</a><div style="height:940px"></div>'+
  '<h2>More products</h2><div style="height:960px"></div><button>Bottom</button>';

// The browser never needs DNS or a network response. Only the production
// URL validator sees the reserved example address.
class FixtureBrowser extends BrowserTask {
  async start() {
    await super.start();
    await this.context.route('**/*',route=>route.request().url()===url+'broken'?route.abort():route.fulfill({contentType:'text/html',
      body:route.request().url()===url?fixture:'<title>Details</title><h1>Product details</h1>'}));
  }
}

test('browser commands are explicit or bound to an active page',()=>{
  assert.equal(browserRequest('click 1'),null);
  assert.equal(browserRequest('go back'),null);
  assert.equal(browserRequest('open a document',true),null);
  assert.equal(browserRequest('https://example.com',true),null);
  assert.equal(browserRequest('Open https://example.com').args.action,'open');
  assert.equal(browserRequest('/browse close').close,true);
  assert.deepEqual(browserRequest('/browse new '+url).args,{action:'new_tab',url});
  assert.deepEqual(browserRequest('/browse new tab 4').args,{action:'new_tab',control:4});
  assert.deepEqual(browserRequest('/browse tab 2').args,{action:'switch_tab',tab:2});
  assert.deepEqual(browserRequest('/browse close tab').args,{action:'close_tab'});
  assert.equal(browserRequest('close tab',true),null);
  assert.equal(browserRequest('scroll down',true).args.direction,'down');
  assert.equal(browserRequest('click button 5',true).args.control,5);
  assert.deepEqual(browserRequest('/browse fill 1 two words').args,{action:'fill',control:1,text:'two words'});
  assert.deepEqual(browserRequest('/browse clear 1').args,{action:'clear',control:1});
  assert.deepEqual(browserRequest('/browse check 3').args,{action:'check',control:3});
  assert.deepEqual(browserRequest('Uncheck checkbox 2',true).args,{action:'uncheck',control:2});
  assert.equal(browserRequest('check 3',true),null);
  assert.equal(browserRequest('clear field 1'),null);
  assert.deepEqual(browserRequest('/browse wait Order ready').args,{action:'wait',text:'Order ready'});
  assert.deepEqual(browserRequest('wait for "New results" on this page',true).args,{action:'wait',text:'New results'});
  assert.equal(browserRequest('wait for "New results" on this page'),null);
  assert.equal(browserRequest('wait for my reply',true),null);
  assert.match(browserRequest('/browse wait').reply,/browse wait/);
  assert.match(browserRequest('/browse nonsense').reply,/example.com/);
});

test('verified browser forms preserve checkbox intent and avoid exposing prior field contents',{timeout:90000},async t=>{
  const task=new FixtureBrowser();
  t.after(()=>task.close());
  const act=args=>task.act(task.describe(args));
  await act({action:'open',url});
  await task.page.setContent([
    '<label><input id="pickup" type="checkbox" onclick="this.dataset.calls=Number(this.dataset.calls||0)+1">Pickup</label>',
    '<span id="enabled">Notifications</span><button role="switch" aria-labelledby="enabled" aria-checked="false"',
    ' onclick="this.setAttribute(\'aria-checked\',String(this.getAttribute(\'aria-checked\')!==\'true\'))"></button>',
    '<label><input type="radio" name="size" checked>Small</label><label><input type="radio" name="size">Large</label>',
    '<label>Memo<input id="memo" value="prior-private-token"></label>',
    '<select aria-label="Choice"><option>First</option><option selected>Second</option></select>',
    '<input aria-label="Secret" type="password" role="switch" aria-checked="false">'
  ].join(''));
  const initial=await act({action:'read'});
  assert.match(initial.text,/checkbox Pickup \(unchecked\)/);
  assert.match(initial.text,/switch Notifications \(unchecked\)/);
  assert.match(initial.text,/selected Second/);
  assert.equal(task.details.controls.length,6);
  assert.doesNotMatch(initial.text+JSON.stringify(task.details),/prior-private-token|Secret/);
  assert.throws(()=>task.describe({action:'uncheck',control:3}),/another radio/);
  assert.throws(()=>task.describe({action:'check',control:5}),/checkbox/);
  assert.throws(()=>task.describe({action:'clear',control:4}),/editable/);
  assert.equal(task.describe({action:'check',control:1}).current_state,'unchecked');
  await act({action:'check',control:1});
  const twice=await act({action:'check',control:1});
  assert.match(twice.summary,/Verified check/);
  assert.match(twice.text,/Pickup \(checked\)/);
  assert.equal(await task.page.locator('#pickup').getAttribute('data-calls'),'1');
  const pending=task.describe({action:'click',control:1});
  assert.equal(pending.action,'uncheck');
  await task.page.locator('#pickup').evaluate(node=>node.checked=false);
  await assert.rejects(task.act(pending),/control changed/);
  assert.equal(await task.page.locator('#pickup').getAttribute('data-calls'),'1');
  await act({action:'read'});
  assert.match((await act({action:'check',control:2})).text,/Notifications \(checked\)/);
  assert.match((await act({action:'uncheck',control:2})).text,/Notifications \(unchecked\)/);
  assert.match((await act({action:'check',control:4})).text,/Small \(unchecked\)[\s\S]*Large \(checked\)/);
  const stale=task.describe({action:'enter',control:5});
  assert.doesNotMatch(JSON.stringify(stale),/prior-private-token/);
  await task.page.locator('#memo').fill('changed elsewhere');
  await assert.rejects(task.act(stale),/control changed/);
  await act({action:'read'});
  await act({action:'clear',control:5});
  assert.equal(await task.page.locator('#memo').inputValue(),'');
  await act({action:'select',control:6,text:'First'});
  assert.equal(task.details.controls[5].selected,'First');
});

test('browser form verification fails when a site rolls back a change or ignores a switch',{timeout:60000},async t=>{
  const task=new FixtureBrowser();
  t.after(()=>task.close());
  const act=args=>task.act(task.describe(args));
  await act({action:'open',url});
  await task.page.setContent('<input aria-label="Test" oninput="setTimeout(()=>this.value=\'private-after-reset\',40)">'+
    '<button role="switch" aria-checked="false" onclick="this.dataset.clicks=Number(this.dataset.clicks||0)+1">Ignored</button>'+
    '<select aria-label="Option" onchange="this.selectedIndex=0"><option>A</option><option>B</option></select>');
  for(const args of [{action:'fill',control:1,text:'hello'},{action:'check',control:2},{action:'select',control:3,text:'B'}]){
    await act({action:'read'});
    await assert.rejects(act(args),error=>{
      assert.match(error.message,/did not keep/);
      assert.doesNotMatch(error.message,/private-after-reset/);
      return true;
    });
  }
  assert.equal(await task.page.locator('button').getAttribute('data-clicks'),'1');
});

test('browser task evidence requires the requested tab, link control and wait text',()=>{
  const items=workEvidence('/browse new 4\n/browse tab 1\n/browse wait Price ready');
  assert.equal(items.length,3);
  const confirm=args=>confirmActions(items,'browser_action',args);
  confirm({action:'new_tab',control:2});
  confirm({action:'switch_tab',tab:3});
  confirm({action:'wait',text:'Loading'});
  assert.ok(items.every(i=>!i.done));
  confirm({action:'new_tab',control:4});
  confirm({action:'switch_tab',tab:1});
  confirm({action:'wait',text:'Price ready'});
  assert.ok(items.every(i=>i.done));
});

test('browser tabs preserve page state, verify links and reject stale destinations without closing another page',{timeout:90000},async t=>{
  const task=new FixtureBrowser();
  t.after(()=>task.close());
  const act=args=>task.act(task.describe(args));
  await act({action:'open',url});
  assert.throws(()=>task.describe({action:'new_tab',control:1}),/Choose a link/);
  assert.throws(()=>task.describe({action:'new_tab',control:4,url}),/not both/);
  assert.throws(()=>task.describe({action:'close_tab'}),/last tab/);
  await act({action:'fill',control:1,text:'77'});
  const first=task.page;
  const pending=task.describe({action:'new_tab',control:4});
  await first.locator('a').evaluate(node=>{node.href='/changed';node.target='_blank';node.onclick=()=>{document.title='Clicked'}});
  await assert.rejects(task.act(pending),/control changed/i);
  assert.equal(task.tabs.size,1);
  await act({action:'read'});
  const link=task.describe({action:'click',control:4});
  assert.equal(link.action,'new_tab');
  assert.equal(link.href,url+'changed');
  const second=await task.act(link);
  assert.match(second.text,/Product details/);
  assert.match(second.text,/2 192\.0\.2\.31 \(active\)/);
  assert.doesNotMatch(second.text,/First section|Quantity/);
  assert.equal(await first.title(),'Catalog');
  assert.deepEqual(task.details.tabs.map(t=>t.title),['Catalog','Details']);
  assert.deepEqual((await task.preview()).tabs.map(t=>[t.id,t.active]),[[1,false],[2,true]]);
  const switchPlan=task.describe({action:'switch_tab',tab:1});
  const closePlan=task.describe({action:'close_tab'});
  assert.equal(closePlan.destination,url);
  await first.evaluate(()=>history.pushState({},'','/updated?hidden=old'));
  await assert.rejects(task.act(switchPlan),/tab changed/);
  await assert.rejects(task.act(closePlan),/tab changed/);
  assert.equal(task.tabs.size,2);
  assert.doesNotMatch((await act({action:'read'})).text,/hidden=old/);
  assert.equal(task.details.tabs[0].title,'');
  await act({action:'switch_tab',tab:1});
  assert.equal(task.page,first);
  assert.equal(await task.page.locator('#qty').inputValue(),'77');
  await assert.rejects(act({action:'new_tab',url:'http://127.0.0.1/test'}),/Local network/);
  await assert.rejects(act({action:'new_tab',url:url+'broken'}),/Browser step failed/);
  assert.equal(task.page,first);
  assert.equal(task.tabs.size,2);
  await act({action:'read'});
  await act({action:'switch_tab',tab:2});
  await act({action:'close_tab'});
  assert.equal(task.page,first);
  assert.equal(task.tabs.size,1);
  assert.throws(()=>task.describe({action:'switch_tab',tab:2}),/different tab/);
  await act({action:'new_tab',url});
  assert.ok(task.tab>2);
  assert.equal(await task.page.locator('#qty').inputValue(),'');
  const third=task.tab;
  await act({action:'switch_tab',tab:1});
  await act({action:'new_tab',url:url+'details'});
  assert.equal(task.describe({action:'close_tab'}).return_to_tab,1);
  await act({action:'close_tab'});
  assert.equal(task.page,first);
  assert.ok(task.tabs.has(third));
  await task.close();
  assert.ok(first.isClosed());
  assert.equal(task.tabs.size,0);
});

test('visible text, exact control identity, select, enter, find and history in an isolated browser',{timeout:120000},async t=>{
  const task=new FixtureBrowser();
  t.after(()=>task.close());
  const act=args=>task.act(task.describe(args));
  await assert.rejects(act({action:'open',url:'http://127.0.0.1/'}),/Local network/);
  assert.throws(()=>task.describe({action:'open',url:'https://user:secret@example.com/'}),/credentials/);
  const initial=await act({action:'open',url});
  assert.match(initial.text,/First section/);
  assert.doesNotMatch(initial.text,/More products|Password|Bottom/);
  const view=await task.preview();
  assert.match(view.image,/^data:image\/jpeg;base64,/);
  assert.deepEqual(view.controls.map(c=>c.label),['Quantity','Fruit','Show','Next']);
  for (const {box} of view.controls) {
    assert.ok(box?.length===4 && box.every(n=>n>=0 && n<=1));
    assert.ok(box[2]>0 && box[3]>0);
  }
  assert.throws(()=>task.describe({action:'select',control:2,text:'Not found'}),/listed options/);
  assert.throws(()=>task.describe({action:'fill',control:3,text:'hello'}),/editable/);
  await act({action:'fill',control:1,text:'78'});
  await act({action:'select',control:2,text:'Pear'});
  const result=await act({action:'enter',control:1});
  assert.match(result.text,/78Pear/);
  const approved=task.describe({action:'click',control:3});
  await task.page.locator('button').first().evaluate(button=>button.replaceWith(button.cloneNode(true)));
  await assert.rejects(task.act(approved),/control changed/i);
  await act({action:'read'});
  assert.match((await act({action:'click',control:4})).text,/Product details/);
  assert.match((await act({action:'back'})).text,/First section/);
  assert.match((await act({action:'forward'})).text,/Product details/);
  await act({action:'back'});
  const down=await act({action:'scroll',direction:'down'});
  assert.match(down.text,/More products/);
  assert.doesNotMatch(down.text,/First section/);
  assert.match((await act({action:'find',text:'bottom'})).text,/Bottom/);
  await assert.rejects(act({action:'find',text:'nonexistent'}),/No matching/);
});

test('wait reads delayed text and new controls without replaying the action or accepting hidden results',{timeout:60000},async t=>{
  const task=new FixtureBrowser();
  t.after(()=>task.close());
  const act=args=>task.act(task.describe(args));
  await act({action:'open',url});
  assert.throws(()=>task.describe({action:'wait',text:' '}),/250/);
  assert.throws(()=>task.describe({action:'wait',text:'x'.repeat(251)}),/250/);
  await task.page.evaluate(()=>{
    document.body.innerHTML='<div style="opacity:0"><span>Results ready</span></div>'+
      '<div hidden>Results ready</div><button>Calculate</button><div style="height:1800px"></div>';
    document.querySelector('button').onclick=()=>{
      document.body.dataset.clicks=String(1+Number(document.body.dataset.clicks||0));
      setTimeout(()=>document.body.insertAdjacentHTML('beforeend',
        '<div>Results <strong>ready</strong></div><button>View details</button>'),550);
    };
  });
  const start=await act({action:'read'});
  assert.doesNotMatch(start.text,/Results ready/);
  const clicked=await act({action:'click',control:1});
  assert.doesNotMatch(clicked.text,/View details/);
  const waited=await act({action:'wait',text:'RESULTS ready'});
  assert.match(waited.summary,/Found the requested text/);
  assert.match(waited.text,/Results\s+ready/);
  assert.match(waited.text,/View details/);
  assert.equal(await task.page.locator('body').getAttribute('data-clicks'),'1');
  assert.equal(task.describe({action:'click',control:1}).label,'View details');
  await act({action:'click',control:1});
  // A transient match that disappears between the wait and the snapshot
  // must not be reported to the model as a verified result.
  const snapshot=task.snapshot.bind(task);
  task.snapshot=async()=>{
    await task.page.locator('strong').evaluate(node=>node.remove());
    return snapshot();
  };
  await assert.rejects(act({action:'wait',text:'Results ready'}),/no longer in view/);
  task.snapshot=snapshot;
  task.waitMs=380;
  await assert.rejects(act({action:'wait',text:'absent'}),/did not appear in time.*browse read/);
  task.waitMs=5000;
  await task.page.evaluate(()=>{setTimeout(()=>history.pushState({},'','/different'),180)});
  await assert.rejects(act({action:'wait',text:'absent'}),/page changed/);
  await act({action:'read'});
  const waiting=assert.rejects(act({action:'wait',text:'absent'}),/Browser step failed/);
  await wait(100);
  await task.close();
  await waiting;
});

function dummy(log) {
  return {
    describe:args=>({...args}),
    async act(args){log.push(args.action);return {text:'Page only',summary:'Viewed example'}},
    async preview(){return {url,title:'Page only',text:'View content',image:'local-only',controls:[]}},
    async close(){log.push('close')}
  };
}

test('session expiry, cancellation, stale approvals and control reuse',async()=>{
  const log=[];
  const sessions=new BrowserSessions({create:()=>dummy(log),idleMs:50});
  const start=()=>sessions.turn('a','model',new AbortController().signal);
  const first=start();
  const approved=first.plan({action:'open',url},true);
  const concurrent=first.plan({action:'open',url},true);
  const view=(await approved.run()).artifact.browser;
  await assert.rejects(concurrent.run(),/current/);
  await first.release();
  assert.ok(sessions.preview(view.id).active);
  assert.throws(()=>sessions.turn('a','other',new AbortController().signal),/current/);
  const next=start();
  assert.throws(()=>next.plan({action:'click',control:1},false),/Read the page/);
  assert.throws(()=>next.plan({action:'switch_tab',tab:1},false),/Read the page/);
  assert.throws(()=>next.plan({action:'new_tab',control:4},false),/Read the page/);
  assert.throws(()=>next.plan({action:'wait',text:'Details'},false),/Read the page/);
  const read=next.plan({action:'read'},false);
  await sessions.reset();
  await assert.rejects(read.run(),/current/);
  assert.ok(!sessions.preview(view.id).active);
  const expiring=start();
  await expiring.plan({action:'open',url},true).run();
  await expiring.release();
  await wait(105);
  assert.equal(sessions.pages.size,0);
  const stop=new AbortController();
  const cancelled=sessions.turn('a','model',stop.signal);
  await cancelled.plan({action:'open',url},true).run();
  stop.abort();
  await cancelled.release();
  assert.equal(sessions.pages.size,0);
  assert.deepEqual(log,['open','close','open','close','open','close']);
});

async function setup(t,create) {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-pages-'));
  const calls=[];
  const app=await startServer({port:0,dataDir,browserOptions:{create},agent:async req=>{
    calls.push(req);
    req.onDelta('Fixture answer');
  }});
  t.after(async()=>{await app.close();await fs.rm(dataDir,{recursive:true,force:true})});
  const {store,localModels}=app;
  const model={type:'gguf',id:'b'.repeat(16)};
  await store.updateSettings({activeModel:model,toolPolicy:'ask'});
  localModels.resolve=async id=>({name:'fixture.gguf',id});
  const chat=await store.createChat();
  const assistant=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  const routes=['/api/chat/'+chat.id+'/stream','/api/assistant-chats/'+assistant.id+'/stream'];
  const post=(route,body)=>fetch(app.url+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    signal:AbortSignal.timeout(85000)});
  const preview=async id=>(await fetch(app.url+'/api/browser/'+id)).json();
  async function send(message,{pageId,mode=0,allow=true,review}={}) {
    const expectedModel=(await store.getRawSettings()).activeModel;
    const res=await post(routes[mode],{message,pageId,expectedModel});
    if (!res.ok) return {status:res.status,...await res.json()};
    const approvals=[];
    let buffer='',last;
    for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
      const lines=(buffer+part).split('\n');buffer=lines.pop();
      for (const line of lines.filter(l=>l.startsWith('data: '))) {
        last=JSON.parse(line.slice(6));
        if (last.type==='approval') {
          const {approval}=last;
          approvals.push(approval);
          assert.equal(approval.name,'browser_action');
          await review?.(approval);
          assert.ok((await post('/api/tool-approvals/'+approval.id,{approved:allow})).ok);
        }
      }
    }
    return {...last,approvals,view:last.message?.artifacts?.[0]?.browser?.id};
  }
  return {send,preview,calls,store,localModels,chat,assistant,base:app.url};
}

test('a multi-message chat edits a real synthetic page and the model reads the same page after approval',{timeout:150000},async t=>{
  const {send,preview,store,localModels,chat}=await setup(t,()=>new FixtureBrowser());
  const opened=await send('Open '+url);
  assert.equal(opened.approvals.length,1);
  assert.equal((await preview(opened.view)).title,'Catalog');
  assert.equal((await send('/browse click 3',{mode:1,pageId:opened.view})).status,409);
  const filled=await send('/browse fill 1 1879',{pageId:opened.view});
  assert.equal(filled.approvals[0].args.label,'Quantity');
  assert.ok(!JSON.stringify(await store.getChat(chat.id)).includes('1879'));
  assert.equal((await preview(opened.view)).active,false);
  assert.equal((await send('/browse click 3',{pageId:opened.view})).status,409);
  const chosen=await send('/browse select 2 Pear',{pageId:filled.view});
  const denied=await send('Click 3',{allow:false});
  assert.equal(denied.message.steps[0].status,'skipped');
  assert.doesNotMatch((await preview(chosen.view)).text,/1879Pear/);
  const shown=await send('Click 3',{pageId:chosen.view});
  assert.match((await preview(shown.view)).text,/1879Pear/);
  let input;
  localModels.streamChat=async turn=>{
    input=turn;
    const page=await turn.executeTool('browser_action',{action:'read'},'call-1');
    if (page.text.includes('1879Pear')) turn.onDelta('Found the requested result');
  };
  const follow=await send('What did it show on the site?');
  assert.equal(follow.message.content,'Found the requested result');
  assert.match(input.systemPrompt,/page is open/);
  assert.doesNotMatch(JSON.stringify(input.messages),/1879Pear|192\.0\.2\.31/);
  assert.equal(follow.approvals[0].args.action,'read');
  const history=JSON.stringify(await store.getChat(chat.id));
  assert.doesNotMatch(history,/data:image\/jpeg|1879Pear|First section/);
  assert.match((await send('/browse close',{pageId:follow.view})).message.content,/Closed/);
  assert.equal((await preview(follow.view)).active,false);
});

test('chat tab actions follow approval, isolate chats and allow model comparison after reading',{timeout:90000},async t=>{
  const {send,preview,localModels,store,chat}=await setup(t,()=>new FixtureBrowser());
  const opened=await send('/browse new '+url);
  const denied=await send('/browse new 4',{allow:false,pageId:opened.view});
  assert.equal(denied.approvals[0].args.href,url+'next');
  assert.equal((await preview(opened.view)).tabs.length,1);
  const next=await send('/browse new 4',{pageId:opened.view});
  assert.equal((await preview(next.view)).tabs.length,2);
  assert.equal((await send('/browse tab 1',{pageId:opened.view})).status,409);
  assert.equal((await send('/browse tab 1',{mode:1,pageId:next.view})).status,409);
  const keep=await send('/browse close tab',{pageId:next.view,allow:false});
  assert.equal(keep.approvals[0].args.active_tab,2);
  assert.equal(keep.approvals[0].args.return_to_tab,1);
  assert.equal((await preview(next.view)).tabs.length,2);
  localModels.streamChat=async turn=>{
    const b=await turn.executeTool('browser_action',{action:'read'},'read');
    const a=await turn.executeTool('browser_action',{action:'switch_tab',tab:1},'switch');
    if(b.text.includes('Product details') && a.text.includes('First section'))turn.onDelta('Compared both pages.');
  };
  const compare=await send('Compare both tabs.');
  assert.equal(compare.message.content,'Compared both pages.');
  assert.deepEqual(compare.approvals.map(a=>a.args.action),['read','switch_tab']);
  assert.equal(compare.approvals[1].args.destination,url);
  const back=await send('/browse close tab',{pageId:compare.view});
  assert.equal((await preview(back.view)).title,'Details');
  assert.equal((await preview(back.view)).tabs.length,1);
  await send('/browse close',{pageId:back.view});
  assert.equal((await preview(back.view)).active,false);
  assert.doesNotMatch(JSON.stringify(await store.getChat(chat.id)),/data:image\/jpeg|First section|Product details/);
});

test('assistant pages, disabling tools, model switches and chat deletion discard browser state',async t=>{
  const log=[];
  const {send,preview,calls,store,base,assistant}=await setup(t,()=>dummy(log));
  const start=()=>send('/browse '+url,{mode:1});
  const first=await start();
  assert.ok((await preview(first.view)).active);
  await store.setToolEnabled('browser',false);
  assert.equal((await preview(first.view)).active,false);
  assert.match((await start()).message.content,/disabled/);
  await store.setToolEnabled('browser',true);
  const second=await start();
  await store.updateSettings({activeModel:{type:'agent'}});
  assert.equal((await preview(second.view)).active,false);
  const third=await start();
  assert.equal(calls.length,0);
  await send('What did we discuss?',{mode:1});
  assert.doesNotMatch(JSON.stringify(calls[0].input),/192\.0\.2\.31|Page only|View content/);
  assert.ok((await preview(third.view)).active);
  const revoke=await send('/browse read',{mode:1,review:()=>store.updateSettings({toolPolicy:'off'})});
  assert.match(revoke.error,/blocked/);
  assert.equal((await preview(third.view)).active,false);
  await store.updateSettings({toolPolicy:'ask'});
  const fourth=await start();
  assert.ok((await fetch(base+'/api/assistant-chats/'+assistant.id,{method:'DELETE'})).ok);
  assert.equal((await preview(fourth.view)).active,false);
});
