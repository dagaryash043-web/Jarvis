import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import {createConnection} from 'node:net';
import {createRequire} from 'node:module';
import {startServer} from '../server/index.js';
import {ProjectFiles,projectRequest} from '../server/project-files.js';
import {previewCheck,previewSpec,runPreview} from '../server/project-preview.js';
import {buildToolDefinitions} from '../server/tools.js';

const model={type:'gguf',id:'e'.repeat(16)};
const wsLibrary=JSON.stringify(createRequire(import.meta.url).resolve('ws'));
const meta='<meta name="viewport" content="width=device-width,initial-scale=1">';
const example=meta+'<title>Test counter</title><button>Add</button><output>Total 0</output><script src="counter.js"></script>';
const broken="let n=0;document.querySelector('button').onclick=()=>{n+=2;document.querySelector('output').textContent='Total '+n}";
async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-ui-test-'));
  const dataDir=path.join(root,'data');
  const shutdown=[];
  t.after(async()=>{
    for (const close of shutdown.reverse())await close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  const write=(name,body)=>fs.writeFile(path.join(root,name),body);
  await fs.mkdir(dataDir);
  await write('index.html',example);
  await write('counter.js',broken);
  const projects=new ProjectFiles(dataDir);
  const grant=await projects.attach(root);
  const folder=projects.session(grant.id);
  const plan=(args,opts={})=>projects.plan(folder,'project_preview',args,{
    signal:new AbortController().signal,recheck:async()=>{},reads:new Map(),...opts
  });
  const run=async(args,opts)=>(await plan(args,opts)).run();
  const appTest=async(args,opts={})=>(await projects.plan(folder,'project_app',args,{
    signal:new AbortController().signal,recheck:async()=>{},reads:new Map(),...opts
  })).run();
  return {write,root,dataDir,shutdown,projects,folder,plan,run,grant,appTest};
}

const serverCode=`
const http=require('node:http');
const server=http.createServer((req,res)=>{
  if (req.url==='/api/items?token=test-value' && req.method==='POST') {
    let input='';
    req.on('data',chunk=>input+=chunk);
    req.on('end',()=>{
      res.writeHead(req.headers.cookie==='session=test'?201:403,{'Content-Type':'application/json'});
      res.end(JSON.stringify({answer:'Saved '+JSON.parse(input).name}));
    });
    return;
  }
  if (req.url==='/start') {res.writeHead(302,{Location:'/cart'});res.end();return}
  res.writeHead(req.url==='/cart'?200:404,{'Content-Type':'text/html','Set-Cookie':'session=test; Path=/; HttpOnly'});
  res.end('${meta}<label>Name<input id="item"></label><button>Save</button><output></output><script>'+
    'document.querySelector("button").onclick=async()=>{const r=await fetch("/api/items?token=test-value",{method:"POST",body:JSON.stringify({name:item.value})});'+
    'document.querySelector("output").textContent=(await r.json()).answer}</script>');
});
server.listen(Number(process.argv[2]||process.env.PORT),process.env.HOST,()=>console.log('listening',server.address().port));
`;
const appArgs={program:'node',args:['server.cjs','{port}'],path:'/cart',viewport:'mobile',
  steps:'fill Name = Pear\nclick Save\nexpect-value Name = Pear\nresponse POST /api/items 201\nexpect Saved Pear'};
async function stopped(terminal) {
  const port=Number(terminal.output.match(/listening (\d+)/)?.[1]);
  assert.ok(port,terminal.output);
  await new Promise((resolve,reject)=>{
    const socket=createConnection({host:'127.0.0.1',port});
    socket.once('connect',()=>{socket.destroy();reject(Error('App still running'))});
    socket.once('error',error=>error.code==='ECONNREFUSED'?resolve():reject(error));
  });
}

const socketServer=`
const {WebSocketServer}=require(${wsLibrary});
const html='<meta name="viewport" content="width=device-width"><button disabled>Send</button><button disabled>Binary</button><output></output><script>'+
  'const ws=new WebSocket("/live?key=not-in-report","chat.v1");ws.binaryType="arraybuffer";'+
  'const [send,bin]=document.querySelectorAll("button"),out=document.querySelector("output");'+
  'ws.onopen=()=>{send.disabled=bin.disabled=false;out.textContent="Connected"};'+
  'send.onclick=()=>ws.send("ping");bin.onclick=()=>ws.send(new Uint8Array([23,37]));'+
  'ws.onmessage=e=>{if(e.data==="pong")out.textContent="Reply ok";else if(e.data instanceof ArrayBuffer)out.textContent="Bytes "+Array.from(new Uint8Array(e.data)).join(",")};'+
  '</script>';
const server=require('node:http').createServer((req,res)=>{
  res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':'session=socket-secret; HttpOnly; Path=/live'});
  res.end(html);
});
const wss=new WebSocketServer({server,path:'/live'});
wss.on('connection',(ws,req)=>{
  if (req.headers.cookie!=='session=socket-secret' || req.headers.origin!=='http://'+req.headers.host ||
      req.url!=='/live?key=not-in-report' || ws.protocol!=='chat.v1') {ws.close(4000);return}
  ws.send('private-welcome');
  ws.on('message',(msg,binary)=>{
    if (binary) {ws.send(msg);ws.close(1000);return}
    if (msg.toString()==='ping') setTimeout(()=>ws.send('pong'),80);
  });
});
server.listen(Number(process.env.PORT),process.env.HOST,()=>console.log('listening',server.address().port));
`;

test('app test checks live WebSocket text and binary exchanges, cookies, negotiated protocol and shutdown',{timeout:90000},async t=>{
  const {write,projects,appTest}=await fixture(t);
  await write('server.cjs',socketServer);
  projects.confirmTests=async()=>true;
  const steps=['socket open /live','expect Connected','click Send','socket sent /live ping','socket received /live pong','expect Reply ok',
    'click Binary','socket sent /live','socket received /live','expect Bytes 23,37','socket closed /live 1000'];
  const result=await appTest({program:'node',args:['server.cjs'],viewport:'mobile',steps:steps.join('\n')});
  assert.equal(result.failed,false,result.text);
  const {preview,terminal}=result.artifact;
  assert.equal(preview.results.length,steps.length);
  assert.deepEqual(preview.live.map(e=>e.kind),['open','received','sent','received','sent','received','closed']);
  assert.equal(preview.live.filter(e=>e.checked).length,6);
  assert.equal(preview.live[4].bytes,2);
  assert.equal(preview.live[5].format,'binary');
  assert.equal(preview.live[6].code,1000);
  assert.doesNotMatch(JSON.stringify(result),/private-welcome|not-in-report|socket-secret/);
  await stopped(terminal);
});

test('WebSocket check identity binds direction, path, content and order to a running app',()=>{
  const check=steps=>previewCheck({...appArgs,steps},true);
  const steps='click Send\nsocket sent /live ping\nsocket received /live pong';
  assert.deepEqual(check(steps),check(steps.replaceAll('\n','\\n')));
  assert.deepEqual(check(steps),check(steps.replace('socket sent','SOCKET SENT')));
  for (const changed of [steps.replace('pong','Pong'),steps.replace('sent','received'),steps.replace('/live','/feed'),
                          steps.split('\n').reverse().join('\n'),steps.replace(' pong','')]) {
    assert.notDeepEqual(check(steps),check(changed));
  }
  for (const bad of ['open //server','open ws://example.com/','open /live?key=x','open /live x','sent /live#section','read /live','closed /live ok']) {
    assert.throws(()=>previewSpec({steps:'socket '+bad},true),/socket open/);
  }
  assert.throws(()=>previewSpec({steps}),/Use one step/);
});

test('app test rejects a WebSocket on another port and a redirecting handshake without disclosing its query',{timeout:90000},async t=>{
  const {write,projects,appTest,shutdown}=await fixture(t);
  let connections=0;
  const other=createServer();
  other.on('connection',socket=>{connections++;socket.destroy()});
  await new Promise(resolve=>other.listen(0,'127.0.0.1',resolve));
  shutdown.push(()=>new Promise(resolve=>other.close(resolve)));
  const target='ws://127.0.0.1:'+other.address().port+'/wrong?token=hidden-token';
  await write('server.cjs',`
    const app=require('node:http').createServer((req,res)=>{
      res.writeHead(200,{'Content-Type':'text/html'});
      res.end('<output>Starting</output><script>let count=0;for (const address of ["/jump?token=hidden-token","${target}"])'+
        'new WebSocket(address).onclose=()=>{if (++count===2)document.querySelector("output").textContent="Both closed"}</script>');
    });
    app.on('upgrade',(req,socket)=>socket.end("HTTP/1.1 302 Found\\r\\nLocation: ${target}\\r\\nContent-Length: 0\\r\\n\\r\\n"));
    app.listen(process.env.PORT,process.env.HOST);`);
  projects.confirmTests=async()=>true;
  const result=await appTest({program:'node',args:['server.cjs'],steps:'expect Both closed'});
  assert.equal(connections,0);
  assert.equal(result.failed,true);
  assert.equal(result.artifact.preview.results[0].passed,true,result.text);
  assert.match(result.text,/Blocked a WebSocket/);
  assert.match(result.text,/WebSocket failed on \/jump/);
  assert.doesNotMatch(JSON.stringify(result),/hidden-token/);
  assert.ok(!result.artifact.preview.live?.some(e=>e.kind==='open'));
});

test('app test rejects WebSocket echoes from a different connection and stale page-load messages',{timeout:90000},async t=>{
  const {write,projects,appTest}=await fixture(t);
  await write('server.cjs',`
    const {WebSocketServer}=require(${wsLibrary});
    const server=require('node:http').createServer((req,res)=>{
      res.writeHead(200,{'Content-Type':'text/html'});
      res.end('<button disabled>Send</button><output>Starting</output><script>'+
        'const one=new WebSocket("/feed?a"),two=new WebSocket("/feed?b"),button=document.querySelector("button");'+
        'let count=0;one.onmessage=two.onmessage=e=>{if(++count===2)button.disabled=false;document.querySelector("output").textContent=e.data};'+
        'button.onclick=()=>one.send("ask")</script>');
    });
    const wss=new WebSocketServer({server});
    wss.on('connection',ws=>{
      ws.send('ready');
      ws.on('message',()=>{for(const peer of wss.clients)if(peer!==ws)peer.send('ready')});
    });
    server.listen(process.env.PORT,process.env.HOST);`);
  projects.confirmTests=async()=>true;
  const result=await appTest({program:'node',args:['server.cjs'],steps:'expect ready\nclick Send\nsocket sent /feed ask\nsocket received /feed ready'});
  assert.equal(result.failed,true);
  const {live,results}=result.artifact.preview;
  assert.deepEqual(results.map(step=>step.passed),[true,true,true,false],result.text);
  assert.equal(live.filter(e=>e.kind==='received').length,3);
  assert.notEqual(live.at(-1).id,live.find(e=>e.kind==='sent').id);
  assert.match(results[3].reason,/different connection/);
});

test('a screenshot timeout preserves completed browser checks and reports the missing capture',async()=>{
  const result=await runPreview({spec:previewSpec({steps:'expect Sample'}),read:async()=>Buffer.from('<p>Sample</p>'),
    signal:new AbortController().signal,recheck:async()=>{}},async(page,opts)=>{
    assert.equal(opts.mask.length,1);
    throw Object.assign(new Error('capture'),{name:'TimeoutError'});
  });
  assert.equal(result.failed,true);
  assert.equal(result.artifact.preview.results[0].passed,true);
  assert.equal(result.artifact.preview.image,undefined);
  assert.match(result.text,/Screenshot timed out/);
});

test('app test distinguishes an incorrect WebSocket message from silence and keeps unseen content private',{timeout:90000},async t=>{
  const {write,projects,appTest}=await fixture(t);
  await write('server.cjs',socketServer);
  projects.confirmTests=async()=>true;
  const result=await appTest({program:'node',args:['server.cjs'],steps:'socket open /live\nsocket received /live hello'});
  assert.equal(result.failed,true);
  assert.match(result.text,/message \(15 B\) arrived but did not match/);
  assert.match(result.text,/project_read again/);
  assert.doesNotMatch(JSON.stringify(result),/private-welcome/);
});

test('app test interrupts a live WebSocket check and shuts down the listening process',{timeout:90000},async t=>{
  const {write,projects,appTest}=await fixture(t);
  await write('server.cjs',socketServer);
  projects.confirmTests=async()=>true;
  const controller=new AbortController();
  let terminal;
  const attempt=appTest({program:'node',args:['server.cjs'],steps:'socket open /live\nsocket received /live missing'},{
    signal:controller.signal,onOutput:event=>{terminal=event},
    progress:line=>{if (line.startsWith('Checking 2')) controller.abort()}
  });
  await assert.rejects(attempt,{name:'AbortError'});
  assert.equal(projects.runningApps.size,0);
  await stopped(terminal);
});

test('app test launches a local server, checks a POST, cookies and visible results, then stops it',{timeout:100000},async t=>{
  const {write,appTest,projects,folder}=await fixture(t);
  await write('server.cjs',serverCode);
  let accepted;
  projects.confirmTests=async details=>{accepted=details;return true};
  const output=[];
  const result=await appTest(appArgs,{onOutput:event=>output.push(event)});
  assert.equal(result.failed,false,result.text);
  assert.equal(accepted.command,'node server.cjs "{port}"');
  assert.equal(accepted.viewport,'mobile');
  assert.deepEqual(accepted.steps,appArgs.steps.split('\n'));
  assert.equal(folder.busy,false);
  const {terminal,preview}=result.artifact;
  assert.equal(terminal.status,'Server stopped');
  assert.ok(output.some(t=>t.status==='Running'));
  assert.deepEqual(output.at(-1),terminal);
  assert.equal(preview.results.length,5);
  assert.deepEqual(preview.responses.at(-1),{method:'POST',path:'/api/items',status:201,checked:true});
  assert.doesNotMatch(result.text,/test-value|session=test/);
  await stopped(terminal);
});

test('app test command syntax, path validation, browser requirement and exact replay identity',()=>{
  assert.deepEqual(projectRequest('/apptest mobile /cart node server.cjs {port}\r\n'+appArgs.steps),{name:'project_app',args:appArgs});
  const parsed=projectRequest('/apptest node "hello world.js"');
  assert.deepEqual(parsed.args,{program:'node',args:['hello world.js'],path:'/',steps:'',viewport:'desktop'});
  assert.match(projectRequest('/apptest').reply,/server command/);
  assert.match(projectRequest('/apptest node a.js && run').reply,/one program/);
  assert.equal(projectRequest('Test this app for me'),null);
  for (const path of ['//other','http://127.0.0.1:1200','/\\elsewhere','http://example.org','/a\r\nx','abc','a b']) {
    assert.throws(()=>previewSpec({path},true),/path on this app/);
  }
  assert.throws(()=>previewSpec({steps:'response POST /foo?q=1 200'},true),/Omit query/);
  assert.throws(()=>previewSpec({steps:'response POST /foo 200'}),/Use one step/);
  assert.deepEqual(previewCheck(appArgs,true),previewCheck({...appArgs,steps:appArgs.steps.replaceAll('\n','\\n')},true));
  assert.notDeepEqual(previewCheck(appArgs,true),previewCheck({...appArgs,args:['other.js']},true));
  const has=enabled=>buildToolDefinitions(enabled).some(t=>t.function.name==='project_app');
  assert.equal(has({browser:true}),false);
  assert.equal(has({'project-files':true}),false);
  assert.equal(has({'project-files':true,browser:true}),true);
});

test('app test runs nested npm scripts, follows internal redirects and reports an incorrect API status',{timeout:100000},async t=>{
  const {write,appTest,projects}=await fixture(t);
  await write('server.cjs',serverCode);
  await write('package.json',JSON.stringify({scripts:{dev:'node server.cjs'}}));
  let script;
  projects.confirmTests=async display=>{script=display.scripts.dev;return true};
  const result=await appTest({...appArgs,path:'/start',program:'npm',args:['run','dev'],steps:appArgs.steps.replace('201','200')});
  assert.equal(script,'node server.cjs');
  assert.equal(result.failed,true,result.text);
  assert.match(result.text,/Expected HTTP 200, received 201/);
  assert.deepEqual(result.artifact.preview.responses.map(r=>r.status),[302,200,201]);
  await stopped(result.artifact.terminal);
});

test('app test refuses external requests and redirects, including another local service',{timeout:100000},async t=>{
  const {write,appTest,projects,shutdown}=await fixture(t);
  let contacts=0;
  const other=createServer((req,res)=>{contacts++;res.end('wrong server')});
  await new Promise(resolve=>other.listen(0,'127.0.0.1',resolve));
  shutdown.push(()=>new Promise(resolve=>other.close(resolve)));
  const target='http://127.0.0.1:'+other.address().port+'/separate';
  await write('server.cjs',`
    require('node:http').createServer((req,res)=>{
      if(req.url==='/redirect') {res.writeHead(302,{Location:'${target}'});res.end();return}
      res.writeHead(200,{'Content-Type':'text/html'});
      res.end('<img src="${target}"><img src="/redirect"><h1>Started</h1>');
    }).listen(process.env.PORT,process.env.HOST);`);
  projects.confirmTests=async()=>true;
  const result=await appTest({program:'node',args:['server.cjs'],steps:'expect Started'});
  assert.equal(contacts,0);
  assert.equal(result.failed,true,result.text);
  assert.match(result.text,/Blocked an outside/);
  assert.match(result.text,/Blocked a redirect/);
  assert.doesNotMatch(result.text,/wrong server/);
});

test('app test cannot credit an inactive button for a request made during page load',{timeout:90000},async t=>{
  const {write,appTest,projects}=await fixture(t);
  await write('server.cjs',`
    require('node:http').createServer((req,res)=>{
      if(req.url==='/save') {res.writeHead(201);res.end('Saved');return}
      res.writeHead(200,{'Content-Type':'text/html'});
      res.end('<button disabled>Save</button><script>fetch("/save",{method:"POST"}).then(()=>document.querySelector("button").disabled=false)</script>');
    }).listen(process.env.PORT,process.env.HOST);`);
  projects.confirmTests=async()=>true;
  const result=await appTest({program:'node',args:['server.cjs'],steps:'click Save\nresponse POST /save 201'});
  assert.equal(result.failed,true);
  const {preview}=result.artifact;
  assert.equal(preview.results[0].passed,true);
  assert.equal(preview.results[1].reason,'No matching server response arrived.');
  assert.deepEqual(preview.responses.at(-1),{method:'POST',path:'/save',status:201});
});

test('app test handles native denial, startup failure and server exit without claiming a pass',{timeout:60000},async t=>{
  const {write,appTest,projects,folder}=await fixture(t);
  await write('server.cjs','console.error("example boot error");process.exit(9)');
  projects.confirmTests=async()=>false;
  assert.equal((await appTest(appArgs,{onOutput:()=>assert.fail('program must not start')})).skipped,true);
  projects.confirmTests=async()=>true;
  const failed=await appTest(appArgs);
  assert.equal(failed.failed,true);
  assert.match(failed.text,/server exited/);
  assert.match(failed.text,/example boot error/);
  assert.equal(failed.artifact.terminal.exitCode,9);
  assert.equal(failed.artifact.preview.image,undefined);
  assert.match(failed.artifact.preview.id,/^[a-f0-9-]{36}$/);
  assert.equal(failed.artifact.preview.steps,appArgs.steps);
  assert.equal(folder.busy,false);
});

test('app test closes the server on disconnect or command trust withdrawal',{timeout:90000},async t=>{
  for (const detach of [false,true]) {
    const {write,appTest,projects,folder}=await fixture(t);
    await write('server.cjs',serverCode);
    projects.confirmTests=async()=>true;
    let terminal,triggered=false,shutdown;
    const running=appTest({...appArgs,steps:'expect Never appears'},{
      onOutput:output=>{terminal=output},
      progress:line=>{
        if(line.startsWith('Checking')) {
          triggered=true;
          if (detach) shutdown=projects.stopApps(); else projects.revokeCommands();
        }
      }
    });
    await assert.rejects(running,detach?{name:'AbortError'}:/Command trust changed/);
    await shutdown;
    assert.equal(projects.runningApps.size,0);
    assert.equal(triggered,true);
    assert.equal(folder.busy,false);
    await stopped(terminal);
  }
});

test('project preview commands, script validation, stable check identity and plugin combinations',()=>{
  assert.deepEqual(projectRequest('/preview'),{name:'project_preview',args:{path:'index.html',viewport:'desktop',steps:''}});
  const command=projectRequest('/preview mobile my page.html\r\nclick Add\r\nexpect Total 1');
  const spec=previewSpec(command.args);
  assert.equal(spec.file,'my page.html');
  assert.equal(spec.view,'mobile');
  assert.deepEqual(spec.steps.map(s=>s.action),['click','expect']);
  assert.equal(projectRequest('could you preview project index.html').name,'project_preview');
  assert.equal(projectRequest('what is a preview?'),null);
  assert.deepEqual(previewCheck({path:'index.html',steps:'click Add\\nexpect Total 1'}),
    previewCheck({steps:'Click Add\nexpect Total 1',viewport:'desktop'}));
  for (const args of [{steps:123},{steps:'evaluate document.title'},{steps:'select No'},{viewport:'constructor'},{path:'main.js'}]){
    assert.throws(()=>previewSpec(args),/Use one step|desktop or mobile|HTML path/);
  }
  const has=enabled=>buildToolDefinitions(enabled).some(t=>t.function.name==='project_preview');
  assert.equal(has({browser:true}),false);
  assert.equal(has({'project-files':true}),false);
  assert.equal(has({'project-files':true,browser:true}),true);
});

test('project assets stay inside the chosen folder and previews do not open private or linked files',async t=>{
  const {root,projects,folder,write,plan}=await fixture(t);
  await fs.mkdir(path.join(root,'dist'));
  await write('dist/index.html',example);
  await write('secret.json','{}');
  await write('data/credentials.html','secret');
  await fs.link(path.join(root,'index.html'),path.join(root,'other.html'));
  for(const file of ['.env','../index.html','data/credentials.html','secret.json','other.html','counter.js:other.css','node_modules/abc.js','C:\\test.html']){
    await assert.rejects(projects.snapshot(folder,file,false,true));
  }
  assert.ok((await projects.snapshot(folder,'dist/index.html')).bytes);
  await assert.rejects(projects.snapshot(folder,'node_modules/index.html'),/dependencies/);
  assert.ok((await projects.snapshot(folder,'dist/index.html',false,true)).bytes);
  await assert.rejects(plan({path:'../hidden.html'}));
  const pending=await plan({path:'dist/index.html'});
  projects.detach();
  await assert.rejects(pending.run(),/code folder/);
});

test('a real offline page accepts form steps, local JS modules and assets, and captures a phone screenshot',{timeout:120000},async t=>{
  const {root,write,run,dataDir,grant}=await fixture(t);
  await fs.mkdir(path.join(root,'dist'));
  await write('dist/index.html',meta+'<title>Calculator</title><link rel="stylesheet" href="theme.css">'+
    '<label>Quantity<input id="amount"></label><label>Fruit<select id="fruit"><option>Apple</option><option>Pear</option></select></label>'+
    '<button type="button">Calculate</button><output></output><script type="module" src="/app.js"></script>');
  await write('app.js','throw Error("Loaded a source file outside the build")');
  await write('dist/theme.css','body {padding:10px} button {display:block}');
  await write('dist/app.js',"import {price} from './price.js';document.querySelector('button').onclick=()=>setTimeout(()=>{document.querySelector('output').textContent=fruit.value+' total '+price*amount.value},140);");
  await write('dist/price.js','export const price=11;');
  const result=await run({path:'dist/index.html',viewport:'mobile',steps:'fill Quantity = 7\nselect Fruit = Pear\nclick Calculate\nexpect Pear total 77'});
  assert.equal(result.failed,false,result.text);
  assert.match(result.text,/Pear total 77/);
  const {preview}=result.artifact;
  assert.equal(preview.scope,grant.previewScope);
  assert.equal(preview.width,390);
  assert.equal(preview.results.length,4);
  assert.ok(preview.results.every(s=>s.passed));
  assert.deepEqual(preview.controls.map(c=>c.name),['Quantity','Fruit','Calculate']);
  const img=await fs.readFile(path.join(dataDir,'previews',preview.image));
  assert.equal(img.readUInt16BE(0),0xffd8);
  assert.ok(img.length>2500);
  assert.ok(!JSON.stringify(result).includes(grant.id));
  assert.ok(!result.text.includes(root));
});

test('preview form assertions have precise replay identity and reject malformed scripts',()=>{
  const steps=['check Pickup','expect-checked Pickup','uncheck Pickup','expect-unchecked Pickup',
    'fill Memo = Test','expect-value Memo = Test','clear Memo','expect-empty Memo','select Fruit = Plum','expect-selected Fruit = Plum'];
  const spec=previewCheck({steps:steps.join('\n')});
  assert.equal(spec.steps.length,steps.length);
  assert.deepEqual(spec,previewCheck({steps:steps.join('\\n')}));
  assert.notDeepEqual(spec,previewCheck({steps:steps.join('\n').replace('expect-checked','expect-unchecked')}));
  assert.notDeepEqual(spec,previewCheck({steps:steps.join('\n').replace('expect-value Memo = Test','expect-value Memo = test')}));
  for(const line of ['check','expect-value Memo','expect-selected Fruit =','expect-hidden Submit']){
    assert.throws(()=>previewSpec({steps:line}),/Use one step/);
  }
});

test('phone form checks verify retained values, toggles, radio groups and selected labels without double clicks',{timeout:90000},async t=>{
  const {run,write}=await fixture(t);
  await write('index.html',meta+
    '<label><input id="pickup" type="checkbox" onclick="result.textContent=++clicks">Pickup</label>'+
    '<output id="result"></output><script>let clicks=0</script>'+
    '<label><input type="radio" name="size" checked>Small</label><label><input type="radio" name="size">Large</label>'+
    '<label>Memo<input></label><label>Fruit<select><option>Apple</option><option value="x">Plum</option></select></label>'+
    '<button role="switch" aria-checked="false" onclick="setTimeout(()=>this.setAttribute(\'aria-checked\',\'true\'),160)">Details</button>');
  const steps=['expect-unchecked Pickup','check Pickup','check Pickup','expect 1','expect-checked Pickup','uncheck Pickup',
    'expect-unchecked Pickup','check Large','expect-unchecked Small','expect-checked Large',
    'fill Memo = Exact Text','expect-value Memo = Exact Text','clear Memo','expect-empty Memo',
    'select Fruit = Plum','expect-selected Fruit = Plum','check Details','expect-checked Details'];
  const result=await run({viewport:'mobile',steps:steps.join('\n')});
  assert.equal(result.failed,false,result.text);
  assert.match(result.summary,/Checks passed/);
  const {results,controls}=result.artifact.preview;
  assert.equal(results.length,steps.length);
  assert.equal(controls.find(c=>c.name==='Pickup').state,'false');
  assert.equal(controls.find(c=>c.name==='Details').state,'true');
});

test('preview rejects misleading field text, sensitive controls and silent resets',{timeout:90000},async t=>{
  const {run,write}=await fixture(t);
  await write('index.html',meta+'<p>Test value</p><input aria-label="Memo" value="not-disclosed" oninput="this.value=\'not-disclosed\'">'+
    '<input type="password" aria-label="Secret" value="not-disclosed"><input aria-label="Pickup" type="checkbox">');
  for(const [steps,reason] of [['expect-value Memo = Test value',/Expected form state/],['fill Memo = Test value',/did not keep/],
    ['expect-empty Secret',/Sensitive/],['expect-checked Pickup',/Expected form state/]]){
    const result=await run({steps});
    assert.ok(result.failed,result.text);
    assert.match(result.artifact.preview.results[0].reason,reason);
    assert.doesNotMatch(result.text,/not-disclosed/);
  }
});

test('offline forms accept Unicode labels, Enter and controls that appear after a delay',{timeout:90000},async t=>{
  const {write,run}=await fixture(t);
  await write('index.html',meta+'<span id="label">किताब</span><input aria-labelledby="label"><output></output>'+
    '<script>document.querySelector("input").onkeydown=event=>{if(event.key==="Enter")setTimeout(()=>{'+
    'const button=document.createElement("button");button.textContent="Ajouter →";'+
    'button.onclick=()=>document.querySelector("output").textContent="Résultat "+event.target.value;'+
    'document.body.append(button)},150)}</script>');
  const out=await run({steps:'fill किताब = 42\nenter किताब\nclick Ajouter →\nexpect Résultat 42'});
  assert.equal(out.failed,false,out.text);
  assert.deepEqual(out.artifact.preview.controls.map(c=>c.name),['किताब','Ajouter →']);
});

test('preview blocks network and private resources and surfaces page errors and layout problems',{timeout:120000},async t=>{
  const {write,run,shutdown}=await fixture(t);
  let calls=0;
  const sentinel=createServer((req,res)=>{calls++;res.end('outside content')});
  await new Promise(resolve=>sentinel.listen(0,'127.0.0.1',resolve));
  shutdown.push(()=>new Promise(resolve=>sentinel.close(resolve)));
  await write('secret.json','{"value":"private-marker"}');
  await write('index.html',meta+'<div style="width:1100px">Wide</div><script src="./missing.js"></script>'+
    '<script>fetch("http://127.0.0.1:'+sentinel.address().port+'/test").catch(()=>{});'+
    'fetch("secret.json").then(r=>r.text()).then(t=>document.querySelector("div").textContent=t);'+
    'console.error("example diagnostic");throw Error("deliberately broken")</script>');
  const out=await run({viewport:'mobile'});
  assert.equal(calls,0);
  assert.equal(out.failed,true);
  assert.match(out.text,/example diagnostic/);
  assert.match(out.text,/deliberately broken/);
  assert.match(out.text,/missing\.js/);
  assert.match(out.text,/secret\.json/);
  assert.match(out.text,/overflow/);
  assert.doesNotMatch(out.text,/private-marker|outside content/);
});

test('ambiguous controls, hidden results and partial numbers cannot pass a browser check',{timeout:120000},async t=>{
  const {run,write}=await fixture(t);
  await write('index.html',meta+'<button>Run</button><button>Run</button><div>Total <b>1</b>0</div>'+
    '<div hidden>Total 1</div><span style="opacity:0">Total 1 invisible marker</span>');
  const ambiguous=await run({steps:'click Run\nexpect Total 10'});
  assert.equal(ambiguous.failed,true);
  assert.match(ambiguous.text,/More than one/);
  assert.equal(ambiguous.artifact.preview.results.length,1);
  const wrong=await run({steps:'expect Total 1'});
  assert.equal(wrong.failed,true);
  assert.match(wrong.text,/Expected text did not appear/);
  assert.doesNotMatch(wrong.text,/invisible marker/);
});

test('disconnecting during a check closes the preview and releases the folder lock',{timeout:90000},async t=>{
  const {run,projects,folder}=await fixture(t);
  let checking=false;
  const attempt=run({steps:'expect Absent'},{
    progress:message=>{if(message.startsWith('Checking')){checking=true;projects.detach()}}
  });
  await assert.rejects(attempt,{name:'AbortError'});
  assert.ok(checking);
  assert.equal(folder.busy,false);
});

async function chatFixture(t,confirmTests) {
  const base=await fixture(t);
  const server=await startServer({port:0,dataDir:base.dataDir,confirmTests,agent:()=>assert.fail('No cloud call')});
  base.shutdown.push(server.close);
  await server.store.updateSettings({activeModel:model,toolPolicy:'ask'});
  server.localModels.resolve=async id=>({name:'fixture.gguf',id});
  const {id:folderId}=await server.app.locals.projects.attach(base.root);
  const chat=await server.store.createChat();
  const assistant=await server.store.createAssistantChat({assistantId:(await server.store.listAssistants())[0].id});
  const post=(route,body)=>fetch(server.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(120000)});
  async function send(message,{mode=false,approve=()=>true,...args}={}) {
    const response=await post((mode?'assistant-chats/'+assistant.id:'chat/'+chat.id)+'/stream',
      {message,folderId,expectedModel:model,...args});
    if(!response.ok)return {status:response.status,...await response.json()};
    let rest='',last;
    const approvals=[];
    for await (const data of response.body.pipeThrough(new TextDecoderStream())){
      const lines=(rest+data).split('\n');rest=lines.pop();
      for (const line of lines.filter(l=>l.startsWith('data: '))){
        last=JSON.parse(line.slice(6));
        if(last.type==='approval'){
          approvals.push(last.approval.name);
          await post('tool-approvals/'+last.approval.id,{approved:await approve(last.approval)});
        }
      }
    }
    return {reply:last?.message,error:last?.error,approvals};
  }
  return {...base,...server,send,chat,assistant,folderId};
}

test('app test can repair a launch failure before a screenshot exists',{timeout:90000},async t=>{
  const {send,write,localModels}=await chatFixture(t,()=>true);
  await write('server.cjs','throw Error("App failed at startup");\n'+serverCode);
  const initial=await send('/apptest /cart node server.cjs\nexpect Save',{mode:true});
  const before=initial.reply.artifacts[0].preview;
  assert.equal(before.failed,true);
  assert.equal(before.image,undefined);
  localModels.streamChat=async opts=>{
    if (opts.responseSchema) return JSON.stringify({decision:'review',summary:'Server started',next:''});
    assert.match(opts.messages.at(-1).content,/App failed at startup/);
    await opts.executeTool('project_read',{path:'server.cjs'},'read');
    await opts.executeTool('project_patch',{changes_json:JSON.stringify([{path:'server.cjs',find:'throw Error("App failed at startup");',replacement:'// Startup fixed'}])},'fix');
    const result=await opts.executeTool('project_app',{program:'node',args:['server.cjs'],path:'/cart',steps:'expect Save'},'app');
    assert.equal(result.failed,false,result.text);
    return 'The page loaded.';
  };
  const result=await send('/work Fix and retest this failed preview.',{mode:true,previewId:before.id});
  assert.equal(result.error,undefined);
  assert.equal(result.reply.work.state,'review');
  assert.ok(result.reply.artifacts.at(-1).preview.image);
});

test('app test in chat uses current permissions and repairs only through the original approved server command',{timeout:150000},async t=>{
  const commands=[];
  const {write,store,send,chat,localModels,folderId}=await chatFixture(t,display=>{commands.push(display.command);return true});
  await write('server.cjs',serverCode.replace('?201:403','?202:403'));
  const command='/apptest mobile /cart node server.cjs {port}\n'+appArgs.steps;
  localModels.streamChat=()=>assert.fail('No inference for direct server commands');
  assert.equal((await send(command,{files:[{name:'x.txt',base64:'eA=='}]})).status,400);
  assert.match((await send(command,{approve:()=>false})).reply.content,/skipped/i);
  const revoked=await send(command,{approve:async()=>{await store.setToolEnabled('browser',false);return true}});
  assert.match(revoked.error,/blocked/);
  assert.match((await send(command)).reply.content,/Interactive browser/);
  assert.deepEqual(commands,[]);
  await store.setToolEnabled('browser',true);
  const initial=await send(command);
  assert.equal(initial.reply.privateTo,'local-command');
  assert.deepEqual(initial.approvals,['project_app']);
  const failed=initial.reply.artifacts[0].preview;
  assert.equal(failed.failed,true);
  assert.equal(failed.results.at(-1).reason,'Expected HTTP 201, received 202.');
  const previewId=failed.image.slice(0,-4);
  let passes=0;
  localModels.streamChat=async opts=>{
    if (opts.responseSchema) return JSON.stringify({decision:'review',summary:'Looks good',next:''});
    assert.deepEqual(opts.tools.map(t=>t.function.name).sort(),['project_app','project_list','project_patch','project_read','project_search']);
    assert.match(opts.messages.at(-1).content,/Use project_app with these exact arguments/);
    if (++passes===1) {
      assert.match(opts.messages.at(-1).content,/Expected HTTP 201, received 202/);
      await assert.rejects(opts.executeTool('project_app',{...appArgs,args:['another.js']},'other'),/original app command/);
      await opts.executeTool('project_read',{path:'server.cjs'},'read');
      const changes_json=JSON.stringify([{path:'server.cjs',find:'?202:403',replacement:'?201:403'}]);
      await opts.executeTool('project_patch',{changes_json},'patch');
      return 'Changed code.';
    }
    assert.equal(passes,2);
    const ok=await opts.executeTool('project_app',appArgs,'test');
    assert.equal(ok.failed,false,ok.text);
    return 'The API now returns 201.';
  };
  const repair=await send('/work Fix and retest this failed preview.',{previewId});
  assert.equal(repair.error,undefined);
  assert.equal(repair.reply.work.state,'review');
  assert.deepEqual(repair.reply.work.openChecks,[]);
  assert.equal(passes,2);
  assert.deepEqual(repair.approvals,['project_read','project_patch','project_app','project_read']);
  assert.deepEqual(repair.reply.work.editedFiles.map(f=>[f.path,f.status]),[['server.cjs','verified']]);
  assert.deepEqual(commands,['node server.cjs "{port}"','node server.cjs "{port}"']);
  assert.ok(!JSON.stringify(await store.getChat(chat.id)).includes(folderId));
});

test('direct assistant preview is local, requires both tools, handles revoked approval and can be inspected on the next turn',{timeout:120000},async t=>{
  const {send,store,localModels,assistant,url,folderId}=await chatFixture(t);
  localModels.streamChat=()=>assert.fail('Direct preview should not start inference');
  const preview=choice=>send('/preview index.html\nclick Add\nexpect Total 2',{mode:true,approve:choice});
  assert.equal((await send('/preview',{files:[{name:'draft.txt',base64:'aGk='}]})).status,400);
  assert.match((await preview(()=>false)).reply.content,/skipped/i);
  const changed=await preview(async()=>{await store.setToolEnabled('browser',false);return true});
  assert.match(changed.error,/blocked/);
  assert.match((await preview()).reply.content,/Interactive browser/);
  await store.setToolEnabled('browser',true);
  const result=await preview();
  assert.equal(result.reply.privateTo,'local-command');
  assert.deepEqual(result.approvals,['project_preview']);
  assert.match(result.reply.content,/Checks passed/);
  const saved=await store.getAssistantChat(assistant.id);
  assert.ok(!JSON.stringify(saved).includes(folderId));
  const snap=saved.messages.at(-1).artifacts[0].preview;
  const image=await fetch(url+'/api/project-previews/'+snap.image);
  assert.equal(image.status,200);
  assert.equal(image.headers.get('content-type'),'image/jpeg');
  assert.equal((await fetch(url+'/api/project-previews/not-a-file.jpg')).status,400);
  let turn;
  localModels.streamChat=async opts=>{turn=opts;opts.onDelta('I saw the test.')};
  await send('Which buttons were found?',{mode:true});
  assert.match(turn.messages.at(-1).content,/Total 2/);
  assert.doesNotMatch(JSON.stringify(turn.messages),/\.jpg|data:image/);
  await send('An unrelated follow-up',{mode:true});
  assert.doesNotMatch(JSON.stringify(turn.messages),/Total 2/);
});

test('task cannot finish a broken button until the same browser test passes after a verified patch',{timeout:150000},async t=>{
  const {send,localModels,root}=await chatFixture(t);
  const steps='click Add\nexpect Total 1';
  let pass=0;
  localModels.streamChat=async opts=>{
    if (opts.responseSchema) return JSON.stringify({decision:'review',summary:'Ready',next:''});
    assert.ok(opts.tools.some(t=>t.function.name==='project_preview'));
    const tool=opts.executeTool;
    if(++pass===1) {
      const failed=await tool('project_preview',{path:'index.html',steps},'before');
      assert.equal(failed.failed,true);
      assert.match(failed.text,/Total 2/);
      return 'This is fine.';
    }
    assert.match(opts.messages.at(-1).content,/Resolve the failed action/);
    await tool('project_read',{path:'counter.js'},'read');
    const changes_json=JSON.stringify([{path:'counter.js',find:'n+=2',replacement:'n+=1'}]);
    await tool('project_patch',{changes_json},'edit');
    const passed=await tool('project_preview',{viewport:'desktop',steps},'after');
    assert.equal(passed.failed,false);
    return 'The repaired button now adds one.';
  };
  const result=await send('/work Fix and test the Add button');
  assert.equal(result.error,undefined);
  assert.equal(pass,2);
  assert.equal(result.reply.work.state,'review');
  assert.deepEqual(result.reply.work.openChecks,[]);
  assert.deepEqual(result.approvals,['project_preview','project_read','project_patch','project_preview','project_read']);
  assert.deepEqual(result.reply.work.editedFiles.map(f=>[f.path,f.status]),[['counter.js','verified']]);
  assert.deepEqual(result.reply.artifacts.map(a=>a.preview.failed),[true,false]);
  assert.deepEqual(result.reply.steps.map(s=>s.status),['failed','done','done','done','done']);
  assert.equal(await fs.readFile(path.join(root,'counter.js'),'utf8'),broken.replace('n+=2','n+=1'));
});

test('Fix and retest binds a failed preview to its chat, folder, viewport and final edit',{timeout:150000},async t=>{
  const {send,localModels,app,root,store}=await chatFixture(t);
  const steps='click Add\nexpect Total 1';
  const initial=await send('/preview mobile index.html\n'+steps,{mode:true});
  const preview=initial.reply.artifacts[0].preview;
  assert.equal(preview.failed,true);
  const previewId=preview.image.slice(0,-4);
  const repair=opts=>send('/work Fix and retest this failed preview.',{mode:true,previewId,...opts});
  assert.equal((await repair({mode:false})).status,409);
  assert.equal((await send('/resume',{mode:true,previewId})).status,400);
  assert.equal((await repair({previewId:'untrusted'})).status,400);
  await store.setToolEnabled('browser',false);
  assert.equal((await repair()).status,403);
  await store.setToolEnabled('browser',true);
  await fs.mkdir(path.join(root,'other'));
  const other=await app.locals.projects.attach(path.join(root,'other'));
  assert.equal((await repair({folderId:other.id})).status,409);
  const folderId=(await app.locals.projects.attach(root)).id;
  let pass=0;
  localModels.streamChat=async opts=>{
    if (opts.responseSchema) return JSON.stringify({decision:'review',summary:'All done',next:''});
    assert.deepEqual(opts.tools.map(t=>t.function.name).sort(),['project_list','project_patch','project_preview','project_read','project_search']);
    assert.match(opts.messages.at(-1).content,/This preview still needs a passing run/);
    assert.ok(opts.messages.at(-1).content.includes(JSON.stringify({path:'index.html',viewport:'mobile',steps})));
    assert.ok(!JSON.stringify(opts.messages).includes(previewId));
    const test=viewport=>opts.executeTool('project_preview',{path:'index.html',viewport,steps},'test');
    const patch=async(find,replacement)=>{
      await opts.executeTool('project_read',{path:'counter.js'},'read');
      const changes_json=JSON.stringify([{path:'counter.js',find,replacement}]);
      await opts.executeTool('project_patch',{changes_json},'write');
    };
    if (++pass===1) {
      await patch('n+=2','n+=1');
      await test('desktop');
    } else if (pass===2) {
      await test('mobile');
      await patch('n+=1','n++');
    } else {
      assert.equal(pass,3);
      assert.match(opts.messages.at(-1).content,/Unresolved project checks/);
      await test('desktop');
      await test('mobile');
    }
    return 'Looks fixed.';
  };
  const result=await repair({folderId});
  assert.equal(result.error,undefined);
  assert.equal(pass,3);
  assert.equal(result.reply.work.state,'review');
  assert.deepEqual(result.reply.work.openChecks,[]);
  assert.deepEqual(result.reply.artifacts.map(a=>a.preview.view),['desktop','mobile','desktop','mobile']);
  assert.deepEqual(result.reply.work.testRuns.map(t=>t.status),['passed','passed']);
  assert.equal(await fs.readFile(path.join(root,'counter.js'),'utf8'),broken.replace('n+=2','n++'));
  const goodId=result.reply.artifacts.at(-1).preview.image.slice(0,-4);
  assert.equal((await repair({folderId,previewId:goodId})).status,409);
});
