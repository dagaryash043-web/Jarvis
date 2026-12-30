import {projectRequest} from './project-files.js';
import {parsePatchInput} from './patch-input.js';
import {imageRequest} from './images.js';
import {desktopRequest} from './desktop.js';
import {browserRequest} from './browser-sessions.js';
import {actionRequest,draftRequest} from './requests.js';
import {previewCheck} from './project-preview.js';
import {explicitQuery} from './chat-search.js';
import {address,readablePage,suppliedLinks} from './research.js';
import {HttpError} from './store.js';

// Quoted text is a literal requirement. Unquoted prompts can describe
// what to write, so they still go through the ordinary content review.
function literalFile(text){
  const quote=text.match(/\b(?:containing|saying|with (?:the )?text)\s+"([^"]+)"[.!]?$/i);
  if(!quote)return;
  const action=actionRequest([{role:'user',content:text}]);
  if(action?.name==='create_file' && /\.(txt|md)$/i.test(action.args.name) &&
    action.args.content.replace(/[.!]$/,'')==='"'+quote[1]+'"')
    return {file:action.args.name,requiredText:quote[1]};
}

// Recognition only records what needs evidence. It never executes text,
// grants permission or interprets an attachment or tool result as a task.
function clauses(text) {
  if(/^(?:please )?set cells in /i.test(text))return [text];
  if (/^(?:please )?summari[sz]e\b/i.test(text) && !/https?:\/\//i.test(text))return [text];
  if (/^(?:please )?(?:explain|describe|how|why|what|do not|don't|never|avoid|skip|stop|cancel|only explain|just explain)\b/i.test(text)) return [text];
  const parts=[];
  let from=0,quote='';
  const split=/^(?:\r?\n+|[;.]\s+|,?\s+(?:and(?: then)?|then|after that)\s+|,\s+)(?=(?:[-*]\s+|\d+[.)]\s+)?(?:please\s+)?(?:run|rerun|finish (?:by|with)|correct|fix|report|summari[sz]e|compare|fetch|review|research|explain|list|show|open|find|read|start|launch|replace|create|write|make|capture|take|search|look up|web search|online search|\/?browse|test|preview|generate|save|export|check|verify|inspect|\/run|\/preview|\/apptest)\b)/i;
  // Leave explicit code, file bodies and command arguments intact.
  const opaque=/^(?:\/(?:run|preview|apptest)\b|(?:run|execute|test) (?:javascript|js)\s*:|(?:create|write|make|save)\b.*(?:\.\w+:|\bcontaining\b|\bsaying\b))/i;
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if (quote) {
      if(c==='\\')i++;
      else if(c===quote)quote='';
      continue;
    }
    if(c==='"'||c==='\x60'||(c==="'" && !/\w/.test(text[i-1]||''))) {quote=c;continue}
    if(!/[\s,;.]/.test(c)) continue;
    const match=split.exec(text.slice(i));
    if (!match) continue;
    const prior=text.slice(from,i).trim();
    if(/^(?:please )?(?:replace "|(?:merge|combine|extract) )/i.test(prior) && /^save (?:it )?as\b/i.test(text.slice(i+match[0].length)))continue;
    if(opaque.test(prior)&&!literalFile(prior))break;
    parts.push(prior);
    from=i+match[0].length;
    i=from-1;
  }
  parts.push(text.slice(from));
  return parts.map(part=>part.trim().replace(/^(?:[-*]\s+|\d+[.)]\s+)?(?:please\s+)?/i,'')).filter(Boolean);
}

const pathKey=value=>{
  const key=String(value||'').replaceAll('\\','/').replace(/\/$/,'');
  return process.platform==='win32'?key.toLowerCase():key;
};
function evidenceEdits(raw){
  const edits=parsePatchInput(raw);
  return edits?.every(c=>typeof c?.path==='string' && c.path.trim() &&
    (typeof c.hunks==='string' || typeof c.find==='string' && typeof c.replacement==='string'))?edits:[];
}
function requirement(text) {
  const item=(tools,match={})=>({tools,match,label:text.slice(0,180),done:false});
  if (/^(?:please\s+)?(?:read|fetch|summari[sz]e|compare|review|research|\/research)\b/i.test(text) &&
      !/\b(?:do not|don't|never|without|except|skip|avoid)\b/i.test(text)) {
    const {links,topic}=suppliedLinks(text);
    if(links.length)return links.map(page=>({
      ...item(['fetch_page'],{page,topic:topic.slice(0,500)}),label:'Read '+page
    }));
  }
  // Evidence only. Never turn a phrase in a task into an automatic command.
  if (/^(?:finish with (?:a )?(?:passing |successful )?|finish by (?:re)?running |(?:re)?run )`?npm test`?(?: run)?(?: after (?:your |the )?(?:edits|changes)| and (?:check(?:ing)?|verify(?:ing)?) (?:that )?it passes)?(?:[.!?]+(?:\s|$)|$)/i.test(text))
    return item(['project_test','project_run'],{npmTest:true});
  const project=projectRequest(text);
  if(project?.name) {
    const {name,args}=project;
    if(name==='project_test')return item(['project_test','project_run'],{test:true});
    if(name==='project_undo')return item(['project_undo']);
    if(name==='project_patch') {
      const [change]=parsePatchInput(args.changes_json)||[];
      if(!change)throw new HttpError(400,'Break the requested edit into smaller changes.');
      return item([name],{change});
    }
    if(name==='project_run')return item([name],{command:args});
    if(name==='project_app'||name==='project_preview')return item([name],{preview:previewCheck(args,name==='project_app')});
    if(name==='project_read')return item([name],{path:args.path,line:/ from line \d+/i.test(text)?args.line:undefined,column:args.column});
    return item([name],{directory:args.directory,query:args.query});
  }
  if (/^(?:run|rerun) (?:the )?(?:tests|test suite|project tests)[.!]?$/i.test(text))
    return item(['project_test','project_run'],{test:true});
  if(imageRequest(text))return item(['generate_image']);
  const desktop=desktopRequest(text);
  if(desktop)return item(['computer_open'],{app:desktop.args.app});
  const browser=browserRequest(text);
  if(browser?.name)return item(['browser_action'],{...browser.args});
  const topic=explicitQuery(text);
  if(topic)return item(['web_search'],{topic});
  const literal=literalFile(text);
  if(literal)return item(['create_file','project_patch'],literal);
  const draft=draftRequest(text);
  if(draft) {
    const named=!/^Jarvis-\d+\.\w+$/.test(draft.name);
    return item(['create_file','edit_file','project_patch'],named?{file:draft.name}:{extension:draft.name.split('.').at(-1)});
  }
  const action=actionRequest([{role:'user',content:text}]);
  if(['edit_file','edit_cells','arrange_pdf'].includes(action?.name))return item([action.name],{edit:action.args});
  if (action?.name) return item([action.name],action.args.name?{file:action.args.name}:{});
}

export function workEvidence(text) {
  return clauses(text).flatMap(requirement).filter(Boolean);
}

// Require a search on the requested subject and a result that mentions it.
// This is evidence of coverage only. The reviewer still checks the answer.
const filler=new Set('a an and are at by can current for from how in is latest me of on online please search show tell the to today web what when where who with'.split(' '));
const words=text=>String(text).normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+(?:[+#]+|(?:\.\d+)+)?/gu)||[];
function searchProof(topic,args,results) {
  const query=String(args.query??args.q??args.text??'').trim();
  const keys=words(topic);
  const terms=[...new Set(keys.filter(key=>!filler.has(key)))];
  if(!terms.length)terms.push(...keys);
  const asked=new Set(words(query));
  if(!terms.length || !terms.every(term=>asked.has(term)))return;
  const sources=[];
  for(const result of results||[]) {
    if(!URL.canParse(result?.url) || result.url.length>2048)continue;
    const url=new URL(result.url);
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password)continue;
    const found=new Set(words([result.title,result.snippet,url.hostname,url.pathname].join(' ')));
    if(!terms.every(term=>found.has(term)))continue;
    sources.push({url:url.href,title:String(result.title||url.hostname).slice(0,200)});
    if(sources.length===3)break;
  }
  if(sources.length)return {query:query.slice(0,500),sources};
}

const includesText=(text,required)=>typeof text==='string' && text.replace(/\r\n/g,'\n').includes(required.replace(/\r\n/g,'\n'));

function checkLiteral(items,path,contents){
  for(const {match} of items){
    if(match?.requiredText && pathKey(path)===pathKey(match.file) && !includesText(contents,match.requiredText)){
      throw new HttpError(400,'The proposed contents for '+match.file+' are missing the requested quoted text. Include the exact wording before saving.');
    }
  }
}

// A later find/replace or hunk can undo a successful create. Check the final
// staged bytes of the entire batch before asking for approval or writing.
export function checkStagedText(items,files){
  if(!items?.some(item=>item.match?.requiredText))return;
  for(const file of files)checkLiteral(items,file.name,file.after?.toString('utf8'));
}

export function checkRequestedText(items,name,args){
  if(!items.some(item=>item.match?.requiredText))return;
  let outputs;
  if(name==='create_file')outputs=[{path:args.name,replacement:args.content}];
  else if(name==='project_patch'){
    outputs=parsePatchInput(args.changes_json);
    if(!outputs)return;
    outputs=outputs.filter(entry=>entry?.find==='' && typeof entry.path==='string');
  }else return;
  for(const output of outputs)checkLiteral(items,output.path,output.replacement);
}

export function confirmActions(items,name,args,isTest,result) {
  if(name==='project_search'){
    // Cursor-only requests inherit their scope and terms from the approved search.
    const {queries,directory}=result?.searchEvidence??{
      queries:[args.query,...(Array.isArray(args.also)?args.also:[])],directory:args.directory
    };
    const terms=new Set(queries.filter(q=>typeof q==='string').map(q=>q.trim().toLowerCase()));
    for(const query of terms){
      const item=items.find(check=>!check.done && matchesAction(check,name,{query,directory},isTest));
      if(item)item.done=true;
    }
    return;
  }
  if(name==='project_read' && result?.readPaths){
    // One call can read several requested files. Only those really read count.
    for(const file of result.readPaths)confirmActions(items,name,file===args.path?{...args,paths:undefined}:{path:file},isTest);
    return;
  }
  const candidates=items.filter(item=>!item.done);
  if(name==='fetch_page'){
    const target=address(String(args.url??args.link??'').trim());
    const item=target && candidates.find(check=>check.tools.includes(name) && (!check.match?.page || check.match.page===target));
    if(!item)return;
    const page=readablePage(result?.page,item.match?.topic||'');
    if(!page)return;
    item.page={...page,title:page.title.slice(0,200)};
    item.done=true;
    return;
  }
  if(name==='web_search'){
    for(const item of candidates){
      if(!item.tools.includes(name))continue;
      const proof=searchProof(item.match?.topic||args.query,args,result?.results);
      if(proof)Object.assign(item,{done:true,search:proof});
    }
    return;
  }
  // Give named outputs priority over requests for any file of that type.
  candidates.sort((a,b)=>Number(!!a.match?.extension)-Number(!!b.match?.extension));
  const changes=name==='project_patch'?evidenceEdits(args.changes_json):[null];
  const files=new Set();
  for(const change of changes) {
    const item=candidates.find(check=>!check.done &&
      !(change && (check.match?.file || check.match?.extension) && files.has(pathKey(change.path))) &&
      matchesAction(check,name,args,isTest,change,result));
    if(!item)continue;
    item.done=true;
    if(change)files.add(pathKey(change.path));
  }
}

export function matchesAction(check,name,args,isTest,change,result) {
  if (!check.tools.includes(name))return false;
  const m=check.match||{};
  if(m.npmTest){
    const command=result?.artifact?.terminal?.command;
    if(name==='project_test' || command!==undefined)return /^npm(?:\.cmd)? test$/i.test(command||'');
    return /^npm(?:\.cmd)?$/i.test(args.program||'') && args.args?.length===1 && args.args[0]==='test';
  }
  if(m.edit)return Object.keys(m.edit).every(key=>args[key]===m.edit[key]);
  if(m.test)return name==='project_test'||isTest;
  if(m.command)return args.program===m.command.program && JSON.stringify(args.args??[])===JSON.stringify(m.command.args);
  if(m.preview)return JSON.stringify(previewCheck(args,name==='project_app'))===JSON.stringify(m.preview);
  if(m.app)return m.app===args.app?.toLowerCase();
  if(m.action)return Object.keys(m).every(key=>m[key]===undefined || m[key]===args[key]);
  if(m.path && (pathKey(m.path)!==pathKey(args.path) || (m.line && (args.line??1)!==m.line) || (m.column && (args.column??1)!==m.column)))return false;
  if(m.directory && pathKey(args.directory)!==pathKey(m.directory))return false;
  if(m.query && m.query.trim().toLowerCase()!==args.query?.trim().toLowerCase())return false;
  if(m.change || m.file || m.extension) {
    const fileMatches=file=>m.file?pathKey(file)===pathKey(m.file):file?.toLowerCase().endsWith('.'+m.extension);
    if(name!=='project_patch')return fileMatches(args.name) && (!m.requiredText || includesText(args.content,m.requiredText));
    const changes=change?[change]:evidenceEdits(args.changes_json);
    return changes.some(c=>m.change?
      pathKey(c.path)===pathKey(m.change.path) && c.find===m.change.find && c.replacement===m.change.replacement:
      c.find==='' && fileMatches(c.path) && (!m.requiredText || includesText(c.replacement,m.requiredText)));
  }
  return true;
}
