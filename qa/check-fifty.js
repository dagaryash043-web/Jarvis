import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fifty} from './fifty.js';
import {writeCase,gradeCase} from './hard-cases.js';

const base=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-verify50-'));
try{
  for(const item of fifty){
    const dir=path.join(base,item.id,'project');
    await writeCase(item,dir);
    const check=async phase=>{
      const scratch=path.join(base,item.id,phase);
      await fs.mkdir(scratch,{recursive:true});
      return gradeCase(item,dir,scratch);
    };
    const absent=await check('initial');
    assert.equal(absent.complete,false,item.id+' passes without a solution');
    for(const [name,text] of Object.entries(item.solution)){
      const dest=path.join(dir,name);
      await fs.mkdir(path.dirname(dest),{recursive:true});
      await fs.writeFile(dest,text);
    }
    const result=await check('solved');
    assert.ok(result.complete&&result.total>0,item.id+' '+JSON.stringify(result));
    console.log('ok',item.id,result.total);
  }
  console.log('Verified 50 graders against unsolved and solved projects. No agent run.');
}finally{await fs.rm(base,{recursive:true,force:true,maxRetries:4})}
