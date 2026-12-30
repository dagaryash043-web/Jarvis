import {HttpError} from './store.js';

const fail=message=>{throw new HttpError(400,message)};
const marker='\\ No newline at end of file';
const header=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;
const bad='Malformed unified diff. Check the @@ line numbers, counts and line prefixes.';

// Git's default core.quotePath writes high UTF-8 bytes as octal escapes.
// Decode only those bytes. Escaped ASCII (including separators and control
// characters) is never needed for the project tool's supported paths.
function gitPaths(line) {
  if(!line?.includes('"'))return line;
  if(!/^(?:"[^"]+"|diff --git "a\/[^"]+" "b\/[^"]+")$/.test(line))fail('Invalid quoted Git path.');
  const decoded=line.replace(/"([^"]*)"/g,(_,value)=>{
    if(/\\(?![23][0-7]{2})/.test(value))fail('Unsupported escape in a quoted Git path.');
    return value.replace(/(?:\\[23][0-7]{2})+/g,bytes=>{
      const data=Uint8Array.from(bytes.slice(1).split('\\'),octal=>parseInt(octal,8));
      try {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)}
      catch {fail('Invalid UTF-8 in a quoted Git path.')}
    });
  });
  if(decoded.includes('"') || /[\u202a-\u202e\u2066-\u2069]/.test(decoded))fail('Invalid quoted Git path.');
  return decoded;
}

function linesOf(value) {
  if(typeof value!=='string'||value.length>80000||/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]|\r(?!\n)/.test(value))
    fail('Use a text diff of at most 80,000 characters without control characters.');
  // Trailing spaces on a line are significant, even on the last line.
  // Git writes LF headers even when a source line carries a CR. Preserve
  // those content bytes, but normalize a whole patch pasted as Windows text.
  const windows=/^[^\n]*\r\n/.test(value);
  return (windows?value.replace(/\r\n/g,'\n'):value).replace(/\n$/,'').split('\n');
}

// Read exactly the declared number of rows on each side. A removed line
// can itself start with "--- " and must not be mistaken for a file header.
function parseHunks(lines,start) {
  const hunks=[];
  let i=start;
  while(lines[i]?.startsWith('@@')){
    const match=header.exec(lines[i++]);
    if(!match)fail(bad);
    const [,a,n='1',b,m='1']=match;
    const oldStart=Number(a)-(n==='0'?0:1),newStart=Number(b)-(m==='0'?0:1);
    if(![oldStart,newStart,Number(m),Number(n)].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=1000000))fail(bad);
    const before=[],after=[];
    let modified=false;
    while(before.length<Number(n)||after.length<Number(m)){
      const line=lines[i++];
      if(!line||!/^[-+ ]/.test(line))fail(bad);
      const prefix=line[0],eol=lines[i]!==marker;
      if(!eol)i++;
      const crlf=line.endsWith('\r');
      if(crlf && !eol)fail(bad);
      const row={value:line.slice(1,crlf?-1:undefined),eol,crlf};
      if(prefix!=='+')before.push(row);
      if(prefix!=='-')after.push(row);
      if(prefix!==' ')modified=true;
    }
    if(!modified||before.length!==Number(n)||after.length!==Number(m))fail(bad);
    hunks.push({oldStart,newStart,before,after});
  }
  if(!hunks.length)fail(bad);
  return {hunks,end:i};
}

function apply(original,hunks,path) {
  // Preserve the untouched text byte for byte, including mixed line endings.
  const source=original.match(/[^\n]*\n|[^\n]+$/g)||[];
  const newline=original.includes('\r\n')?'\r\n':'\n';
  const output=[];
  let cursor=0;
  for(const {oldStart,newStart,before,after} of hunks){
    if(!before.length && source.length)fail('Include at least one original context line for an insertion in '+path+'.');
    if(oldStart<cursor||oldStart>source.length||newStart!==output.length+oldStart-cursor)fail(bad);
    while(cursor<oldStart)output.push(source[cursor++]);
    const retained=new Map();
    for(const row of before){
      const current=source[cursor++];
      if(current===undefined||current.endsWith('\n')!==row.eol||current.replace(/\r?\n$/,'')!==row.value){
        fail('Patch does not match '+path+' at line '+cursor+'. Read the current file and regenerate the diff.');
      }
      retained.set(row,current);
    }
    for(const row of after)output.push(retained.get(row)??row.value+(row.crlf?'\r\n':row.eol?newline:''));
  }
  while(cursor<source.length)output.push(source[cursor++]);
  if(output.some((row,i)=>i<output.length-1&&!row.endsWith('\n')))fail(bad);
  return output.join('');
}

export function applyHunks(original,body,path){
  const lines=linesOf(body);
  const {hunks,end}=parseHunks(lines,0);
  if(end!==lines.length)fail(bad);
  return apply(original,hunks,path);
}

// Parse only regular text updates and additions. Never invoke git, run
// a patch program or use a repository path as a folder grant.
export function patchRequest(message){
  if(!/^\s*\/patch(?:\s|$)/i.test(message))return null;
  const lines=linesOf(message.trimStart().slice(6).trimStart());
  if(!lines[0])fail('Paste a unified diff below /patch, beginning with --- and +++ file paths.');
  const changes=[],seen=new Set();
  let i=0;
  while(i<lines.length){
    const git=lines[i].startsWith('diff --git ')?gitPaths(lines[i++]):null;
    const added=lines[i]==='new file mode 100644';
    if(added)i++;
    if(/^index [a-f0-9]+\.\.[a-f0-9]+(?: 100(?:644|755))?$/.test(lines[i]))i++;
    if(!lines[i]?.startsWith('--- ')||!lines[i+1]?.startsWith('+++ '))
      fail('Expected --- and +++ paths. Only regular text updates and additions are supported.');
    const from=gitPaths(lines[i++].slice(4).replace(/\t$/,''));
    const to=gitPaths(lines[i++].slice(4).replace(/\t$/,''));
    const create=from==='/dev/null';
    const prefixed=to.startsWith('b/') && (from.startsWith('a/') || create);
    const path=prefixed?to.slice(2):to;
    if(!path || to==='/dev/null' || added&&!create || !create && (prefixed?from.slice(2):from)!==path ||
      git && git!=='diff --git a/'+path+' b/'+path || /[\\\t]/.test(path))
      fail('Use matching relative paths with forward slashes. Renames, mode changes and file deletions are unsupported.');
    if(seen.has(path.toLowerCase()))fail('Group all changes to '+path+' under one file header.');
    seen.add(path.toLowerCase());
    const {hunks,end}=parseHunks(lines,i);
    const body=lines.slice(i,end).join('\n');
    // A final source CR needs its matching LF when the body is parsed again.
    changes.push(create?{path,find:'',replacement:apply('',hunks,path)}:{path,hunks:body.endsWith('\r')?body+'\n':body});
    i=end;
  }
  return {name:'project_patch',args:{changes_json:JSON.stringify(changes)}};
}
