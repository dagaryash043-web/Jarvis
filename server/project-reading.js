import {historyWindow} from './chat-summary.js';
import {HttpError} from './store.js';

const fail=message=>new HttpError(400,message);
const PAGE=5600, MAX_MORE=12;

// How many characters one project_read may return. Local models with a normal
// context get room for several files. Small contexts keep the old page size.
export function readLimit(target,contextSize) {
  const window=historyWindow(target,contextSize), top=target.kind==='gguf'?24000:48000;
  return window>=32000?top:Math.max(PAGE,Math.min(top,Math.floor(window*0.6)));
}

// The main path keeps its line and column. Further files start at line 1.
export function readTargets({path:file,paths,line=1,column=1}) {
  if(paths!==undefined && (!Array.isArray(paths) || paths.length>MAX_MORE || paths.some(item=>typeof item!=='string' || !item.trim())))
    throw fail('Give paths as a list of up to '+MAX_MORE+' file paths.');
  if(!Number.isSafeInteger(column)||column<1) throw fail('Choose a positive column number.');
  if(typeof file!=='string'||!Number.isSafeInteger(line)||line<1)throw fail('Provide a source path and first line number.');
  const same=name=>name.replaceAll('\\','/').toLowerCase();
  const seen=new Set([same(file)]), targets=[{file,line,column}];
  for(const item of paths||[])if(!seen.has(same(item))){seen.add(same(item));targets.push({file:item,line:1,column:1})}
  return targets;
}

// Small files are complete. Larger ones divide what is left equally.
export function shareOut(sizes,budget) {
  const shares=sizes.map(()=>0);
  let left=budget;
  const order=sizes.map((size,i)=>({size,i})).sort((a,b)=>a.size-b.size);
  order.forEach(({size,i},n)=>{
    shares[i]=Math.min(size,Math.floor(left/(order.length-n)));
    left-=shares[i];
  });
  return shares;
}

function page(lines,{line,column},size,maxLines=Infinity) {
  let text='',i=line-1;
  while(i<lines.length && i<line-1+maxLines) {
    const offset=i===line-1?column-1:0;
    const prefix=(i+1)+(offset?':'+column:'')+'  ';
    const row=prefix+lines[i].slice(offset)+'\n';
    if(text && text.length+row.length>size)break;
    if(row.length>size+1) {
      const end=/[\uD800-\uDBFF]/.test(row[size-1])?size-1:size;
      return {text:row.slice(0,end)+'\n',last:line,next:'line '+line+' column '+(column+end-prefix.length)};
    }
    text+=row;
    i++;
  }
  return {text,last:i,next:i<lines.length && 'line '+(i+1)};
}

function checkStart(lines,{line,column}) {
  if(line>lines.length)throw fail('Line number is beyond the end of the file.');
  if(column>1 && column>lines[line-1].length)throw fail('Column is beyond the end of the line.');
}

// open() applies the folder checks to one file and returns its text and a
// function that records the version which the model has now seen.
export async function readPages(targets,{open,limit,signal}) {
  if(targets.length===1) {
    const [target]=targets, {source,seen}=await open(target.file), lines=source.split(/\r?\n/);
    checkStart(lines,target);
    seen();
    const {text,last,next}=page(lines,target,limit||PAGE,limit?Infinity:150);
    return {text:text+(next?'Continue at '+next:''),
      summary:target.file+' · '+(target.column>1 || next && / column /.test(next)?'line '+target.line+' from column '+target.column:'lines '+target.line+'–'+last)};
  }
  const files=[];
  for(const target of targets) {
    signal?.throwIfAborted();
    try {
      const {source,seen}=await open(target.file), lines=source.split(/\r?\n/);
      checkStart(lines,target);
      const size=lines.slice(target.line-1).reduce((sum,row,i)=>sum+row.length+String(target.line+i).length+3,0);
      files.push({...target,lines,seen,size});
    } catch(error) {
      signal?.throwIfAborted();
      if(!error.expose)throw error;
      files.push({...target,problem:error.message,size:0});
    }
  }
  const read=files.filter(file=>file.lines);
  if(!read.length)throw fail('None of these files could be read. '+files[0].file+': '+files[0].problem);
  // Reserve room for the overview, one heading per file and how to continue.
  const budget=(limit||PAGE)-files.reduce((sum,file)=>sum+3*file.file.length+(file.problem?.length||0)+130,160);
  const shares=shareOut(files.map(file=>file.size),Math.max(budget,200*files.length));
  files.forEach((file,i)=>{if(file.lines)Object.assign(file,page(file.lines,file,Math.max(shares[i],80)));file.seen?.()});
  const cut=read.filter(file=>file.next), missing=files.filter(file=>file.problem);
  // The overview comes first, so that a shortened copy of this result still
  // names every file.
  const overview='Read '+read.length+' files: '+read.map(file=>file.file+(file.next?' (shortened)':'')).join(', ')+'.'+
    (cut.length?' Shortened files say how to continue.':'')+(missing.length?' Not read: '+missing.map(file=>file.file).join(', ')+'.':'');
  const text=[overview,...files.map(file=>'\n=== '+file.file+' · '+(file.problem?'not read: '+file.problem:
    'lines '+file.line+'–'+file.last+' of '+file.lines.length+'\n'+file.text+
    (file.next?'Shortened. Continue with project_read path "'+file.file+'" at '+file.next:'')))].join('\n');
  return {text,readPaths:read.map(file=>file.file),
    summary:'Read '+read.length+' files'+(cut.length?' ('+cut.length+' shortened)':'')+' · '+read.map(file=>file.file).join(', ')+
      (missing.length?' · Not read: '+missing.map(file=>file.file).join(', '):'')};
}

// * and ? only, compared without a regular expression, so that no filter can
// become slow.
function wild(text,pattern) {
  let i=0,p=0,star=-1,mark=0;
  while(i<text.length) {
    if(pattern[p]==='*'){star=p++;mark=i}
    else if(p<pattern.length && (pattern[p]==='?' || pattern[p]===text[i])){i++;p++}
    else if(star>=0){p=star+1;i=++mark}
    else return false;
  }
  while(pattern[p]==='*')p++;
  return p===pattern.length;
}

// Filters such as *.ts, *.{js,jsx} or src/**/*.css. Without a slash they
// compare the file name, otherwise the whole path.
export function fileFilter(raw) {
  if(raw===undefined || raw==='')return null;
  if(typeof raw!=='string' || raw.length>200)throw fail('Choose file name patterns such as *.ts, separated by commas.');
  const patterns=raw.toLowerCase().replaceAll('\\','/')
    .replace(/([^,{}]*)\{([^{}]*)\}([^,{}]*)/g,(_,a,list,b)=>list.split(',').map(part=>a+part.trim()+b).join(','))
    .split(',').map(item=>item.trim().replace(/^\.?\//,'').replaceAll('**/','*')).filter(Boolean);
  if(!patterns.length || patterns.some(item=>/[!{}]/.test(item)))throw fail('Use only * and ? in file name patterns, such as *.ts, *.tsx.');
  return name=>{
    const full=name.toLowerCase(), base=full.slice(full.lastIndexOf('/')+1);
    return patterns.some(item=>wild(item.includes('/')?full:base,item));
  };
}
