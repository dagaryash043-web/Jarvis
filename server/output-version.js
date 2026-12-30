import {createHash} from 'node:crypto';
import {HttpError} from './store.js';

// A chat link identifies the bytes that were actually saved. The gallery
// and older messages can still request the current file by name.
export const outputVersion=bytes=>createHash('sha256').update(bytes).digest('hex');

export function checkOutputVersion(bytes,expected){
  if(expected===undefined)return;
  if(typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))
    throw new HttpError(400,'Invalid file version.');
  if(outputVersion(bytes)!==expected)
    throw new HttpError(409,'This download changed after Jarvis saved it. Review the current copy in Saved files.');
}
