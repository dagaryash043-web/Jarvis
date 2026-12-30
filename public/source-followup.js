// Only the reply directly above the composer owns the displayed numbers.
// The server resolves them against the persisted message and model.
export function sourceFollowup(text,previous) {
  const explicit=/^\/sources(?:\s|$)/i.test(text);
  const hasSources=previous?.role==='assistant' && previous.id && !previous.stopped &&
    previous.lookup && previous.sources?.length;
  if(!explicit && !hasSources)return null;
  const raw=explicit?text.slice(8).trim():text;
  const prefix=explicit?null:/^(?:please\s+)?(using|according to|based on|from|reread|re-read)\s+(?:(?:the|these|saved|above)\s+){0,2}sources?\b/i.exec(raw);
  if(!explicit && !prefix)return null;
  if(!hasSources)return {error:'Choose Ask about sources under a local search or research answer.'};
  const mode=/^re-?read$/i.test(prefix?.[1])?'refresh':'saved';
  const tail=raw.slice(prefix?.[0].length||0).trim();
  const list=/^((?:\[\d+\]|#?\d+)(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s+&\s+)(?:\[\d+\]|#?\d+))*)(?=$|[\s,:–—-])/i.exec(tail);
  const remainder=tail.slice(list?.[0].length||0);
  if(!explicit && !list && !/^[,:–—-]/.test(remainder))return null;
  const question=remainder.replace(/^\s*[,–—:-]?\s*/,'').trim();
  if(!question || question.length>500)return {error:'Enter a question up to 500 characters after the source numbers.'};
  const numbers=list?Array.from(new Set(list[1].match(/\d+/g).map(Number))):previous.sources.map((_,i)=>i+1);
  if(numbers.some(n=>n<1 || n>previous.sources.length))return {error:'Use the source numbers shown beneath the last answer.'};
  if(mode==='saved' && numbers.some(n=>!previous.sources[n-1].quotes?.length)){
    return {error:'No quotation was saved for one or more sources. Choose Ask about sources and select online reading.'};
  }
  return {sourceMessageId:previous.id,sourceQuery:{numbers,question,mode}};
}
