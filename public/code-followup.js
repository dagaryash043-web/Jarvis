// Only an unambiguous question about the immediately preceding result can
// take this shortcut. Older answers have their own symbol controls.
export function codeFollowup(text,previous){
  if(previous?.role!=='assistant'||!previous.id||previous.stopped||previous.privateTo!=='local-command')return null;
  const refs=previous.artifacts?.find(item=>item.codeRefs)?.codeRefs;
  if(!refs)return null;
  const query=text.trim().replace(/^(?:\/code\s+)?(?:please\s+)?/i,'').replace(/[?.!]+$/,'').trim();
  const calls=/^(?:(?:who|what|which functions?|which methods?) calls?|(?:show|find)(?: me)? (?:the )?callers of) (?:it|(?:this|that)(?: function| method| symbol)?)$/i;
  const definition=/^(?:where (?:is|was) (?:it|(?:this|that)(?: function| method| symbol)?) defined|(?:show|find)(?: me)? (?:the |its )?definition)$/i;
  const mode=calls.test(query)?'calls':definition.test(query)?'definition':null;
  if(!mode)return null;
  if(!refs.focus||!refs.symbols.includes(refs.focus))return {error:'Choose the function in the previous answer to find its calls or definition.'};
  return {message:'/'+mode+' '+refs.focus,codeRef:previous.id};
}
