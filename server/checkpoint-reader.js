import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {parentPort,workerData} from 'node:worker_threads';

// Read and hash some files. Windows checks a new file for viruses when it is
// first opened, so several of these threads work at the same time.
export function readFile({full,ino,dev,limit}) {
  const handle=fs.openSync(full,'r');
  try {
    // The file that was looked at is the file that is read, not a link put there since.
    const now=fs.fstatSync(handle);
    if (now.ino!==ino || now.dev!==dev || now.size>limit) throw Error('changed');
    const bytes=fs.readFileSync(handle);
    return {bytes,hash:createHash('sha256').update(bytes).digest('hex')};
  } finally {fs.closeSync(handle)}
}
export const attempt=file=>{try{return readFile(file)}catch(error){return {code:error.code||'changed'}}};

if (workerData==='reader') parentPort.on('message',({files,keep})=>{
  parentPort.postMessage(files.map(file=>{const {bytes,...rest}=attempt(file);return {...rest,length:bytes?.length,...(keep && {bytes})}}));
});
