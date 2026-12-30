import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {analysisPlan,tableRequest,tablesFrom} from '../server/analysis.js';
import {documentText,parseFiles} from '../server/documents.js';
import {documentSearch,selectedDocuments} from '../server/document-search.js';
import {fileAction,workspaceFile,workspaceList} from '../server/workspace.js';
import {actionRequest} from '../server/requests.js';
import {startServer} from '../server/index.js';

const model='opencode/deepseek-v4.1-flash-free';
const prompt=[
  'No tools or files. Generate a synthetic Jarvis QA fixture. Return only a JSON object.',
  'rows must be four arrays [region,amount]. Two East and two West, decimal strings with at most two decimal places, include a negative and 0.1.',
  'sums must be an object with exact East and West totals as decimal strings.',
  'order must contain four integer page numbers from 1 to 3, out of order with one repeated. Include all three numbers.',
  'expected must be four labels in that order for pages 1 Oak, 2 Pine, 3 Birch. No explanation.'
].join(' ');

async function fixture(root){
  const bundled=path.join(process.env.LOCALAPPDATA||'','Programs','ai.opencode.desktop','opencode-cli.exe');
  const cli=await fs.access(bundled).then(()=>bundled,()=> 'opencode');
  const env={...process.env,XDG_DATA_HOME:root,XDG_CACHE_HOME:root,XDG_CONFIG_HOME:root,
    OPENCODE_CONFIG_CONTENT:JSON.stringify({permission:{'*':'deny'},share:'disabled'})};
  let output;
  try{
    ({stdout:output}=await promisify(execFile)(cli,['run','--standalone','--archived','--format','json','--model',model,prompt],
      {cwd:root,env,windowsHide:true,timeout:120000,maxBuffer:1024*1024}));
  }catch(error){
    output=error.stdout;
    if(!output)throw new Error('OpenCode did not return a result. Check installation and connectivity.');
  }
  return readFixture(output);
}

export function readFixture(output){
  let answer='';
  for(const line of output.trim().split(/\r?\n/)){
    if(!line.startsWith('{'))continue;
    const event=JSON.parse(line);
    if(event.type==='error'){
      const wait=Number(event.error?.retryAfterMs);
      if(event.error?.status===429)throw new Error('OpenCode DeepSeek free usage limit reached.'+
        (wait>0?' Retry after '+Math.ceil(wait/60000)+' minutes.':''));
      throw new Error('OpenCode DeepSeek did not complete the request.');
    }
    if(event.type==='tool_use')throw new Error('Unexpected tool request during fixture generation.');
    if(event.type==='text' && typeof event.part?.text==='string')answer+=event.part.text;
  }
  if(!answer || answer.length>4096)throw new Error('Expected a short JSON answer from DeepSeek.');
  const json=answer.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,'');
  return JSON.parse(json);
}

// Only validated literals enter a disposable workspace. Model output is
// never executed or used as a file path. Check its arithmetic independently.
function cents(value){
  assert.equal(typeof value,'string');
  assert.match(value,/^-?\d{1,8}(?:\.\d{1,2})?$/);
  const [whole,fraction='']=value.replace(/^-/,'').split('.');
  return (Number(whole)*100+Number(fraction.padEnd(2,'0')))*(value.startsWith('-')?-1:1);
}

// Drive the same streaming endpoints as the desktop app. No inference or
// external actions should be needed to search the synthetic documents.
async function verifyChats(root,pdfs,label){
  const unexpected=()=>assert.fail('Unexpected model call during local search');
  const server=await startServer({port:0,dataDir:root,agent:unexpected});
  try{
    const {store,url}=server;
    const expectedModel={type:'agent'};
    await store.updateSettings({activeModel:expectedModel});
    const chat=await store.createChat();
    const assistant=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
    for(const route of ['chat/'+chat.id,'assistant-chats/'+assistant.id]){
      async function find(fields){
        const response=await fetch(url+'/api/'+route+'/stream',{method:'POST',
          headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),
          body:JSON.stringify({message:'/find '+label,expectedModel,...fields})});
        assert.equal(response.status,200);
        const events=(await response.text()).split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)));
        const last=events.at(-1);
        assert.equal(last?.type,'done',last?.error);
        assert.equal(last.message.model,'command');
        assert.equal(last.message.privateTo,'local-command');
        return {id:events.find(event=>event.type==='meta').userMessage.id,text:last.message.content};
      }
      const refs=[];
      for(const base64 of pdfs){
        const {id}=await find({files:[{name:'Report.pdf',base64}]});
        refs.push({id,index:0});
      }
      await find({files:[{name:'New.txt',base64:Buffer.from(label+' excluded').toString('base64')}]});
      const selected=await find({docRefs:refs});
      assert.match(selected.text,/^3 matches/);
      assert.match(selected.text,/File 1 · Report\.pdf/);
      assert.match(selected.text,/File 2 · Report\.pdf/);
      assert.doesNotMatch(selected.text,/excluded/);
      assert.equal((await find({})).text,selected.text);
    }
  }finally{await server.close()}
}

export async function verifyFixture({rows,sums,order,expected},root,provider='DeepSeek'){
  assert.ok(Array.isArray(rows) && rows.length===4);
  const totals={East:0,West:0};
  for(const pair of rows){
    assert.ok(Array.isArray(pair) && pair.length===2 && ['East','West'].includes(pair[0]));
    totals[pair[0]]+=cents(pair[1]);
  }
  assert.equal(rows.filter(([region])=>region==='East').length,2);
  assert.ok(rows.some(([,amount])=>cents(amount)<0) && rows.some(([,amount])=>cents(amount)===10));
  for(const region of Object.keys(totals))assert.equal(cents(sums[region]),totals[region],'Incorrect '+provider+' total for '+region);
  const labels=['Oak','Pine','Birch'];
  assert.ok(Array.isArray(order) && order.length===4 && new Set(order).size===3 &&
    order.every(n=>[1,2,3].includes(n)) && order.some((n,i)=>i && n<order[i-1]));
  assert.deepEqual(expected,order.map(n=>labels[n-1]));
  const name='Sales.xlsx';
  await fileAction('create_file',{name,content:['Region\tAmount',...rows.map(line=>line.join('\t'))].join('\n')},root);
  const [saved]=await workspaceList(root);
  assert.equal(saved.name,name);
  const bytes=await workspaceFile(root,name);
  assert.equal(bytes.length,saved.bytes);
  const tables=tablesFrom(await parseFiles([{name,base64:bytes.toString('base64')}]));
  const query=tableRequest('/analyze sum Amount by Region',tables);
  const report=analysisPlan(tables,query.args).run().artifact.analysis;
  assert.deepEqual(Object.fromEntries(report.rows.map(([key,value])=>[key,cents(value)])),totals);
  for(const label of labels)await fileAction('create_file',{name:label+'.pdf',content:label},root);
  for(const content of ['Merge Oak.pdf and Pine.pdf as Pair.pdf','Merge Pair.pdf and Birch.pdf as All.pdf',
    'Extract pages '+order.join(',')+' from All.pdf and save as Ordered.pdf']){
    const action=actionRequest([{role:'user',content}]);
    assert.equal(action.name,'arrange_pdf');
    await fileAction(action.name,action.args,root);
  }
  const result=await documentText('Ordered.pdf',await workspaceFile(root,'Ordered.pdf'));
  assert.deepEqual(result.trim().split(/\s+/),expected);
  // Same filename, different page order, followed by a conflicting upload.
  const messages=[],pdfs=[];
  for(const pdf of ['All.pdf','Ordered.pdf']){
    const base64=(await workspaceFile(root,pdf)).toString('base64');
    pdfs.push(base64);
    const documents=await parseFiles([{name:'Report.pdf',base64}],null,{forSearch:true});
    messages.push({id:randomUUID(),role:'user',documents});
  }
  const refs=messages.map(({id})=>({id,index:0}));
  const repeated=expected.find((label,i)=>expected.indexOf(label)!==i);
  messages.push({id:randomUUID(),role:'user',documents:[{name:'Report.pdf',text:repeated+' excluded'}]});
  const docs=selectedDocuments(messages,refs);
  assert.match(documentSearch(docs,repeated,false).report,/^3 matches/);
  const {prompt}=documentSearch(docs,repeated,true);
  const evidence=JSON.parse(prompt.split('\n').at(-1));
  assert.equal(evidence.length,3);
  for(const [index,pages] of [labels,expected].entries()){
    const found=evidence.filter(p=>p.file==='File '+(index+1)+' · Report.pdf');
    assert.deepEqual(found.map(p=>p.location),pages.flatMap((label,i)=>
      label===repeated?['Page '+(i+1)+' · Line 1']:[]));
  }
  assert.doesNotMatch(prompt,/excluded/);
  await verifyChats(root,pdfs,repeated);
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-deepseek-'));
  try{
    const data=await fixture(root);
    await verifyFixture(data,path.join(root,'jarvis'));
    console.log('PASS',model,'verified workbook totals, PDF order, citations and document selection in both chats.');
  }catch(error){
    console.error('FAIL',model,error.message);
    process.exitCode=1;
  }finally{
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
}
