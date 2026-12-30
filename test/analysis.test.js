import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync, unzipSync, strFromU8 } from 'fflate';
import { tablesFrom, tableRequest, analysisPlan, exportAnalysis } from '../server/analysis.js';
import { parseFiles } from '../server/documents.js';
import {editCells,parseCells} from '../server/edit-cells.js';
import {workbookText} from '../server/workbook.js';
import { runCode } from '../server/code-runner.js';
import { localFunctions } from '../server/local-models.js';
import { buildToolDefinitions } from '../server/tools.js';
import { startServer } from '../server/index.js';
import { imageRequest } from '../server/images.js';

const raw='Region,Sales,Channel\r\n"North, A",0.1,Retail\r\nSouth,-5,Online\r\n"North, A",0.2,retail\r\nEast,,Retail';
const sales={name:'Sales.csv',text:raw};
const table=tablesFrom([sales]);
const fixture=(name,value)=>({name,base64:Buffer.from(value).toString('base64')});
const calculate=(args,tables=table)=>analysisPlan(tables,args).run().artifact.analysis;

const orders={name:'orders.csv',text:'Customer ID,Amount,Name\n001,0.1,One\n001,0.2,Two\n002,19,Three\n,12,Four\nx,13,Five'};
const customers={name:'customers.tsv',text:'Code\tRegion\tName\n 001 \tNorth\t=2+3\n002\tSouth\tBeta\n1\tOther\tGamma\n\tBlank\tEmpty\nX\tEast\tUpper'};
const pair=tablesFrom([orders,customers]);
const joinCommand=(kind='left',tail='')=>'/analyze '+kind+' join 1 and 2 on "Customer ID" = "Code"'+tail;

test('joins preserve exact keys and source order, expose unmatched rows and export text without formulas',async()=>{
  const rows=kind=>calculate(tableRequest(joinCommand(kind),pair).args,pair);
  const all=rows('full');
  assert.deepEqual(all.headers,['Match','1.Customer ID','1.Amount','1.Name','2.Code','2.Region','2.Name']);
  assert.deepEqual(all.rows.map(row=>row[0]),['Both','Both','Both','Left only','Left only','Right only','Right only','Right only']);
  assert.equal(all.join.matched,3);
  assert.equal(all.join.reused,1);
  assert.equal(all.rows[0][6],'=2+3');
  assert.deepEqual(rows('unmatched').rows.map(row=>row[3]),['Four','Five']);
  assert.equal(rows('inner').rows.length,3);
  assert.equal(rows('left').rows.length,5);
  const bytes=await exportAnalysis(all);
  assert.doesNotMatch(strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']),/<f[ >]/);
  const [again]=tablesFrom(await parseFiles([fixture('report.xlsx',bytes)]));
  assert.deepEqual(again.rows,all.rows);
  assert.deepEqual(again.columns,all.headers);
});

test('join calculations support precise sums, filters, repeated left keys and qualified columns',()=>{
  const calc=(request,t=pair)=>calculate(tableRequest(request,t).args,t);
  assert.deepEqual(calc(joinCommand('inner',' then sum Amount by Region')).rows,[['North','0.3'],['South','19']]);
  assert.deepEqual(calc(joinCommand('left',' then sum 1.Amount by Match')).rows,[['Both','19.3'],['Left only','25']]);
  assert.deepEqual(calc(joinCommand('inner',' then count rows by Region where 1.Name=three')).rows,[['South','1']]);
  assert.throws(()=>calc(joinCommand('inner',' then count Name')),/Ambiguous/);
  const awkward=tablesFrom([{name:'left.csv',text:'Key,Created by team\nz,2'},{name:'right.csv',text:'Key,"Team ""A"""\nz,Engineering'}]);
  assert.deepEqual(calc('/analyze join 1 and 2 on "Key" = "Key" then sum "1.Created by team" by "2.Team \\"A\\""',awkward).rows,[['Engineering','2']]);
  assert.deepEqual(calc('/analyze inner join 1 and 2 on Key',awkward).rows,[['Both','z','2','z','Engineering']]);
  assert.equal(calc('/analyze unmatched join 1 and 2 on Key',awkward).rows.length,0);
});

test('join rejects ambiguous totals, wrong tables and excessive expansion only after approval for row data',()=>{
  const repeated=tablesFrom([orders,{name:'multiple.csv',text:'Code,City\n001,Rome\n001,Paris'}]);
  const plan=command=>analysisPlan(repeated,tableRequest(command,repeated).args);
  const total=plan(joinCommand('inner',' then sum Amount by City'));
  assert.doesNotMatch(JSON.stringify(total.display),/Rome|Paris/);
  assert.throws(()=>total.run(),/more than one right row/i);
  const pairs=plan(joinCommand('inner')).run();
  assert.equal(pairs.artifact.analysis.rows.length,4);
  assert.match(pairs.summary,/4 matching pairs/);
  assert.throws(()=>plan('/analyze join 1 and 1 on Code'),/two different tables/i);
  assert.throws(()=>plan('/analyze join 1 and 2 on Bad'),/matching column/i);
  const big=tablesFrom(['a','b'].map(name=>({name:name+'.csv',text:'Key\n'+'dup\n'.repeat(200)})));
  assert.throws(()=>calculate(tableRequest('/analyze join 1 and 2 on Key',big).args,big),/too many cells/);
});

test('GGUF optional tool fields can be left unused without inventing inputs',async()=>{
  const defs=buildToolDefinitions({analysis:true,browser:true});
  const calls=[];
  const fn=localFunctions(defs,async(name,args)=>{
    calls.push(args);
    return name==='analyze_table'?analysisPlan(table,args).run():{text:'ok'};
  });
  assert.equal(fn.analyze_table.params.properties.filter_value.oneOf[0].type,'null');
  assert.ok(!defs.find(t=>t.function.name==='analyze_table').function.parameters.properties.filter_value.oneOf);
  const measure={operation:'sum',column:'Sales',group_by:'Region'};
  const result=await fn.analyze_table.handler({...measure,table:null,filter_column:null,filter_value:null,sort:null,chart:null});
  assert.equal(JSON.parse(result).rows[0][1],'0.3');
  assert.equal(calculate({...measure,filter_column:'',filter_value:''}).rows[0][1],'0.3');
  await fn.browser_action.handler({action:'read',url:null,control:null,text:null,direction:null});
  assert.deepEqual(calls,[measure,{action:'read'}]);
});

test('CSV, TSV, filters, grouped decimal calculations and missing values',()=>{
  const query=tableRequest('/analyze sum Sales by Region where Channel=Retail\n\n[Attached files: Sales.csv]',table);
  const report=calculate(query.args);
  assert.deepEqual(report.rows,[['North, A','0.3'],['East','']]);
  assert.equal(report.missing,1);
  assert.equal(report.matched,3);
  assert.equal(report.chart,'bar');
  const params={column:'Sales',group_by:'Region',sort:'ascending'};
  assert.deepEqual(calculate({...params,operation:'median'}).rows,[['South','-5'],['North, A','0.15'],['East','']]);
  assert.deepEqual(calculate({operation:'summary'}).rows[1],['Sales','3','1','3','-4.7','-1.566666666666667','0.1','-5','0.2']);
  assert.deepEqual(calculate({operation:'count',group_by:'Region'}).rows,[['North, A','2'],['South','1'],['East','1']]);
  assert.deepEqual(calculate(tableRequest('/analyze count by Region',table).args).rows,[['North, A','2'],['South','1'],['East','1']]);
  assert.deepEqual(calculate({operation:'distinct',column:'Region'}).rows,[['All rows','3']]);
  assert.equal(calculate(tableRequest('What is the total Sales by Region?',table).args).rows[0][1],'0.3');
  assert.equal(tableRequest('What is the total size of France?',table),null);
  assert.equal(imageRequest('Draw a line chart Sales by Region'),null);
  assert.equal(tableRequest('Draw a line chart Sales by Region',table).args.chart,'line');
  const inputs=tablesFrom([
    {name:'Cost.tsv',text:'Item\tCost\n"Line\nbreak"\t4\n'},
    {name:'Cost.csv',text:'"Item";"Cost"\n"X;Y";17'},
    {name:'Data.csv',text:'City,Note\nRome,"Hi; there"\n'}
  ]);
  assert.deepEqual(inputs.map(t=>t.rows?.[0]),[['Line\nbreak','4'],['X;Y','17'],['Rome','Hi; there']]);
  assert.deepEqual(calculate(tableRequest('/analyze 2 sum Cost',inputs).args,inputs).rows,[['All rows','17']]);
  assert.throws(()=>calculate({operation:'summary'},inputs),/Choose a table/);
});

test('large grouped reports keep every row in chat and give the model a valid preview',()=>{
  const input=tablesFrom([{name:'large.csv',text:'Region,Sales\n'+Array.from({length:1000},(_,i)=>'Store '+i+','+i).join('\n')}]);
  const result=analysisPlan(input,{operation:'sum',group_by:'Region',column:'Sales',sort:'descending'}).run();
  assert.equal(result.artifact.analysis.rows.length,1000);
  assert.ok(result.text.length<6000);
  const preview=JSON.parse(result.text);
  assert.ok(preview.moreRows);
  assert.deepEqual(preview.rows[0],['Store 999','999']);
});

test('invalid data never silently produces a partial or unit-free sum',()=>{
  for (const text of ['A,A\n1,2','A,B\n1,2,3','A,B\n"missing,4','A,B\n,']) {
    assert.throws(()=>calculate({operation:'summary'},tablesFrom([{name:'test.csv',text}])));
  }
  assert.throws(()=>calculate({operation:'sum',column:'Region'}),/nonnumeric/);
  assert.throws(()=>calculate({operation:'sum',column:'Sales',filter_column:'Region'}),/both/);
  assert.throws(()=>calculate({operation:'sum',column:'Sales',filter_column:'Region',filter_value:'East'}),/no numbers/);
  assert.throws(()=>calculate({operation:'count',filter_column:'Region',filter_value:'Absent'}),/No rows/);
  assert.throws(()=>calculate({operation:'sum',column:'Unknown'}),/Column not found/);
  assert.throws(()=>calculate({operation:'sum',column:'Price'},tablesFrom([{name:'prices.csv',text:'Price\n25\n€3.99'}])),/nonnumeric/);
});

test('XLSX restores sheet order, shared text, sparse cells, dates and cached results',async()=>{
  const files={
    'xl/workbook.xml':'<workbook xmlns:r="relationships"><sheets><sheet name="Main" r:id="r2"/><sheet name="Other" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="/xl/worksheets/a.xml"/><Relationship Id="r2" Target="worksheets/b.xml"/></Relationships>',
    'xl/sharedStrings.xml':'<sst><si><r><t>Da</t></r><r><t>te</t></r></si><si><t>Price</t></si></sst>',
    'xl/styles.xml':'<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/b.xml':'<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Item</t></is></c><c r="C1" t="s"><v>1</v></c></row><row><c r="A2" s="1"><v>45292</v></c><c r="C2"><f>3+4</f><v>7</v></c></row></sheetData></worksheet>',
    'xl/worksheets/a.xml':'<worksheet><sheetData><row><c r="A1" t="s"><v>1</v></c></row><row><c r="A2"><f>27*99</f></c></row></sheetData></worksheet>'
  };
  const bytes=zipSync(Object.fromEntries(Object.entries(files).map(([key,value])=>[key,strToU8(value)])));
  const tables=tablesFrom(await parseFiles([fixture('test.xlsx',bytes)]));
  assert.deepEqual(tables.map(t=>t.source),['test.xlsx · Main','test.xlsx · Other']);
  assert.deepEqual(tables[0].rows,[['2024-01-01','','7']]);
  assert.deepEqual(calculate({operation:'sum',table:1,column:'Price'},tables).rows,[['All rows','7']]);
  assert.throws(()=>calculate({operation:'sum',table:2,column:'Price'},tables),/nonnumeric/);
});

test('Excel copy verifies typed changes, preserves formatting and formulas, and clears stale totals across sheets',()=>{
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const files={
    '[Content_Types].xml':'<Types/>',
    'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="relationships"><workbookProtection/><sheets><sheet name="Sales Q1" r:id="r2"/><sheet name="Totals" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="/xl/worksheets/total.xml"/><Relationship Id="r2" Target="worksheets/input.xml"/></Relationships>',
    'xl/sharedStrings.xml':'<sst><si><t>Original</t></si></sst>',
    'xl/styles.xml':'<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="2"/></cellXfs></styleSheet>',
    'xl/worksheets/input.xml':'<worksheet xmlns="'+ns+'"><dimension ref="A1:C2"/><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" s="1"><v>5</v></c><c r="C2"><f>B2*2</f><v>10</v></c></row></sheetData><mergeCells><mergeCell ref="C4:D4"/></mergeCells></worksheet>',
    'xl/worksheets/total.xml':'<worksheet xmlns="'+ns+'"><sheetData><row r="2"><c r="A2"><f>\'Sales Q1\'!C2+1</f><v>11</v></c></row></sheetData></worksheet>'
  };
  const zip=()=>zipSync(Object.fromEntries(Object.entries(files).map(([key,value])=>[key,strToU8(value)])));
  const original=zip();
  const changes=['Sales Q1!A2 = "West & North"','Sales Q1!B2 = 42.5','Sales Q1!D7 = true','Sales Q1!A3 = ""',
    'Sales Q1!A5 = "=2+2"','Totals!C3 = "000091"','Totals!B3 = 4'];
  const {output,count,formulas}=editCells(original,changes.join('\n'));
  assert.equal(count,7);
  assert.equal(formulas,2);
  const parts=unzipSync(output),sheet=strFromU8(parts['xl/worksheets/input.xml']);
  assert.match(sheet,/dimension ref="A1:D7"/);
  assert.match(sheet,/r="B2" s="1" t="n"><v>42.5<\/v>/);
  assert.match(sheet,/<f>B2\*2<\/f><\/c>/);
  assert.doesNotMatch(sheet,/<f>=?2\+2/);
  assert.match(strFromU8(parts['xl/workbook.xml']),/fullCalcOnLoad="1"/);
  assert.equal(strFromU8(parts['xl/styles.xml']),files['xl/styles.xml']);
  assert.equal(strFromU8(parts['xl/sharedStrings.xml']),files['xl/sharedStrings.xml']);
  const text=workbookText(output);
  assert.match(text,/Original\nWest & North\t42.5\t\[Formula without a cached value\]/);
  assert.match(text,/=2\+2\n\t\t\tTRUE/);
  assert.match(text,/\[Sheet Totals\]\n\[Formula without a cached value\]\n\t4\t000091/);
  assert.match(workbookText(original),/Original\t5\t10/);
  for(const [bad,reason] of [['B2 = 4',/worksheet/],['Sales Q1!D4 = 1',/merged/],['Totals!A2 = 1',/formula/],
    ['Sales Q1!A2 = 4',/only once/],['Totals!XFE1 = 1',/reference/],['Totals!A1 = 1234567890123456',/15 significant/]]){
    assert.throws(()=>editCells(original,changes[0]+'\n'+bad),reason);
  }
  files['xl/worksheets/input.xml']=files['xl/worksheets/input.xml'].replace('<mergeCells>','<sheetProtection sheet="1"/><mergeCells>');
  assert.throws(()=>editCells(zip(),changes[0]),/unprotected/);
  files['xl/workbook.xml']=files['xl/workbook.xml'].replace('<workbookProtection/>','<workbookProtection lockStructure="1"/>');
  assert.throws(()=>editCells(zip(),'Totals!B2 = 9'),/unprotected/);
  assert.equal(parseCells('A1 = "Sales!B2 = 3"')[0].value,'Sales!B2 = 3');
});

test('Excel output preserves literal labels, newlines and exact values without executing formulas',async()=>{
  const result={headers:['Group','Total'],rows:[['=3+4','0.3'],['0001','12345678901234567'],['A\tB\n"C"','-3.2']]};
  const bytes=await exportAnalysis(result);
  const sheet=strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']);
  assert.doesNotMatch(sheet,/<f[ >]/);
  const [table]=tablesFrom(await parseFiles([fixture('results.xlsx',bytes)]));
  assert.deepEqual(table.rows,result.rows);
  await assert.rejects(exportAnalysis({...result,rows:[['only one column']]}),/Invalid result/);
});

test('isolated code gets cell strings as data and never a host reference',async()=>{
  const value='"); throw Error("injected"); //';
  const data=[{columns:['Name'],rows:[[value]]}];
  assert.equal((await runCode('tables[0].rows[0][0]',undefined,data)).text,value);
  assert.equal((await runCode('typeof process + tables.length')).text,'undefined0');
});

async function harness(t) {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-data-fixture-'));
  const cloud=[];
  const {store,url,localModels,close}=await startServer({port:0,dataDir,agent:async req=>{
    cloud.push(req); req.onDelta('Synthetic remote response');
  }});
  t.after(async()=>{await close(); await fs.rm(dataDir,{recursive:true,force:true})});
  const activeModel={type:'gguf',id:'f'.repeat(16)};
  await store.updateSettings({activeModel,toolPolicy:'ask'});
  localModels.resolve=async id=>({name:'fixture.gguf',id});
  const post=(route,body)=>fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const chat=await store.createChat();
  const assistant=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  const paths=['/api/chat/'+chat.id+'/stream','/api/assistant-chats/'+assistant.id+'/stream'];
  async function ask(message,{files,mode=0,allow=true,beforeApproval}={}) {
    const expectedModel=(await store.getRawSettings()).activeModel;
    const response=await post(paths[mode],{message,files,expectedModel});
    assert.equal(response.status,200);
    const approvals=[];
    let buffer='',last;
    for await(const part of response.body.pipeThrough(new TextDecoderStream())) {
      const lines=(buffer+part).split('\n'); buffer=lines.pop();
      for (const line of lines.filter(l=>l.startsWith('data: '))) {
        last=JSON.parse(line.slice(6));
        if(last.type==='approval') {
          approvals.push(last.approval);
          await beforeApproval?.();
          assert.ok((await post('/api/tool-approvals/'+last.approval.id,{approved:allow})).ok);
        }
      }
    }
    return {approvals,...last};
  }
  return {store,localModels,ask,chat,assistant,cloud,post};
}
const files=[fixture(sales.name,raw)];

test('local joins in both chats use sheet numbers, keep cells out of the picker and never call a selected cloud model',async t=>{
  const {store,ask,chat,assistant,cloud,post}=await harness(t);
  const {default:writeExcel}=await import('write-excel-file/node');
  const bytes=await writeExcel([
    {sheet:'Orders',data:[['ID','Amount'],['001',2],['002',4],['001',3]]},
    {sheet:'People',data:[['Key','Department'],['001','Blue'],['002','Green']]}
  ]).toBuffer();
  const workbook=[fixture('Book.xlsx',bytes)];
  const index=await (await post('/api/analysis/tables',{files:workbook})).json();
  assert.deepEqual(index.tables.map(x=>x.columns),[['ID','Amount'],['Key','Department']]);
  assert.doesNotMatch(JSON.stringify(index),/001|Blue|Green/);
  await store.updateSettings({activeModel:{type:'agent'}});
  for(const mode of [0,1]){
    const first=await ask('/analyze join 1 and 2 on ID = Key then sum Amount by Department',{mode,files:workbook});
    assert.equal(first.type,'done',first.error);
    assert.equal(first.approvals[0].name,'analyze_table');
    assert.match(first.approvals[0].args.join,/1\.ID = 2\.Key/);
    assert.deepEqual(first.message.artifacts[0].analysis.rows,[['Blue','5'],['Green','4']]);
    const saved=mode?await store.getAssistantChat(assistant.id):await store.getChat(chat.id);
    assert.deepEqual(saved.messages.at(-1).artifacts,first.message.artifacts);
    const denied=await ask('/analyze join 1 and 2 on ID = Key',{mode,allow:false});
    assert.equal(denied.message.steps[0].status,'skipped');
    assert.ok(!denied.message.artifacts);
    const raw=await ask('/analyze join 1 and 2 on ID = Key',{mode});
    assert.equal(raw.message.artifacts[0].analysis.rows.length,3);
  }
  assert.equal(cloud.length,0);
});

test('a tool-capable model can request a join and receives the matching coverage and totals',async t=>{
  const {ask,localModels}=await harness(t);
  let evidence;
  localModels.streamChat=async turn=>{
    const tool=turn.tools.find(t=>t.function.name==='analyze_table');
    assert.ok(tool.function.parameters.properties.join_table);
    const result=await turn.executeTool('analyze_table',{table:1,join_table:2,join_type:'inner',
      left_key:'Customer ID',right_key:'Code',operation:'sum',column:'Amount',group_by:'Region'},'joined');
    evidence=JSON.parse(result.text);
    turn.onDelta('Test complete');
  };
  const result=await ask('Combine the data by customer and calculate regional totals.',{files:[orders,customers].map(f=>fixture(f.name,f.text))});
  assert.equal(result.type,'done',result.error);
  assert.deepEqual(evidence.rows,[['North','0.3'],['South','19']]);
  assert.equal(evidence.join.matched,3);
  assert.equal(evidence.join.leftOnly,2);
});

test('a failed local tool gives a specific error even if the model returns no final text',async t=>{
  const {localModels,ask}=await harness(t);
  localModels.streamChat=async turn=>{
    const tools=localFunctions(turn.tools,turn.executeTool,turn.onToolEnd);
    await tools.analyze_table.handler({operation:'sum',column:'Missing column'});
  };
  const reply=await ask('Calculate a total using the tool',{files});
  assert.equal(reply.type,'error');
  assert.match(reply.error,/Column not found.*Sales/);
});

test('both chat modes retain reports for follow-ups. Local analysis stays local with Codex selected',async t=>{
  const {store,ask,chat,assistant,cloud,localModels,post}=await harness(t);
  localModels.streamChat=()=>{throw Error('Unexpected model call')};
  await store.updateSettings({activeModel:{type:'agent'}});
  for(const mode of [0,1]) {
    const first=await ask('/analyze',{mode,files});
    assert.equal(first.approvals[0].name,'analyze_table');
    assert.equal(first.message.artifacts[0].analysis.matched,4);
    const second=await ask('/analyze sum Sales by Region',{mode});
    assert.equal(second.message.model,'command');
    assert.equal(second.message.artifacts[0].analysis.rows[0][1],'0.3');
    assert.deepEqual((mode?await store.getAssistantChat(assistant.id):await store.getChat(chat.id)).messages.at(-1).artifacts,second.message.artifacts);
    const out=await post('/api/analysis/export',second.message.artifacts[0].analysis);
    assert.ok(out.ok);
    assert.match(out.headers.get('content-disposition'),/\.xlsx/);
    assert.equal((await out.arrayBuffer()).byteLength>1000,true);
  }
  assert.equal(cloud.length,0);
  await ask('New question');
  assert.equal(cloud.length,1);
  assert.doesNotMatch(JSON.stringify(cloud[0].input),/Retail|North, A|sales\.csv/i);
  assert.ok(!cloud[0].tools.some(t=>t.function.name==='analyze_table'));
});

test('model tools, direct code, changed recipient and approval revocation respect the data boundary',async t=>{
  const {store,localModels,ask,cloud}=await harness(t);
  const turns=[];
  localModels.streamChat=async turn=>{
    turns.push(turn);
    const result=await turn.executeTool('analyze_table',{operation:'median',column:'Sales'},'test');
    turn.onDelta(result.answer);
  };
  const reply=await ask('Calculate the middle transaction using a tool',{files});
  assert.equal(reply.message.content,'**0.1**');
  assert.ok(turns[0].tools.every(t=>['analyze_table','run_javascript'].includes(t.function.name)));
  assert.match(turns[0].systemPrompt,/tables\[0\]/);
  assert.doesNotMatch(turns[0].systemPrompt,/Sales\.csv/);
  assert.match(turns[0].messages.at(-1).content,/Sales\.csv/);
  assert.equal((await ask('What is the total Sales?')).message.content,'**-4.7**');
  const script=await ask('Run JS: tables[0].rows.length',{files});
  assert.deepEqual(script.approvals[0].args.attached_tables,['Sales.csv']);
  assert.match(script.message.content,/\n4\n/);
  const denied=await ask('/analyze',{allow:false});
  assert.equal(denied.message.steps[0].status,'skipped');
  assert.ok(!denied.message.artifacts);
  const revoked=await ask('/analyze',{beforeApproval:()=>store.setToolEnabled('analysis',false)});
  assert.match(revoked.error,/blocked/);
  assert.equal((await ask('/analyze')).approvals.length,0);
  await store.setToolEnabled('analysis',true);
  await store.updateSettings({activeModel:{type:'agent'}});
  await ask('New question');
  assert.doesNotMatch(JSON.stringify(cloud[0].input),/Retail|North, A|sales\.csv/i);
  assert.match((await ask('/analyze')).error,/Attach a CSV/);
  await store.updateSettings({toolPolicy:'off'});
  const disabled=await ask('/analyze',{files});
  assert.equal(disabled.approvals.length,0);
  assert.match(disabled.message.content,/disabled/);
});
