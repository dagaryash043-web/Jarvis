import {parentPort,workerData} from 'node:worker_threads';
import {applyPatch,createTwoFilesPatch} from 'diff';

// Only receive the recorded endpoints of the selected range. No filesystem
// access, git configuration or external diff programs are needed.
function exportChanges(files){
  let patch='',count=0;
  for(const {name,before,after} of files){
    const source=before===null?'':Buffer.from(before).toString('utf8');
    const target=Buffer.from(after).toString('utf8');
    if(source===target)continue;
    const a='a/'+name,b='b/'+name;
    const body=createTwoFilesPatch(before===null?'/dev/null':a,b,source,target,
      undefined,undefined,{context:3,timeout:1500,headerOptions:{includeFileHeaders:true}});
    if(!body)throw Error('diff');
    const part='diff --git '+a+' '+b+'\n'+(before===null?'new file mode 100644\n':'')+body;
    if(applyPatch(source,part,{autoConvertLineEndings:false})!==target)throw Error('verification');
    patch+=part;
    count++;
  }
  return count?{patch,count}:{error:'The selected edits cancel each other out. Choose a smaller range.'};
}

try { parentPort.postMessage(exportChanges(workerData)); }
catch { parentPort.postMessage({error:'Could not verify a patch for these edits. Try a smaller range.'}); }
