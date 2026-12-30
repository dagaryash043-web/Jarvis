import {parse} from '@babel/parser';
import {createHash} from 'node:crypto';
import {HttpError} from './store.js';

const supported=file=>/\.[cm]?[jt]sx?$/i.test(file);
const identifier=/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]{0,199}$/u;
const isName=name=>typeof name==='string' && identifier.test(name);

export function navigationRequest(message){
  const cmd=/^\/(calls|definition)(?:\s|$)/i.exec(message.trim());
  if(!cmd)return null;
  const value=message.trim().slice(cmd[0].length).trim();
  const scope=/^\[([^\]\r\n]+)\]\s+/.exec(value);
  const more=value.startsWith('--next ');
  const symbol=value.slice(more?7:scope?.[0].length||0).trim().replace(/\(\)$/,'');
  if(!isName(symbol)||scope && !scope[1].trim())
    throw new HttpError(400,'Choose one JavaScript or TypeScript name, such as /calls [src] loadSettings.');
  const mode=cmd[1].toLowerCase();
  return {mode,symbol,more,query:(more?'Next page · ':'')+(mode==='calls'?'Find calls to ':'Find definitions of ')+symbol,directory:scope?.[1]};
}

// A reference carries no folder handle. Resolve the saved scope on the server
// to avoid widening a restricted search or using an unrelated conversation.
export function bindNavigation(request,previous,folder){
  const refs=previous?.artifacts?.find(a=>a.codeRefs)?.codeRefs;
  if(previous?.role!=='assistant'||previous.privateTo!=='local-command'||previous.stopped||
    !refs || refs.scope!==folder.previewScope || !Array.isArray(refs.symbols) ||
    !refs.symbols.includes(request.symbol) || request.directory!==undefined){
    throw new HttpError(409,'Choose a symbol from this chat and reconnect its original code folder.');
  }
  request.directory=refs.directory;
  if(request.more){
    if(!refs.next || refs.next.mode!==request.mode || refs.focus!==request.symbol)
      throw new HttpError(409,'Choose More matches on the original result.');
    request.cursor=refs.next;
  }
}

// Only offer names visible in the checked JS/TS snippets. Never guess the
// subject of a pronoun when several queried names occur in the results.
export function snippetSymbols(question,hits){
  const requested=new Set(question.keys);
  const found=new Set(),focus=new Set();
  for(const {file,rows} of hits)if(supported(file))for(const row of rows){
    for(const match of row.text.matchAll(/[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu)){
      const name=match[0];
      if(!isName(name) || /^(?:if|while|for|switch|return|function|catch|new|class|const|let|var|import|export|from|async|await|default|true|false|null|undefined)$/.test(name))continue;
      const named=requested.has(name.toLowerCase());
      const callable=/^\s*(?:\?\.)?\(/.test(row.text.slice(match.index+name.length));
      if(!callable && !named)continue;
      found.add(name);
      if(named && (callable || question.symbols.includes(name.toLowerCase())))focus.add(name);
    }
  }
  const symbols=[...new Set([...focus,...found])].slice(0,24);
  return {symbols,focus:focus.size===1?[...focus][0]:null};
}

function property(node,computed=false){
  if(node?.type==='StringLiteral')return node;
  if(!computed && node?.type==='Identifier')return node;
}
function target(node){
  while(node && ['TSAsExpression','TSNonNullExpression','TSTypeAssertion','TSInstantiationExpression'].includes(node.type))node=node.expression;
  if(node?.type==='Identifier')return node;
  if(node?.type==='MemberExpression'||node?.type==='OptionalMemberExpression')return property(node.property,node.computed);
}
function declaration(node){
  switch(node.type){
    case 'VariableDeclarator':case 'FunctionDeclaration':case 'ClassDeclaration':
    case 'TSDeclareFunction':case 'TSTypeAliasDeclaration':case 'TSInterfaceDeclaration':
    case 'TSEnumDeclaration':return property(node.id);
    case 'ObjectProperty':
      // {save} reuses a binding and does not define it.
      if(!node.shorthand)return property(node.key,node.computed);
      break;
    case 'ObjectMethod':case 'ClassMethod':case 'ClassProperty':
    case 'TSMethodSignature':return property(node.key,node.computed);
    case 'AssignmentExpression':
      if(node.operator==='=' && ['ArrowFunctionExpression','FunctionExpression','ClassExpression'].includes(node.right.type))
        return target(node.left);
  }
}
const nameOf=node=>node?.name??node?.value;

// Static name matches only. Never import a project's modules or run a
// project's Babel configuration. Walk iteratively for deeply nested syntax.
function locations(tree,request,emit){
  const {symbol,mode}=request;
  const aliases=new Set();
  for(const node of tree.body)if(node.type==='ImportDeclaration'){
    for(const spec of node.specifiers)if(spec.type==='ImportSpecifier' && nameOf(spec.imported)===symbol)
      aliases.add(spec.local.name);
  }
  const stack=[{node:tree}];
  while(stack.length){
    const {node,parent,owner}=stack.pop();
    const def=declaration(node);
    if(mode==='definition' && nameOf(def)===symbol && parent?.type!=='ObjectPattern')emit(def,owner);
    if(mode==='calls' && ['CallExpression','OptionalCallExpression','NewExpression'].includes(node.type)){
      const ref=target(node.callee),name=nameOf(ref);
      if(name===symbol || node.callee.type==='Identifier' && aliases.has(name))emit(ref,owner);
    }
    const fn=['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression','ObjectMethod','ClassMethod'].includes(node.type);
    const functionName=fn && nameOf(node.id||def||declaration(parent));
    const enclosing=isName(functionName)?functionName:owner;
    for(const [key,value] of Object.entries(node)){
      if(!value || /^(?:loc|extra|leadingComments|trailingComments|innerComments)$/.test(key))continue;
      const push=child=>{if(child?.type)stack.push({node:child,parent:node,owner:enclosing})};
      if(Array.isArray(value))value.forEach(push);
      else push(value);
    }
  }
}

export function navigationScan(request){
  const hits=[];
  const {cursor}=request;
  const fingerprint=createHash('sha256');
  let total=0,unparsed=0,seeking=!!cursor;
  function add(file,source,version){
    if(!source.includes(request.symbol))return;
    fingerprint.update(JSON.stringify([file,version??source]));
    if(seeking && file===cursor.file)seeking=false;
    const plugins=['decorators-legacy'];
    if(/\.[cm]?tsx?$/i.test(file))plugins.push('typescript');
    if(!/\.[cm]?ts$/i.test(file))plugins.push('jsx');
    let tree;
    try{tree=parse(source,{sourceType:'unambiguous',plugins,attachComment:false,allowReturnOutsideFunction:true}).program}
    catch{unparsed++;return}
    const lines=source.split(/\r\n|[\r\n\u2028\u2029]/);
    const matches=[];
    const remaining=40-hits.length;
    const order=(a,b)=>a.line-b.line||a.column-b.column;
    locations(tree,request,(ref,owner)=>{
      total++;
      if(!remaining || seeking)return;
      const {line,column}=ref.loc.start;
      if(file===cursor?.file && (line<cursor.line || line===cursor.line && column+1<=cursor.column))return;
      const last=matches.at(-1);
      if(matches.length===remaining && (line>last.line || line===last.line && column+1>=last.column))return;
      const start=Math.max(0,column-75),text=lines[line-1];
      matches.push({line,column:column+1,file,version,owner:isName(owner)?owner:null,
        name:nameOf(ref),text:(start?'…':'')+text.slice(start,start+310)+(text.length>start+310?'…':'')});
      if(matches.length>=remaining){
        matches.sort(order);
        matches.length=remaining;
      }
    });
    hits.push(...matches.sort(order));
  }
  function finish({count,skipped,partial}){
    const signature=fingerprint.digest('hex');
    if(cursor && (signature!==cursor.signature || seeking || !hits.length)){
      const summary='The matching source changed. Start the search again to get current locations.';
      return {summary,text:summary,chosen:[],restart:true};
    }
    const offset=cursor?.offset||0,end=offset+hits.length;
    let next;
    if(end<total){
      const {file,line,column}=hits.at(-1);
      next={mode:request.mode,file,line,column,offset:end,signature};
    }
    const searched=count-skipped-unparsed;
    const summary=total+' '+(request.mode==='calls'?'call':'definition')+(total===1?'':'s')+
      ' by name · '+searched+' JS/TS file'+(searched===1?'':'s')+' searched'+
      (offset?' · Showing '+(offset+1)+'–'+end:next?' · Showing the first '+hits.length:'')+
      (unparsed?' · '+unparsed+' could not be parsed':'')+(skipped?' · '+skipped+' unreadable':'')+
      (partial?' · Scan limit reached. Narrow the directory.':'');
    return {summary,text:summary,chosen:hits,next};
  }
  return {add,finish,accept:supported,purpose:'Parse JavaScript and TypeScript locally and save matching locations in this chat. No model or project code runs.'};
}

export function navigationReport(request,{summary,chosen,next,restart}){
  if(restart)return {content:summary,symbols:[request.symbol],focus:request.symbol};
  const title=(request.mode==='calls'?'Calls to ':'Definitions of ')+String.fromCharCode(96)+request.symbol+String.fromCharCode(96);
  const lines=chosen.map(hit=>hit.file+':'+hit.line+':'+hit.column+
    (hit.owner?' · in '+hit.owner:'')+(hit.name!==request.symbol?' · imported as '+hit.name:'')+'\n  '+hit.text).join('\n\n');
  const fence=String.fromCharCode(96).repeat(Math.max(3,...(lines.match(/\x60+/g)||[]).map(s=>s.length+1)));
  const symbols=[...new Set([request.symbol,...chosen.map(hit=>hit.owner).filter(Boolean)])].slice(0,24);
  const note='Static name matches may include unrelated symbols and miss indirect calls.';
  const content=[title,summary,lines && fence+'\n'+lines+'\n'+fence,note].filter(Boolean).join('\n\n');
  return {content,symbols,focus:request.symbol,next};
}
