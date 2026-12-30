// Checks the hard-task graders without a model. The reference answer must get
// every point, an untouched folder must not finish, and side effects must show.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {cases,everydayNames,writeCase,gradeCase} from './hard-cases.js';
import {cases as finalCases} from './final-cases.js';
import {cases as rematchCases} from './rematch-cases.js';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-hard-check-'));
try{
  await Promise.all([...cases,...cases.map(item=>({...everydayNames(item),id:item.id+'+names'})),...finalCases,...rematchCases].map(async item=>{
    const grade=async(name,change)=>{
      const dir=path.join(root,item.id,name,'work'), scratch=path.join(root,item.id,name,'scratch');
      await fs.mkdir(scratch,{recursive:true});
      await writeCase(item,dir);
      for(const [file,text] of Object.entries(change)){await fs.mkdir(path.dirname(path.join(dir,file)),{recursive:true});await fs.writeFile(path.join(dir,file),text)}
      return gradeCase(item,dir,scratch);
    };
    const good=await grade('good',item.solution);
    const none=await grade('none',{});
    const messy=await grade('messy',{...item.solution,'notes.txt':'x',[Object.keys(item.files)[0]]:'changed'});
    console.log(item.id.padEnd(24),'reference',good.passed+'/'+good.total,'| untouched',none.passed+'/'+none.total,'| side effects',messy.touched.join(', '));
    assert.ok(good.complete,JSON.stringify(good));
    assert.ok(!none.complete&&none.passed<good.total);
    assert.ok(!messy.clean&&!messy.complete);
  }));
  console.log('Graders OK');
}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:4})}
