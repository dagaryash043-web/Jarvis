import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import {unzipSync,zipSync,strFromU8,strToU8} from 'fflate';
import {editOffice} from '../server/office-edit.js';
import {calculate,calculationReport,localAnswer,runtimeRequest,runtimeAnswer} from '../server/answers.js';
import {startServer} from '../server/index.js';
import {fileAction,workspaceFile} from '../server/workspace.js';
import {documentText,parseFiles,renderFile} from '../server/documents.js';
import {documentSearch} from '../server/document-search.js';
import {searchIntent} from '../server/chat-search.js';
import {runAgent,agentInput} from '../server/codex-agent.js';
import {buildToolDefinitions} from '../server/tools.js';
import {LocalModels,chatFormat,generationMeter,shortenedHistory,replyStream} from '../server/local-models.js';
import {thoughtLimit,cloudThinking} from '../server/thinking.js';
import {actionRequest,draftRequest} from '../server/requests.js';
import {runCode} from '../server/code-runner.js';
import {BrowserTask} from '../server/browser.js';
import {bindWindow,parseComputerCommand} from '../server/computer.js';
import {readFixture,verifyFixture} from '../qa/deepseek.js';
import {workspaceList} from '../server/workspace.js';

test('offline check of OpenCode fixture validation, saved workbook totals and PDF page order',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-qa-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const data={rows:[['East','0.1'],['West','-4.50'],['East','0.2'],['West','3.40']],
    sums:{East:'0.3',West:'-1.1'},order:[2,1,3,2],expected:['Pine','Oak','Birch','Pine']};
  const parsed=readFixture(JSON.stringify({type:'text',part:{text:JSON.stringify(data)}}));
  await verifyFixture(parsed,root);
  await assert.rejects(verifyFixture({...parsed,order:[2,1,4,3]},root));
  await assert.rejects(verifyFixture({...parsed,sums:{East:'1.25'}},root),/Incorrect DeepSeek total/);
  assert.throws(()=>readFixture(JSON.stringify({type:'error',error:{status:429,retryAfterMs:3669000}})),/limit reached/);
  assert.throws(()=>readFixture(JSON.stringify({type:'tool_use'})),/Unexpected tool/);
});

// Gemini Helium Extra High generated these cases in a project-free Antigravity
// chat. Replay locally so the suite never depends on an account or its quota.
const heliumCases=[
  {rows:[['East','25.75'],['West','0.1'],['East','-25.75'],['West','0.2']],
    sums:{East:'0',West:'0.3'},order:[3,1,2,1],expected:['Birch','Oak','Pine','Oak']},
  {rows:[['West','-18.45'],['East','14.23'],['West','0.1'],['East','0.35']],
    sums:{East:'14.58',West:'-18.35'},order:[2,3,1,2],expected:['Pine','Birch','Oak','Pine']},
  {rows:[['East','999999.89'],['West','500.42'],['East','0.1'],['West','-120.17']],
    sums:{East:'999999.99',West:'380.25'},order:[1,3,2,3],expected:['Oak','Birch','Pine','Birch']}
];
for(const [i,data] of heliumCases.entries()){
  const scenario=['zero balance','negative total','large decimals'][i];
  test('Gemini Helium replay: '+scenario+', repeated PDF page '+(i+1)+' and both chats',async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-helium-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
    await verifyFixture(data,root,'Gemini Helium');
  });
}

test('saved file picker lists only supported, available single-link files without their contents',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-saved-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fileAction('create_file',{name:'Share.txt',content:'Synthetic private entry'},root);
  const dir=path.join(root,'workspace');
  await fs.writeFile(path.join(dir,'Empty.txt'),'');
  await fs.writeFile(path.join(dir,'Ignore.exe'),'unsupported');
  await fs.writeFile(path.join(dir,'Second.txt'),'hard link');
  await fs.link(path.join(dir,'Second.txt'),path.join(dir,'Linked.txt'));
  const files=await workspaceList(root);
  assert.deepEqual(files.map(file=>file.name),['Share.txt']);
  assert.equal((await fileAction('list_files',{},root)).text,'Share.txt');
  assert.deepEqual(Object.keys(files[0]).sort(),['bytes','modified','name']);
  assert.equal(files[0].bytes,23);
});

test('local document lookup preserves real PDF page boundaries and counts matches across files',async()=>{
  const {default:PDFDocument}=await import('pdfkit');
  const pdf=new PDFDocument();
  const chunks=[];
  const finished=new Promise((resolve,reject)=>pdf.on('data',chunk=>chunks.push(chunk)).on('end',resolve).on('error',reject));
  pdf.text('First page only');
  pdf.addPage().text('Copper valve 194');
  pdf.end();
  await finished;
  const docs=await parseFiles([{name:'Parts.pdf',base64:Buffer.concat(chunks).toString('base64')},
    {name:'Parts.txt',base64:Buffer.from('A\nCopper valve 195').toString('base64')}],null,{forSearch:true});
  const {report}=documentSearch(docs,'copper valve',false);
  assert.match(report,/2 matches · Showing 2/);
  assert.match(report,/Parts\.pdf · Page 2 · Line 1[\s\S]*194/);
  assert.match(report,/Parts\.txt · Line 2[\s\S]*195/);
  assert.doesNotMatch(report,/First page/);
  const answer=documentSearch(docs,'Copper valve?',true);
  assert.doesNotMatch(answer.prompt,/First page/);
  assert.match(answer.checked('Copper valve 195 [1].'),/could not verify/);
  assert.match(answer.checked('Copper valve 195 [2].'),/^Copper valve 195/);
});

test('desktop input is bound to a previously listed target and exact action',()=>{
  const windows = [{pid:14,title:'Untitled - Editor'}];
  assert.throws(()=>bindWindow([],{pid:14}),/List windows/);
  assert.throws(()=>bindWindow(windows,{pid:22}),/List windows/);
  const bound=bindWindow(windows,{pid:14,windowTitle:'wrong',keys:'ctrl+s'});
  assert.deepEqual(bound,{pid:14,windowTitle:'Untitled - Editor',keys:'ctrl+s'});
  assert.deepEqual(parseComputerCommand('type @14 some text').params,{pid:14,text:'some text'});
  assert.deepEqual(parseComputerCommand('key @14 ctrl+s').params,{pid:14,keys:'ctrl+s'});
  assert.deepEqual(parseComputerCommand('click @14 10 20').params,{pid:14,x:10,y:20,button:'left',double:false});
  assert.throws(()=>parseComputerCommand('type somewhere'),/target/);
  for(const tool of buildToolDefinitions({'computer-use':true})) {
    if(['computer_click','computer_type','computer_key'].includes(tool.function.name))
      assert.ok(tool.function.parameters.required.includes('pid'));
  }
});

test('generation timing excludes approval waits once even when two tool calls overlap',async()=>{
  const stats={outputTokens:0};
  let now=0;
  const meter=generationMeter(stats,()=>now);
  const gate=Promise.withResolvers();
  now=300;
  const first=meter.duringTool(()=>gate.promise);
  assert.equal(stats.waitingForTool,true);
  now=500;
  await meter.duringTool(async()=>{now=800});
  assert.equal(stats.waitingForTool,true);
  now=5300;
  gate.resolve();await first;
  now=5500;
  meter.onToken([1]);
  assert.equal(stats.firstTokenMs,500);
  assert.equal(stats.wallFirstTokenMs,5500);
  await assert.rejects(meter.duringTool(async()=>{now=6900;throw Error('denied')}));
  now=7100;
  meter.onToken([2,3,4,5]);
  assert.equal(stats.toolMs,6400);
  assert.equal(stats.tokensPerSecond,20);
  assert.equal(stats.waitingForTool,false);
});

test('continuing a local reply excludes the supplied prefix from text and token speed',()=>{
  const tokens=[],text=[];
  const reply=replyStream('One, ',{onToken:batch=>tokens.push(...batch)},chunk=>text.push(chunk));
  reply.onToken([1,2]);
  reply.onTextChunk('One, ');
  reply.onToken([3,4]);
  reply.onTextChunk('two');
  assert.equal(reply.finish('One, two'),'two');
  assert.deepEqual(text,['two']);
  assert.deepEqual(tokens,[3,4]);
  assert.equal(replyStream('One, ',{},null).finish('One, two'),'two');
  assert.equal(replyStream('One, ',{},null).finish('One, '),'');
});

test('context warnings compare the evaluated turns including shortened user text',()=>{
  const prior=[{type:'user',text:'old request'},{type:'model',response:['First',' answer']}];
  const window=[{type:'system',text:'private'},prior[0],{type:'model',response:['First answer']},
    {type:'user',text:'new request'},{type:'model',response:['Response']}];
  assert.equal(shortenedHistory(window,prior,'new request'),false);
  assert.equal(shortenedHistory(window.slice(3),prior,'new request'),true);
  assert.equal(shortenedHistory(window,prior,'new request with attachment'),true);
  assert.equal(shortenedHistory(window.with(2,{type:'model',response:['answer']}),prior,'new request'),true);
});

test('Muse session retains context readings across reset and internal review without counting prior text',async t=>{
  // Use the installed session and Muse wrapper. Only the underlying inference
  // is simulated so the test can run without a second copy of the weights.
  const {LlamaChat,MuseChatWrapper}=await import('node-llama-cpp');
  const local=new LocalModels();
  const id='b'.repeat(16);
  const model={tokenize:text=>Array.from(text,(_,i)=>i)};
  const sequence={model,tokenMeter:{usedOutputTokens:0},onDispose:{createListener:()=>({dispose(){}})},
    nextTokenIndex:0,async clearHistory(){this.nextTokenIndex=0}};
  local.runtime={gpu:false};
  const contextSize=50176;
  const record={entry:{id},model,sequence,contextSize,context:{contextSize},chatWrapper:new MuseChatWrapper()};
  local.loaded.set(id,record);
  let call=0,live;
  t.mock.method(LlamaChat.prototype,'generateResponse',async(history,params)=>{
    call++;
    const answer=call===1?'A boat':call===2?' sailed.':'Reviewed';
    const cleanHistory=structuredClone(history);
    assert.equal(cleanHistory.at(-1).response.join(''),call===2?'A boat':'');
    cleanHistory.at(-1).response.push(answer);
    sequence.nextTokenIndex=700+call;
    params.onToken([10,11]);
    params.onTextChunk(answer);
    live=(await local.gpuStatus()).generation;
    return {lastEvaluation:{cleanHistory,contextWindow:cleanHistory},
      metadata:{stopReason:call===1?'maxTokens':'eogToken'}};
  });
  const chunks=[],readings=[];
  const options={id,messages:[{role:'user',content:'A story'}],onDelta:text=>chunks.push(text),onUsage:r=>readings.push(r)};
  await local.streamChat(options);
  assert.equal(live.contextUsed,701);
  assert.equal(live.running,true);
  assert.equal(sequence.nextTokenIndex,0);
  assert.deepEqual(readings[0],{contextSize,contextUsed:701,outputTokens:2,limited:true,shortened:false});
  await local.streamChat({...options,responsePrefix:'A boat'});
  assert.deepEqual(chunks,['A boat',' sailed.']);
  assert.deepEqual(readings[1],{contextSize,contextUsed:702,outputTokens:2,limited:false,shortened:false});
  const last=(await local.gpuStatus()).generation;
  assert.equal(last.contextUsed,702);
  assert.equal(last.running,false);
  await local.streamChat({...options,reviewing:true});
  assert.equal(live.reviewing,true);
  assert.deepEqual((await local.gpuStatus()).generation,last);
  assert.equal(readings.length,2);
});

test('the last chat stays readable only to its own next message',async t=>{
  const {LlamaChat,MuseChatWrapper}=await import('node-llama-cpp');
  const local=new LocalModels(), id='c'.repeat(16);
  const model={tokenize:text=>Array.from(text,(_,i)=>i)};
  let cleared=0;
  const sequence={model,tokenMeter:{usedInputTokens:0,usedOutputTokens:0},onDispose:{createListener:()=>({dispose(){}})},
    nextTokenIndex:0,async clearHistory(){cleared++;this.nextTokenIndex=0}};
  local.runtime={gpu:false};
  const record={entry:{id},model,sequence,contextSize:50176,context:{contextSize:50176},chatWrapper:new MuseChatWrapper()};
  local.loaded.set(id,record);
  const asked=[];let fail=false;
  t.mock.method(LlamaChat.prototype,'generateResponse',async function(history,params){
    if(fail)throw Error('stopped');
    const cleanHistory=structuredClone(history);
    asked.push(cleanHistory.findLast(item=>item.type==='user').text);
    cleanHistory.at(-1).response.push('Fine');
    sequence.nextTokenIndex+=500;sequence.tokenMeter.usedInputTokens+=40;
    params.onToken([1]);params.onTextChunk('Fine');
    return {lastEvaluation:{cleanHistory,contextWindow:cleanHistory},metadata:{stopReason:'eogToken'}};
  });
  const say=(content,extra={})=>local.streamChat({id,messages:[{role:'user',content}],keep:'chat:one:me',toolClock:'Local time: noon.',...extra});
  await say('Hello');
  assert.equal(asked[0],'Hello\n\n[Local time: noon.]');
  assert.equal(cleared,0);
  assert.equal(record.generation.readTokens,40);
  await say('And now?');
  assert.equal(cleared,0,'the same chat goes on');
  await say('Other chat',{keep:'chat:two:me'});
  assert.equal(cleared,1,'another chat never sees it');
  await say('Same chat, other model access',{keep:'chat:two:you'});
  assert.equal(cleared,2);
  await say('Check',{reviewing:true});
  assert.equal(cleared,4,'a review starts clean and leaves nothing');
  await say('Back');await local.forget('chat:two');
  assert.equal(cleared,4,'only the deleted chat is dropped');
  await local.forget('chat:one');
  assert.equal(cleared,5);
  await say('Again');fail=true;
  await assert.rejects(say('Breaks'));
  assert.equal(cleared,6,'an error leaves nothing behind');
  fail=false;await say('No chat',{keep:undefined});
  assert.equal(sequence.nextTokenIndex,0);
});

test('thinking always leaves room for the answer, and some of it for replies with tools',()=>{
  assert.equal(thoughtLimit('auto'),1228);
  assert.equal(thoughtLimit('high',{maxTokens:8192,tools:true}),4915);
  assert.equal(thoughtLimit('high',{maxTokens:20430}),6000);
  assert.equal(thoughtLimit('auto',{maxTokens:20430}),1500,'a high reply limit never means minutes of thinking');
  assert.equal(thoughtLimit('medium',{tools:true}),400);
  assert.equal(thoughtLimit('low'),0);
  assert.equal(thoughtLimit('low',{tools:true}),200);
  assert.equal(thoughtLimit('auto',{maxTokens:300}),256);
  assert.equal(thoughtLimit('low',{work:true}),undefined);
  assert.equal(cloudThinking('auto'),undefined);
  assert.equal(cloudThinking('low'),'low');
});

test('explicit JS requests dispatch code and the Muse format requires matching model metadata',()=>{
  assert.deepEqual(actionRequest([{content:"Use the run_javascript tool to evaluate exactly [18, 6, 47, 9].reduce((a,b)=>a+b,0) and reply with only the verified result."}]),{name:'run_javascript',args:{code:'[18, 6, 47, 9].reduce((a,b)=>a+b,0)'}});
  assert.equal(actionRequest([{content:'Use JavaScript to calculate the total from my spreadsheet'}]),null);
  const runtime={MuseChatWrapper:class {},resolveChatWrapper:()=> 'auto'};
  assert.equal(chatFormat({name:'Muse-Glimmer.gguf'},runtime),'auto');
  const metadata={general:{architecture:'muse-glimmer'},tokenizer:{chat_template:'<atem:function_calls>'}};
  assert.ok(chatFormat({fileInfo:{metadata}},runtime) instanceof runtime.MuseChatWrapper);
});

test('JavaScript runs in a fresh limited guest without host APIs',async()=>{
  const r=await runCode('console.log(typeof require,typeof fetch,typeof process); [17,25].reduce((a,b)=>a+b)');
  assert.equal(r.text,'undefined undefined undefined\n42');
  await assert.rejects(runCode('throw new Error("fixture")'),/fixture/);
  await assert.rejects(runCode('while(true){}'),/interrupted|time limit/);
});

test('browser isolates tasks and acts on verified controls in a synthetic page', {timeout:60000}, async t=>{
  const browser = new BrowserTask(new AbortController().signal);
  t.after(()=>browser.close());
  await assert.rejects(browser.act({action:'open',url:'http://127.0.0.1:3214/'}), /Local network/);
  await browser.start();
  await browser.page.route('https://example.invalid/**',route=>route.fulfill({
    contentType:'text/html',body:'<input id="qty" placeholder="Quantity"><input type="password" placeholder="Password"><button onclick="document.querySelector(\'p\').textContent=qty.value">Show</button><p></p>'
  }));
  await browser.page.goto('https://example.invalid/');
  const snapshot=await browser.snapshot();
  assert.match(snapshot.text,/Quantity/);
  assert.doesNotMatch(snapshot.text,/Password/);
  await browser.act(browser.describe({action:'fill',control:1,text:'87'}));
  const updated=await browser.act(browser.describe({action:'click',control:2}));
  assert.match(updated.text,/87/);
  const approved=browser.describe({action:'click',control:2});
  await browser.page.locator('button').evaluate(button=>button.textContent='Changed');
  await assert.rejects(browser.act(approved),/control changed/);
});

test('local answers use arithmetic, system clock and runtime metadata', () => {
  assert.equal(calculate('0.1 + 0.2'),'0.3');
  assert.equal(calculate('-3^2 + (7 + 2) * 2'),'9');
  assert.equal(localAnswer('What is 17.5% of 2460?'), '**430.5**');
  assert.equal(localAnswer('what model are u?', {label:'Glimmer'}),'Jarvis is using **Glimmer** locally via llama.cpp.');
  assert.match(localAnswer('What day is it?',{},new Date(2026,0,1,12)),/2026/);
  for(const text of ['1/0','1+foo','(2+1','process.exit()','2^123456789']) assert.equal(calculate(text),null);
  assert.equal(localAnswer('Explain 1 + 1'),null);
  const live = content => searchIntent([{role:'user',content}]);
  assert.ok(live('what is delhis aqi today').query);
  assert.match(live('What is the AQI today?').reply,/city/);
  assert.equal(live('What does AQI mean?'),null);
  assert.equal(live('What is air quality?'),null);
  assert.equal(live('do not search for news today'),null);
});

test('plain-language arithmetic, rates and unit conversions give checked local results',()=>{
  for (const [input,expected] of [
    ['Increase 120 by 15%', '138'], ['What is 100 minus 20 percent?', '80'],
    ['reduce 1,500 by 2.5 percent','1462.5'], ['12.5% off 80','70'],
    ['what is 17.5 percent of 2,460?', '430.5'], ['what percentage of 240 is 30?', '12.5%'],
    ['what percent is 75 of 60?', '125%'], ['what is 2^-3?', '0.125'],
    ['3.25 times 4 plus 9 divided by 3','16'], ['6 / 2 * (1 + 2)','9'],
    ['24 GiB to GB','25.769803776 GB'], ['2 MiB in bytes','2097152 B'],
    ['convert 1 mile to ft','5280 ft'], ['1 lb in oz','16 oz'], ['2 hours in minutes','120 min'],
    ['36 km/h to m/s','10 m/s'], ['1.2 L to mL','1200 mL'],
    ['-40 °C in °F','-40 °F'],['convert 32 Fahrenheit to Kelvin','273.15 K']
  ]) assert.equal(localAnswer(input),'**'+expected+'**',input);
  assert.equal(localAnswer('What is the percentage change from 80 to 100?'),'**25%** increase');
  assert.equal(localAnswer('percentage change from 125 to 100'),'**20%** decrease');
  assert.equal(localAnswer('percent change from 10 to 10'),'**0%** (no change)');
  for(const input of ['what percent is 1 of 0','percentage increase from 0 to 1','10 kg to km','1 Gb to MB',
    'What is 1 GB in dollars?', '2026-10-10','Explain 5 plus 3','2 hours in minutes then run a program',
    '1/0','What is 120 plus sales tax?','-1 kelvin to celsius']) assert.equal(localAnswer(input),null,input);
  assert.match(calculationReport('1/0\n6*7'),/Could not calculate.*\n\n2\. \*\*42\*\*/);
});

test('local worksheets use neither the selected agent nor tools and stay out of later prompts',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-calc-'));
  const {store,localModels,url,close}=await startServer({dataDir,port:0,agent:async()=>assert.fail('Unexpected cloud call')});
  t.after(async()=>{await close();await fs.rm(dataDir,{force:true,recursive:true})});
  const chat=await store.createChat();
  const assistant=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  let expectedModel={type:'agent'};
  await store.updateSettings({activeModel:expectedModel});
  const send=async(route,message)=>{
    const response=await fetch(url+'/api/'+route+'/stream',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({message,expectedModel}),signal:AbortSignal.timeout(8000)});
    const events=(await response.text()).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
    assert.equal(events.at(-1)?.type,'done',events.at(-1)?.error);
    return events;
  };
  for (const route of ['chat/'+chat.id,'assistant-chats/'+assistant.id]) {
    const events=await send(route,'/calc 2 GiB to MiB\n1 / 0\n/run not-a-command\n10% off 900');
    assert.deepEqual(events.map(e=>e.type),['meta','done']);
    assert.equal(events[0].userMessage.privateTo,'local-command');
    assert.equal(events[1].message.privateTo,'local-command');
    assert.match(events[1].message.content,/2048 MiB[\s\S]*Could not calculate[\s\S]*810/);
  }
  expectedModel={type:'gguf',id:'b'.repeat(16)};
  await store.updateSettings({activeModel:expectedModel});
  localModels.resolve=async id=>({id,name:'Test.gguf'});
  const requests=[];
  localModels.streamChat=async options=>{requests.push(options.messages);options.onDelta('Reply')};
  for(const route of ['chat/'+chat.id,'assistant-chats/'+assistant.id]) {
    assert.equal((await send(route,'Increase 120 by 15%')).at(-1).message.content,'**138**');
    await send(route,'Tell a story.');
  }
  assert.equal(requests.length,2);
  assert.doesNotMatch(JSON.stringify(requests),/2048|not-a-command|GiB|810/);
});

test('GPU, memory and token questions use measured values and avoid guesses during loading',()=>{
  for(const text of ['what is the token speed we r getting?', 'why is only 16gb memory being used?',
    'why the model isnt being loaded in my gpu?', 'are you using my GPU?', 'What is your context window?',
    'how many tokens per second are we getting?', 'show me GPU usage','How much context is left?',
    'how many tokens are left in the context window?', 'show context usage','how many context tokens do we have left?']) assert.ok(runtimeRequest(text),text);
  for(const text of ['GPU usage of a browser','Explain tokens per second','compare GPU memory prices',
    'set context window to 50k','what GPU should I buy?', 'search for current GPU usage',
    'how many tokens are left on my plan?', 'explain context usage']) assert.equal(runtimeRequest(text),false,text);
  const target={id:'current',label:'Muse Glimmer'};
  assert.match(localAnswer('Are u powered by GPT 5.1?',target),/Muse Glimmer/);
  const info={id:target.id,phase:'ready',gpuLayers:53,backend:'vulkan',devices:['Test GPU'],utilization:0,
    vram:{used:17.5*2**30,total:24*2**30},contextSize:50176,generation:{tokensPerSecond:37.4,outputTokens:53,toolMs:2099}};
  const answer=runtimeAnswer(target,info);
  for (const fact of ['53 layers','Test GPU','Vulkan','50,176 tokens','37.4 tokens/s','17.5 of 24.0 GiB','reported by the runtime','idle','2.1 s','No context usage']) {
    assert.ok(answer.includes(fact),fact);
  }
  info.generation.contextUsed=48183;
  assert.match(runtimeAnswer(target,info),/Last model call .*48,183 used.*1,993 free.*at the end/);
  info.generation.running=true;
  assert.match(runtimeAnswer(target,info),/Current model call .*1,993 free.*so far/);
  assert.doesNotMatch(runtimeAnswer({id:'other',label:'Other'},info),/37\.4|Test GPU/);
  assert.match(runtimeAnswer(target,{...info,phase:'loading',progress:0.5}),/loading \(50%\)/);
  assert.match(runtimeAnswer(target,{...info,phase:'error'}),/failed to load/);
  assert.match(runtimeAnswer(target,{id:target.id,phase:'ready',gpuLayers:0}),/CPU.*\n\nNo speed/);
});

test('chat and assistant GPU reports skip inference, avoid cloud requests and leave speed readings untouched',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-status-'));
  let calls=0;
  const {store,localModels,url,close}=await startServer({dataDir,port:0,agent:async()=>{calls++}});
  t.after(async()=>{await close();await fs.rm(dataDir,{force:true,recursive:true})});
  const chat=await store.createChat();
  const assistant=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  const id='a'.repeat(16);
  localModels.resolve=async()=>({id,name:'Muse-Glimmer.gguf'});
  localModels.streamChat=async()=>{calls++};
  let speed=23.2;
  localModels.gpuStatus=async()=>({id,phase:'ready',gpuLayers:53,generation:{tokensPerSecond:speed}});
  const send=async(path,message,expectedModel)=>{
    const response=await fetch(url+'/api/'+path+'/stream',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({message,expectedModel}),signal:AbortSignal.timeout(8000)});
    const events=(await response.text()).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)));
    assert.equal(events.at(-1)?.type,'done',events.at(-1)?.error);
    const reply=events.at(-1).message;
    assert.equal(reply.privateTo,'local-command');
    return reply.content;
  };
  const model={type:'gguf',id};
  await store.updateSettings({activeModel:model});
  assert.match(await send('chat/'+chat.id,'what is the token speed we r getting?',model),/23\.2 tokens\/s/);
  speed=43.7;
  assert.match(await send('assistant-chats/'+assistant.id,'/gpu',model),/43\.7 tokens\/s/);
  const agent={type:'agent'};
  await store.updateSettings({activeModel:agent});
  assert.match(await send('chat/'+chat.id,'/gpu',agent),/Select a local GGUF/);
  assert.equal(calls,0);
});

test('Office replacement spans formatted runs and keeps other slides and package parts unchanged',async()=>{
  for(const ext of ['docx','pptx']){
    const name='Sales.'+ext;
    const original=await renderFile(name,'# Sales\nRegion North East branch\n---\n# Other\nSecond branch');
    const parts=unzipSync(original);
    const path=ext==='docx'?'word/document.xml':'ppt/slides/slide1.xml';
    const split=ext==='docx'?'Nor</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">th East':
      'Nor</a:t></a:r><a:r><a:rPr b="1"/><a:t>th East';
    parts[path]=strToU8(strFromU8(parts[path]).replace('North East',split));
    const bytes=zipSync(parts);
    const edited=await editOffice(name,bytes,'North East','A & B <West>');
    assert.match(await documentText(name,edited),/Region A & B <West> branch/);
    const revised=unzipSync(edited);
    assert.deepEqual(Object.keys(revised).sort(),Object.keys(parts).sort());
    for(const key of Object.keys(parts))if(key!==path)assert.deepEqual(revised[key],parts[key],key);
    assert.match(strFromU8(revised[path]),ext==='docx'?/<w:b\s*\/>/:/<a:rPr b="1"/);
    await assert.rejects(editOffice(name,bytes,'branch','office'),/exactly once/);
    await assert.rejects(editOffice(name,bytes,'North East','No\nline break'),/paragraph/);
    await assert.rejects(editOffice(name,bytes,'Missing','Data'),/exactly once/);
    await assert.rejects(editOffice(name,zipSync({...parts,'_xmlsignatures/sig1.xml':strToU8('signature')}),'North East','West'),/unsigned/);
  }
});

test('artifacts are verified, readable, isolated and never overwritten', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-format-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for(const ext of ['txt','md','docx','xlsx','pdf','pptx']){
    const name='Report.'+ext;
    const content=ext==='xlsx'?'Fruit\tCount\nOranges\t12':'# Report\nOranges 12';
    const result=await fileAction('create_file',{name,content},root);
    const bytes=await workspaceFile(root,name);
    assert.equal(bytes.length,result.artifact.bytes);
    const text=await documentText(name,bytes);
    assert.match(text,/Oranges/);
    assert.match(text,/12/);
    const docs=await parseFiles([{name,base64:bytes.toString('base64')}]);
    assert.equal(docs[0].text,text);
    assert.match((await fileAction('read_file',{name},root)).text,/Oranges/);
    await assert.rejects(fileAction('create_file',{name,content:'overwritten'},root),/exists/);
  }
  const edit = actionRequest([{role:'user',content:'Replace "Oranges" with "Pears" in Report.txt and save as Updated.txt.'}]);
  await fileAction(edit.name,edit.args,root);
  assert.match((await fileAction('read_file',{name:'Updated.txt'},root)).text,/Pears/);
  assert.match((await fileAction('read_file',{name:'Report.txt'},root)).text,/Oranges/);
  await assert.rejects(fileAction('edit_file',{...edit.args,find:'e'},root),/exactly once/);
  assert.equal(draftRequest('Write a PDF using online sources about rivers').query,'rivers');
  for(const name of ['../private.txt','C:\\other.txt','nul.txt','out.exe','a.txt:zone.txt']) {
    await assert.rejects(fileAction('create_file',{name,content:'test'},root));
  }
  assert.match((await fileAction('list_files',{},root)).text,/Report\.xlsx/);
  await assert.rejects(parseFiles([{name:'bad.bin',base64:'AAAA'}]),/readable text/);
  assert.equal(draftRequest('Make a presentation about frogs').name.endsWith('.pptx'),true);
  assert.equal(draftRequest('Make an Excel spreadsheet. Call it Fruits.xlsx.').name,'Fruits.xlsx');
  assert.deepEqual(actionRequest([{role:'user',content:'Create a file named note.txt containing hello'}]),{name:'create_file',args:{name:'note.txt',content:'hello'}});
  assert.equal(actionRequest([{role:'assistant',content:'Answer'},{role:'user',content:'Save this as output.docx'}]).args.content,'Answer');
});

test('native model allocation is reused only after removing old context tokens',async()=>{
  const models=new LocalModels();
  let allocations=0, resets=0, disposed=0;
  const record={contextSize:50000,model:{createContext:async()=>{
    allocations++;
    return {contextSize:50176,dispose:async()=>{disposed++}};
  }}};
  const before=await models.createChatContext(record);
  record.sequence={clearHistory:async()=>{resets++}};
  await models.resetSession(record,{dispose:({disposeSequence})=>assert.equal(disposeSequence,false)});
  assert.equal(resets,1);
  assert.equal(before,await models.createChatContext(record));
  assert.equal(allocations,1);
  record.sequence.clearHistory=async()=>{throw Error('reset failed')};
  await models.resetSession(record);
  assert.equal(disposed,1);
  assert.notEqual(before,await models.createChatContext(record));
});

test('Codex input never replays prior local turns when switching models',()=>{
  const turns=[{role:'user',content:'private'},{role:'assistant',content:'local'},
    {role:'user',content:'new question'},{role:'assistant',content:'remote',agent:true},{role:'user',content:'follow-up'}];
  assert.equal(agentInput(turns.slice(0,3),turns.slice(0,3))[0].text,'new question');
  const input=agentInput(turns,turns);
  assert.doesNotMatch(input[0].text,/private|local/);
  assert.match(input[0].text,/new question/);
});

test('agent uses account catalog, more than 30 approved tool calls and the final streamed answer',async()=>{
  const calls=[],chunks=[];
  const total=40;
  let launchArgs;
  function launch(bin,args,options){
    launchArgs={bin,args,options};
    const proc=new EventEmitter();
    proc.stdout=new PassThrough();
    const send=obj=>queueMicrotask(()=>proc.stdout.write(JSON.stringify(obj)+'\n'));
    proc.exitCode=null;
    proc.kill=()=>{proc.stdout.end();proc.emit('close')};
    proc.stdin=new Writable({write(data,encoding,done){
      const {method,id,params,result}=JSON.parse(data);
      if(method==='initialize')send({id,result:{}});
      if(method==='account/read')send({id,result:{account:{type:'chatgpt'}}});
      if(method==='model/list')send({id,result:{data:[{model:'account-default',isDefault:true}]}});
      if(method==='config/read')send({id,result:{config:{mcp_servers:{example:{}}}}});
      if(method==='thread/start'){
        assert.equal(params.model,'account-default');
        assert.equal(params.sandbox,'read-only');
        assert.equal(params.config.mcp_servers.example.enabled,false);
        assert.deepEqual(params.dynamicTools.map(t=>t.name),['jarvis_list_files','jarvis_read_file','jarvis_edit_file','jarvis_edit_cells','jarvis_arrange_pdf','jarvis_create_file']);
        send({id,result:{thread:{id:'t',ephemeral:true},model:params.model,sandbox:{type:'readOnly'},approvalPolicy:'never'}});
      }
      if(method==='turn/start'){
        for(let i=1;i<=total;i++)send({method:'item/tool/call',id:'tool-'+i,
          params:{threadId:'t',callId:'call-'+i,tool:'jarvis_list_files',arguments:{}}});
      }
      if(String(id).startsWith('tool-')){
        assert.equal(result.contentItems[0].text,'Example.pdf');
      }
      if(id==='tool-'+total){
        send({method:'item/agentMessage/delta',params:{threadId:'t',itemId:'a',delta:'Answer'}});
        send({method:'item/completed',params:{threadId:'t',item:{type:'agentMessage',id:'a',text:'Answer'}}});
        send({method:'turn/completed',params:{threadId:'t',turn:{status:'completed'}}});
      }
      done();
    }});
    return proc;
  }
  await runAgent({launch,binary:'fixture',tools:buildToolDefinitions({workspace:true}),input:[{type:'text',text:'list'}],
    onModel:m=>assert.equal(m,'account-default'),executeTool:async name=>{calls.push(name);return {text:'Example.pdf'}},
    onToolEnd:()=>{},onDelta:d=>chunks.push(d)});
  assert.equal(launchArgs.options.shell,false);
  assert.ok(!launchArgs.args.includes('code_mode_host'));
  assert.deepEqual(calls,Array(total).fill('list_files'));
  assert.deepEqual(chunks,['Answer']);
});
