// Second look at two checks in the locked tasks whose wording allows two
// answers. It was written after the v1.0.2 run and before the v1.1.0 run.
// The locked score stays the main result. The same rule applies to both agents.
//
//  many-callers         List pages used to show a plus sign as well as the list
//                       position. The task says that only the currency changes,
//                       so the plus sign may stay or go.
//  expression-language  For "5." the error may be at the dot (2) or, because a
//                       digit could still follow, after the end of the text (3).
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {cases} from './final-cases.js';
import {writeCase} from './hard-cases.js';

const checks={
  'many-callers':['list pages show euros',"import * as p from './src/index.js';import assert from 'node:assert/strict';const got=['split','parts','pieces','shares'].map(n=>p[n]({parts:[1,2]}));const want=s=>[4,10,16,22].map(n=>`${s}€1.00 + ${s}€2.00 (${n})`);assert.ok([want(''),want('+')].some(w=>w.join()===got.join()))"],
  'expression-language':['numbers and spaces',"import {evaluate as e} from './src/evaluate.js';import assert from 'node:assert/strict';const at=t=>{try{e(t)}catch(x){return x.message}};assert.equal(e(' 1.5\\t+ 2 '),3.5);assert.equal(at('.5'),'Syntax error at 1');assert.equal(at('1.2.3'),'Syntax error at 4');assert.match(at('5.'),/^Syntax error at [23]$/)"]
};
const file=path.resolve(process.argv[2]||'qa/final-results.json');
const {results,hermes}=JSON.parse(await fs.readFile(file,'utf8'));
const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'jarvis-recheck-'));
const tally={};
try{
  for(const [i,row] of results.entries()){
    const t=tally[row.client]??={runs:0,locked:0,eitherReading:0};
    t.runs++;if(row.complete){t.locked++;t.eitherReading++;continue}
    const check=checks[row.id];
    if(!check||!row.clean||row.missed.length!==1||row.missed[0]!==check[0])continue;
    const dir=path.join(root,String(i));
    await writeCase(cases.find(c=>c.id===row.id),dir);
    for(const [name,text] of Object.entries(row.files))await fs.writeFile(path.join(dir,name),text);
    await fs.writeFile(path.join(dir,'recheck.mjs'),check[1]);
    const ok=await promisify(execFile)(process.execPath,['--permission','--allow-fs-read='+dir,'recheck.mjs'],{cwd:dir,timeout:20000}).then(()=>true,e=>(console.log(String(e.stderr).slice(-300)),false));
    console.log('pass '+row.pass,row.id,row.client,check[0],ok?'accepted under the other reading':'wrong under both readings');
    if(ok)t.eitherReading++;
  }
}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:250})}
console.log(hermes);console.table(tally);
