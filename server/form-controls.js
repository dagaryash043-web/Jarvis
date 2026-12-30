import {setTimeout as delay} from 'node:timers/promises';
import {HttpError} from './store.js';

const invalid=message=>new HttpError(400,message);
export const formActions=new Set(['fill','clear','select','check','uncheck']);
export const formAssertions=new Set(['expect-value','expect-empty','expect-selected','expect-checked','expect-unchecked']);

// Runs in Chromium. Keep actual field contents in the page, including
// when an assertion fails. Only a comparison result leaves this function.
function compare(node,{kind,value,option}){
  if(!node.isConnected || node.closest('[inert],[hidden]') ||
     !node.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
     node.matches('input[type=password],input[type=file],input[type=hidden],[autocomplete=one-time-code],[autocomplete^="cc-"]'))return 'unavailable';
  if(kind==='checked'||kind==='unchecked'){
    const native=node.matches('input[type=checkbox],input[type=radio]');
    const role=node.getAttribute('role');
    if(!native && !['checkbox','radio','switch'].includes(role))return 'wrong type';
    const state=native?(node.indeterminate?'mixed':String(node.checked)):node.getAttribute('aria-checked');
    if(!['true','false','mixed'].includes(state))return 'unavailable';
    if(state===String(kind==='checked'))return 'match';
    if(kind==='unchecked' && (node.type==='radio'||role==='radio'))return 'radio';
    return 'different';
  }
  if(kind==='selected'){
    if(!node.matches('select'))return 'wrong type';
    const matches=Array.from(node.options).filter(o=>o.label===value);
    if(matches.length>1)return 'ambiguous';
    const selected=matches[0];
    if(!selected || !selected.selected || node.selectedOptions.length!==1)return 'different';
    return !option || (selected.index===option.index && selected.value===option.value)?'match':'different';
  }
  if(!node.matches('input,textarea')&&!node.isContentEditable || node.matches('input[type=radio],input[type=checkbox]'))return 'wrong type';
  const actual=node.isContentEditable?node.innerText:node.value;
  return actual===(kind==='empty'?'':value)?'match':'different';
}

// Works with an exact ElementHandle for public sites or a strict Locator
// for a local project's tests. Poll observations only. Never repeat a click.
export async function formStep(target,{action,value,option},beforeInput){
  const assertion=formAssertions.has(action);
  const kind=assertion?action.slice(7):({fill:'value',clear:'empty',select:'selected',check:'checked',uncheck:'unchecked'})[action];
  if(!kind)throw invalid('Unknown form step.');
  const read=async()=>{
    const state=await target.evaluate(compare,{kind,value,option});
    if(state==='wrong type')throw invalid('Choose a control that supports this form step.');
    if(state==='ambiguous')throw invalid('More than one option has this label.');
    if(state==='unavailable')throw invalid('Form control is hidden, sensitive or no longer available.');
    return state;
  };
  if(!assertion){
    const initial=await read();
    if(initial==='radio')throw invalid('Choose another radio option to change the selection.');
    beforeInput?.();
    if(action==='check'||action==='uncheck'){
      if(initial!=='match')await target.click();
    }else if(action==='select')await target.selectOption(option||{label:value});
    else await target.fill(action==='clear'?'':value);
  }
  // Catch controlled inputs that immediately reset on the next render.
  const deadline=Date.now()+(assertion?3500:1500);
  let matchedAt;
  do {
    const state=await read();
    if(state==='match'){
      matchedAt??=Date.now();
      if(Date.now()-matchedAt>=100)return;
    }else matchedAt=undefined;
    await delay(60);
  }while(Date.now()<deadline);
  throw invalid(assertion?'Expected form state did not appear.':'The page did not keep the requested form state. Check the page before retrying.');
}
