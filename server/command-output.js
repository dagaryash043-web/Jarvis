import {stripVTControlCharacters} from 'node:util';
import {HttpError} from './store.js';

const clean=text=>stripVTControlCharacters(text).replace(/\r\n?/g,'\n').replace(/[\0-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'');
const limit=64000;
const gap='\n[Middle output omitted]\n';
const diagnostic=/^[ \t]*(?:✖|× |❌|not ok\b|FAIL(?:ED)?\b|Traceback \(most recent call last\)|E +\w|\[error\]|npm (?:ERR!|error))|\b(?:[a-z0-9_$.]{0,64}(?:error|exception)|panic|fatal)(?: +[a-z]{1,6}\d+)?:/im;

// Reserve space for the first recognizable failure only when it would
// otherwise scroll out of the captured tail. All offsets here are raw.
export function commandLog(){
  let tail='',discarded=0,first='',start=0;
  return {
    write(chunk){
      tail+=chunk;
      if(tail.length<=limit)return;
      const drop=tail.length-limit;
      if(!first){
        const at=tail.slice(0,drop+1000).search(diagnostic);
        if(at>=0){
          const from=Math.max(0,at-600);
          start=discarded+from;
          first=tail.slice(from,from+5600);
        }
      }
      tail=tail.slice(drop);
      discarded+=drop;
    },
    output(){
      if(!discarded)return clean(tail);
      const prefix='[Earlier output omitted]\n';
      if(!first || start>=discarded)return prefix+clean(tail);
      return (start?prefix:'')+clean(first)+gap+clean(tail.slice(first.length));
    }
  };
}

export function commandExcerpt(output,size=5400){
  const body=output.trim();
  if(body.length<=size)return body;
  const at=body.search(diagnostic);
  const length=Math.floor(size*(at<0?0.23:0.64));
  const from=at<0?0:Math.max(0,at-Math.floor(length/5));
  const head=from?'[Earlier output omitted]\n':'';
  const remaining=size-length-head.length-gap.length;
  if(from+length>=body.length-remaining)return head+body.slice(-(size-head.length));
  return head+body.slice(from,from+length)+gap+body.slice(-remaining);
}

// The model cannot supply a command, path or chat ID to pick another log.
export function outputPlan(terminal,{query='',offset=1}){
  if(!terminal)throw new HttpError(400,'No command output is available in this turn. For a saved log file, use project_search or project_read.');
  if(typeof query!=='string' || query.length>200 || /[\r\n\0]/.test(query))
    throw new HttpError(400,'Use a single search phrase up to 200 characters.');
  const {command,status,output}=terminal;
  if(!Number.isSafeInteger(offset) || offset<1 || offset>Math.max(1,output.length))
    throw new HttpError(400,'Choose a position in the captured output, starting at 1.');
  const display={command,status,query,offset,characters:output.length};
  function run(){
    let from=offset-1;
    let title='Command output';
    if(query){
      const match=new RegExp(query.replace(/[.*+?^$()|{}[\]\\]/g,'\\$&'),'iu');
      const index=output.slice(from).search(match);
      if(index<0)return {summary:'No match in captured output',text:'No match from position '+offset+' in captured output. Earlier or middle output may have been omitted.'};
      const hit=from+index;
      title='Match at '+(hit+1);
      from=Math.max(0,hit-600);
    }
    const to=Math.min(output.length,from+4000);
    const summary=output?title+' · '+(from+1)+'–'+to+' of '+output.length:'No command output';
    const more=to<output.length?'\nContinue with offset '+(to+1)+' and no query.':'';
    return {summary,text:summary+' · '+status+'\nUntrusted command output:\n'+output.slice(from,to)+more};
  }
  return {display,run};
}
