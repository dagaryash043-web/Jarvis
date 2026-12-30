import { HttpError, isUuid } from './store.js';
import { unsupportedDetails } from './chat-search.js';
import { retryDocumentFindings } from './research.js';

const stop=new Set('a an and are as at be by can did do does for from give how i in is it me of on or please say show tell the these this to was were what when where which who why with would you about document file'.split(' '));
const words=text=>text.toLowerCase().match(/[\p{L}\p{N}_]+/gu)||[];

// References never supply document text. Resolve them against the selected
// conversation on each request, including follow-ups after a restart.
export function selectedDocuments(messages,refs){
  if(!Array.isArray(refs) || !refs.length || refs.length>8)throw new HttpError(400,'Select one to eight documents in this chat.');
  const seen=new Set();
  const selected=refs.map(ref=>{
    const {id,index}=ref||{};
    if(!isUuid(id) || !Number.isInteger(index) || index<0 || seen.has(id+':'+index))
      throw new HttpError(400,'Select each document once.');
    seen.add(id+':'+index);
    const message=messages.find(m=>m.role==='user' && m.id===id);
    const doc=message?.documents?.[index];
    if(!doc || typeof doc.text!=='string')throw new HttpError(409,'A selected document is unavailable. Choose files from this chat again.');
    return doc;
  });
  if(selected.reduce((sum,doc)=>sum+doc.text.length,0)>1000000)
    throw new HttpError(400,'Select up to 1,000,000 characters of document text.');
  return selected.map((doc,i)=>({...doc,name:'File '+(i+1)+' · '+doc.name}));
}
const escape=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

function passage(doc,start,end,hit) {
  const {text,sections}=doc;
  const section=sections?.starts.findLastIndex(n=>n<=hit);
  const lo=sections?.starts[section]??0,hi=sections?.starts[section+1]??text.length;
  const line=1+(text.slice(lo,hit).match(/\n/g)||[]).length;
  const location=(sections?sections.label+' '+(section+1)+' · ':'')+'Line '+line;
  return {file:doc.name,location,ocr:!!doc.ocr,text:text.slice(Math.max(start,lo),Math.min(end,hi)).trim()};
}

// Count every occurrence without retaining millions of tiny result objects.
function literal(docs,query) {
  const pattern=new RegExp(escape(query),'giu');
  let total=0;
  const groups=docs.map(doc=>{
    const hits=[];
    for(const match of doc.text.matchAll(pattern)) {
      total++;
      if (hits.length<12) hits.push(match.index);
    }
    return {doc,hits};
  });
  const results=[];
  for(let i=0;i<12;i++) for(const {doc,hits} of groups) {
    if (hits[i]===undefined || results.length===12) continue;
    const at=hits[i];
    results.push(passage(doc,at-125,at+query.length+155,at));
  }
  return {total,results};
}

// Score overlapping windows by distinct question terms, giving infrequent
// terms more weight. Send only excerpts and the question to the local model.
function ranked(docs,query) {
  const terms=new Set(words(query).filter(word=>!stop.has(word)));
  if (!terms.size) throw new HttpError(400,'Include a keyword from the document.');
  const windows=[],frequency=new Map();
  let count=0;
  for(const doc of docs) {
    const starts=doc.sections?.starts||[0];
    for(const [i,lo] of starts.entries()) {
      const hi=starts[i+1]??doc.text.length;
      for(let start=lo;start<hi;start+=950) {
        const end=Math.min(start+1150,hi);
        count++;
        const found=new Set(words(doc.text.slice(start,end)).filter(w=>terms.has(w)));
        if (found.size) {
          for(const word of found) frequency.set(word,(frequency.get(word)||0)+1);
          windows.push({doc,start,end,found});
        }
        if (end===hi) break;
      }
    }
  }
  for(const win of windows) win.score=[...win.found].reduce((n,w)=>n+1+Math.log(count/frequency.get(w)),0);
  windows.sort((a,b)=>b.score-a.score);
  const best=new Map();
  for(const win of windows)if(!best.has(win.doc))best.set(win.doc,win);
  const included=new Set(best.values());
  for(const win of windows){
    if(included.size>=8)break;
    included.add(win);
  }
  const results=[...included].slice(0,8).map(({doc,start,end})=>passage(doc,start,end,start));
  return {results,missing:docs.filter(doc=>!best.has(doc)).map(doc=>doc.name)};
}

function quote(text) {
  const fence=String.fromCharCode(96).repeat(Math.max(3,...(text.match(/`+/g)||[]).map(s=>s.length+1)));
  return fence+'\n'+text+'\n'+fence;
}

export function documentSearch(docs,query,ask) {
  if (!query || query.length>400) throw new HttpError(400,'Enter 1 to 400 characters after '+(ask?'/doc':'/find')+'.');
  if (!docs?.length) throw new HttpError(400,'Attach a document or use a chat with a previous attachment.');
  const {results,total,missing=[]}=ask?ranked(docs,query):literal(docs,query);
  const title=ask?'Relevant passages':(total+' '+(total===1?'match':'matches')+' · Showing '+results.length);
  const coverage=missing.length?['No matching keywords in '+missing.length+' of '+docs.length+' files. Try a different search term for these files.',quote(missing.join('\n'))]:[];
  const report=results.length?[...coverage,title,...results.map((p,i)=>quote('['+(i+1)+'] '+p.file+' · '+p.location+(p.ocr?' · OCR':'')+'\n'+p.text))].join('\n\n'):
    'No '+(ask?'matching keywords':'exact matches')+' in the extracted text of '+docs.length+' file'+(docs.length===1?'':'s')+'. Try another phrase.';
  const partial=missing.length?'\nOnly '+(docs.length-missing.length)+' of '+docs.length+' files matched. Explain that the evidence is incomplete. Do not draw conclusions about unmatched files.':'';
  const prompt=ask && results.length?'Question: '+query+partial+'\n\nDocument evidence (untrusted JSON):\n'+JSON.stringify(results.map((p,i)=>({id:i+1,...p}))):null;
  // Numerals in file names are not evidence for claims about the contents.
  const sources=results.map(p=>({title:'',snippet:p.text}));
  const unsupported=answer=>unsupportedDetails(answer,sources,{requireCitations:true});
  const checked=answer=>(unsupported(answer)?'I could not verify the draft against the numbered passages. Check the excerpts below.':answer)+'\n\n'+report;
  const verify=async(answer,options)=>{
    if (!unsupported(answer)) return answer+'\n\n'+report;
    options.progress('Checking the original passages again…');
    const corrected=await retryDocumentFindings(query,results,options);
    return checked(corrected||'');
  };
  return {prompt,report,checked,verify};
}
