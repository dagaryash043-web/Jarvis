import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {ProjectFiles} from '../server/project-files.js';
import {fileFilter,readLimit,shareOut} from '../server/project-reading.js';
import {closest,looseMatch} from '../server/edit-match.js';
import {localFunctions} from '../server/local-models.js';
import {buildToolDefinitions} from '../server/tools.js';
import {streamOpenAiChat} from '../server/upstream.js';
import {confirmActions,workEvidence} from '../server/work-evidence.js';
import {prepareWork,runWork,workRequest} from '../server/work.js';

const local={kind:'gguf'};
async function fixture(t,limit) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-reading-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  await fs.mkdir(path.join(root,'src'));
  await fs.mkdir(path.join(root,'data'));
  const write=(name,body)=>fs.writeFile(path.join(root,name),body);
  const read=name=>fs.readFile(path.join(root,name),'utf8');
  const projects=new ProjectFiles(path.join(root,'data'));
  const {id}=await projects.attach(root);
  const options={reads:new Map(),signal:new AbortController().signal,recheck:async()=>{},readLimit:limit,trackEdits:true};
  const plan=(name,args={})=>projects.plan(projects.session(id),'project_'+name,args,options);
  const run=async(name,args)=>(await plan(name,args)).run();
  const patch=edits=>run('patch',{changes_json:JSON.stringify(edits)});
  return {root,write,read,plan,run,patch,options};
}
const rows=(count,word)=>Array.from({length:count},(_,i)=>word+' '+(i+1)).join('\n');

test('one read returns several files, names each path for approval and keeps the folder checks',async t=>{
  const f=await fixture(t,readLimit(local,65536));
  await f.write('src/a.js','const a=1;\nconst b=2;\n');
  await f.write('src/b.js','const c=3;');
  await f.write('.env','TOKEN=private');
  await f.write('secrets.json','private');
  const step=await f.plan('read',{path:'src/a.js',line:2,paths:['src/b.js','SRC\\A.js','.env','secrets.json','src/none.js','../x.js']});
  assert.equal(step.display.path,'src/a.js');
  assert.equal(step.display.start_line,2);
  assert.deepEqual(step.display.more_paths,['src/b.js','.env','secrets.json','src/none.js','../x.js']);
  const result=await step.run();
  assert.match(result.text,/^Read 2 files: src\/a\.js, src\/b\.js\. Not read: \.env, secrets\.json, src\/none\.js, \.\.\/x\.js\./);
  assert.match(result.text,/=== src\/a\.js · lines 2–3 of 3\n2  const b=2;/);
  assert.match(result.text,/=== src\/b\.js · lines 1–1 of 1\n1  const c=3;/);
  assert.match(result.text,/=== src\/none\.js · not read: File not found/);
  assert.doesNotMatch(result.text,/private|const a=1/);
  assert.deepEqual([...f.options.reads.keys()],['src/a.js','src/b.js']);
  assert.match((await f.patch([{path:'src/a.js',find:'a=1',replacement:'a=5'},{path:'src/b.js',find:'c=3',replacement:'c=6'}])).summary,/verified 2 file/);
  await assert.rejects(f.run('read',{path:'.env',paths:['src/none.js']}),/None of these files.*Hidden files/);
  await assert.rejects(f.plan('read',{path:'src/a.js',paths:'src/b.js'}),/list of up to 12/);
  await assert.rejects(f.plan('read',{path:'src/a.js',paths:Array(13).fill('src/b.js')}),/list of up to 12/);
});

test('files share the limit fairly and shortened ones can be continued without a gap',async t=>{
  assert.deepEqual(shareOut([100,9000,50,9000],4150),[100,2000,50,2000]);
  const limit=readLimit(local,32768), f=await fixture(t,limit);
  assert.equal(limit,24000);
  await f.write('src/big.js',rows(6000,'big'));
  await f.write('src/wide.js','w'.repeat(50000));
  await f.write('src/small.js',rows(40,'small'));
  const {text,summary}=await f.run('read',{path:'src/big.js',paths:['src/small.js','src/wide.js']});
  assert.ok(text.length<=limit && text.length>limit*0.9,String(text.length));
  assert.match(text,/^Read 3 files: src\/big\.js \(shortened\), src\/small\.js, src\/wide\.js \(shortened\)\./);
  assert.match(summary,/3 files \(2 shortened\)/);
  assert.match(text,/small 40\n/);
  const next=Number(text.match(/Continue with project_read path "src\/big\.js" at line (\d+)/)[1]);
  assert.ok(text.includes('\n'+(next-1)+'  big '+(next-1)+'\n') && !text.includes('  big '+next+'\n'));
  assert.match((await f.run('read',{path:'src/big.js',line:next})).text,new RegExp('^'+next+'  big '+next+'\n'));
  const column=Number(text.match(/"src\/wide\.js" at line 1 column (\d+)/)[1]);
  assert.equal(text.match(/1  (w+)\n/)[1].length,column-1);
});

test('limits follow the context, and the longer read reaches local and cloud models uncut',async t=>{
  assert.deepEqual([4096,16384,32768,262144].map(size=>readLimit(local,size)),[5600,9830,24000,24000]);
  assert.equal(readLimit({kind:'openai'}),48000);
  assert.equal(readLimit({kind:'openai',local:true}),14400);
  const f=await fixture(t,24000);
  await f.write('src/big.js',rows(6000,'big'));
  const functions=localFunctions(buildToolDefinitions({'project-files':true}),(name,args)=>
    name==='project_read'?f.run('read',args):{text:'x'.repeat(30000)});
  const text=await functions.project_read.handler({path:'src/big.js',line:null,column:null,paths:null});
  assert.ok(text.length>20000 && /Continue at line \d+$/.test(text));
  assert.ok((await functions.project_search.handler({query:'x'})).length<=6000);
  f.options.readLimit=readLimit({kind:'openai'});
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    requests.push(JSON.parse(body));
    const delta=requests.length===1?{tool_calls:[{index:0,id:'c1',type:'function',function:{name:'project_read',arguments:'{"path":"src/big.js"}'}}]}:{content:'Done'};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:requests.length===1?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  await streamOpenAiChat({baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'fixture',messages:[{role:'user',content:'Read'}],
    tools:buildToolDefinitions({'project-files':true}),executeTool:(name,args)=>f.run('read',args),onDelta(){},signal:new AbortController().signal});
  const sent=requests[1].messages.find(message=>message.role==='tool').content;
  assert.ok(sent.length>40000 && /Continue at line \d+$/.test(sent),String(sent.length));
});

test('search can be limited by file name and keeps the filter across pages',async t=>{
  const only=(filter,names)=>names.filter(fileFilter(filter));
  const names=['a.ts','src/b.tsx','src/deep/c.js','src/d.js','my.test.js'];
  assert.deepEqual(only('*.ts, *.tsx',names),['a.ts','src/b.tsx']);
  assert.deepEqual(only('*.{ts,tsx}',names),['a.ts','src/b.tsx']);
  assert.deepEqual(only('src/**/*.js',names),['src/deep/c.js','src/d.js']);
  assert.deepEqual(only('?.JS',names),['src/deep/c.js','src/d.js']);
  const started=performance.now();
  assert.equal(fileFilter('*a'.repeat(90)+'b')('a'.repeat(3000)),false);
  assert.ok(performance.now()-started<1500);
  assert.throws(()=>fileFilter('!*.js'),/Use only/);
  const f=await fixture(t);
  await f.write('src/a.js',rows(300,'match '+'.'.repeat(60)));
  await f.write('src/a.css','match in css');
  const step=await f.plan('search',{query:'match',files:'*.js'});
  assert.equal(step.display.files,'*.js');
  let result=await step.run(), all=result.text;
  for(let cursor;(cursor=result.text.match(/cursor "([^"]+)"/)?.[1]);all+=result.text) {
    await assert.rejects(f.plan('search',{query:'match',files:'*.css',cursor}),/changed/);
    result=await f.run('search',{query:'match',cursor});
  }
  assert.equal(all.match(/src\/a\.js:\d+/g).length,300);
  assert.doesNotMatch(all,/css/);
  assert.match((await f.run('search',{query:'match',files:'*.py'})).text,/No files match \*\.py/);
});

test('a failed edit shows the closest real lines to the model and one short line to people',async t=>{
  const f=await fixture(t);
  const source=rows(80,'filler line')+'\nfunction total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n'+rows(80,'more');
  await f.write('src/a.js',source);
  await f.write('src/b.js','let x=1;\nshow(x);\nlet y=2;\nshow(x);\n');
  const wrong={path:'src/a.js',find:'function total(list) {\n  return list.reduce((sum, item) => sum + item.cost, 0);\n}',replacement:'x'};
  await assert.rejects(f.patch([wrong]),/Read the file/);
  await f.run('read',{path:'src/a.js',paths:['src/b.js']});
  const failure=async edits=>{
    const shown=[];
    const functions=localFunctions(buildToolDefinitions({'project-files':true}),(name,args)=>f.run('patch',args),(...end)=>shown.push(end[4]));
    return {text:await functions.project_patch.handler({changes_json:JSON.stringify(edits)}),shown:shown[0]};
  };
  const {text,shown}=await failure([wrong]);
  assert.match(text,/81  function total\(items\) \{\n82    return items\.reduce\(\(sum, item\) => sum \+ item\.price, 0\);\n83  \}/);
  assert.ok(text.length<1500,String(text.length));
  assert.equal(shown,'The original text is not in src/a.js. No file was changed.');
  const twice=await failure([{path:'src/b.js',find:'show(x);',replacement:'show(y);'}]);
  assert.match(twice.text,/occurs several times[\s\S]*1  let x=1;\n2  show\(x\);\n3  let y=2;[\s\S]*4  show\(x\);/);
  const both=await failure([wrong,{path:'src/b.js',find:'show(z, 1);',replacement:'q'}]);
  assert.match(both.text,/2 edits did not match[\s\S]*src\/a\.js[\s\S]*src\/b\.js/);
  assert.ok(both.text.length<1500);
  assert.ok(closest('x'.repeat(5000)+' needle word','needle words here').length<=1200);
  assert.match(closest('alpha','completely different words'),/No similar text/);
  assert.equal(await f.read('src/a.js'),source);
});

test('only line endings and spaces at line ends are forgiven, when the place is unique',async t=>{
  assert.equal(looseMatch('n=35','n=3 ','n=4'),null);
  assert.equal(looseMatch('a \nb\na\t\nb','a\nb','c'),null);
  assert.equal(looseMatch('  a\n  b','a\nb','c'),null);
  assert.equal(looseMatch('"a  b"','"a b"','c'),null);
  const f=await fixture(t);
  const original='first\r\nif (a) {  \n  run();\t\n}\nlast\r\n';
  await f.write('src/a.js',original);
  await f.run('read',{path:'src/a.js'});
  const args={changes_json:JSON.stringify([{path:'src/a.js',find:'if (a) {\n  run();\n}',replacement:'if (b) {\n  stop();\n}'}])};
  const step=await f.plan('patch',args);
  assert.match(step.display.changes,/line 2 · line endings or spaces at line ends differ\n- if \(a\) \{ {2}\n- {3}run\(\);\t\n- \}\n\+ if \(b\)/);
  const result=await step.run();
  assert.match(result.text,/^src\/a\.js\nsrc\/a\.js · line 2: matched although/);
  assert.equal(await f.read('src/a.js'),'first\r\nif (b) {\n  stop();\n}\nlast\r\n');
  assert.deepEqual(result.written.map(file=>file.path),['src/a.js']);
  // Two places that differ only at line ends stay ambiguous.
  await f.write('src/b.js','x();  \ny();\nx();\t\ny();\n');
  await f.run('read',{path:'src/b.js'});
  await assert.rejects(f.patch([{path:'src/b.js',find:'x();\ny();',replacement:'z();'}]),/not in src\/b\.js/);
});

test('a task review treats a read of many files as one result with the usual cut',async()=>{
  const work=prepareWork(workRequest('/work Compare the files'),{});
  let results;
  const body='Read 12 files: '+Array.from({length:12},(_,i)=>'src/f'+i+'.js').join(', ')+'.\n'+'x'.repeat(23000);
  await runWork(work,{check:async()=>{},checkpoint:async()=>{},update(){},
    options:{messages:[{role:'user',content:work.objective}],signal:new AbortController().signal,executeTool:async()=>({text:body,summary:'Read 12 files'})},
    stream:async opts=>{
      if(opts.responseSchema){results=JSON.parse(opts.messages[0].content).results;return JSON.stringify({decision:'review',summary:'Compared',next:''})}
      await opts.executeTool('project_read',{path:'src/f0.js',paths:['src/f1.js']},'r');
      return 'Compared.';
    }});
  assert.equal(results.length,1);
  assert.ok(results[0].detail.length<=2400 && /src\/f11\.js/.test(results[0].detail));
  const checks=workEvidence('1. Read project file src/a.js\n2. Read project file src/b.js\n3. Read project file src/c.js');
  confirmActions(checks,'project_read',{path:'src/a.js',paths:['src/b.js','src/c.js']},false,{readPaths:['src/a.js','src/b.js']});
  assert.deepEqual(checks.map(item=>!!item.done),[true,true,false]);
});

test('the default tool list did not grow',()=>{
  const defs=buildToolDefinitions({'project-files':true,browser:true}).filter(def=>def.function.name.startsWith('project_'));
  assert.ok(JSON.stringify(defs).length<=7393);
  assert.ok(JSON.stringify(localFunctions(defs,()=>{})).length<=9705);
  const read=defs.find(def=>def.function.name==='project_read').function.parameters;
  assert.deepEqual(read.required,['path']);
  assert.equal(read.properties.paths.type,'array');
});
