import {HttpError} from './store.js';

const fold=value=>value.trim().toLowerCase();
const invalid=message=>new HttpError(400,message);
export const joins={left:'Left join',inner:'Inner join',full:'Full join',unmatched:'Unmatched left rows'};

function column(table,key){
  const i=typeof key==='string'?table.columns.findIndex(name=>fold(name)===fold(key)):-1;
  if(i<0)throw invalid('Choose a matching column from '+table.source+'. Available columns include '+table.columns.slice(0,10).join(', ')+'.');
  return i;
}

// Prepare the disclosure from headers alone. Do not match or expand the
// rows until the existing analysis tool approval has succeeded.
export function planJoin(left,right,args){
  const {table:a,join_table:b,left_key,right_key=left_key,join_type:type='left'}=args;
  if(!a || !b || a===b)throw invalid('Choose two different tables to join.');
  if(!Object.hasOwn(joins,type))throw invalid('Choose a left, inner, full or unmatched join.');
  const l=column(left,left_key),r=column(right,right_key);
  const fields=[...left.columns,...right.columns];
  const columns=['Match',...left.columns.map(c=>a+'.'+c),...right.columns.map(c=>b+'.'+c)];
  const source=a+'. '+left.source+' + '+b+'. '+right.source;
  const rule=joins[type]+' on '+a+'.'+left.columns[l]+' = '+b+'.'+right.columns[r];
  function index(name){
    const exact=columns.findIndex(col=>fold(col)===fold(name));
    if(exact>=0)return exact;
    const matches=fields.flatMap((col,i)=>fold(col)===fold(name)?[i+1]:[]);
    if(matches.length>1)throw invalid('Ambiguous column. Use '+matches.map(i=>columns[i]).join(' or ')+'.');
    return matches[0]??-1;
  }
  function run(){
    const lookup=new Map(),used=new Set(),rows=[];
    const raw=args.operation==='rows';
    const emptyLeft=left.columns.map(()=>''),emptyRight=right.columns.map(()=>'');
    let matched=0,leftOnly=0,pairs=0,chars=0;
    for(const row of right.rows){
      const key=row[r].trim();
      if(!key)continue;
      if(!lookup.has(key))lookup.set(key,[]);
      lookup.get(key).push(row);
    }
    function append(status,x,y){
      if((rows.length+1)*columns.length>(raw?90000:300000))
        throw invalid('The join would create too many cells. Narrow the input tables or check for duplicate keys.');
      const row=[status,...x,...y];
      for(const value of row)chars+=value.length;
      if(chars>1500000)throw invalid('The join repeats too much text. Narrow the input tables or check for duplicate keys.');
      rows.push(row);
    }
    for(const row of left.rows){
      const hits=lookup.get(row[l].trim());
      if(!hits){
        leftOnly++;
        if(type!=='inner')append('Left only',row,emptyRight);
        continue;
      }
      matched++;
      pairs+=hits.length;
      if(type!=='unmatched' && !raw && hits.length>1)
        throw invalid('More than one right row matches a left row. Review the joined rows or make '+b+'.'+right.columns[r]+' unique before calculating.');
      if(type==='unmatched')continue;
      for(const other of hits){
        used.add(other);
        append('Both',row,other);
      }
    }
    if(type==='full')for(const row of right.rows)if(!used.has(row))append('Right only',emptyLeft,row);
    const reused=type==='unmatched'?0:pairs-used.size;
    const coverage=matched+' of '+left.rows.length+' left rows matched · '+leftOnly+' left only'+
      (type==='full'?' · '+(right.rows.length-used.size)+' right only':'')+
      (pairs>matched && type!=='unmatched'?' · '+pairs+' matching pairs, including repeated keys':'')+
      (reused?' · Right-side values repeat for each matching left row':'');
    return {rows,join:{rule,coverage,matched,leftOnly,pairs,reused}};
  }
  return {columns,source,index,run,display:{join:rule,left_rows:left.rows.length,right_rows:right.rows.length,
    matching:'Case-sensitive text, trimmed on both sides. Blank keys never match.'}};
}

// Quoted column names from the picker can contain spaces and punctuation.
const token=String.raw`(?:"(?:[^"\\]|\\.)*"|[^"=\n]+?)`;
const syntax=new RegExp('^(?:(left|inner|full|unmatched) )?join (?:table )?(\\d+) (?:and|with|to) (?:table )?(\\d+) on ('+token+')'+
  '(?:\\s*=\\s*('+token+'))?(?:\\s+then\\s+(.+))?$','i');
export function joinRequest(query){
  if(query.length>3000)return null;
  const match=syntax.exec(query);
  if(!match)return null;
  const read=s=>s.startsWith('"')?JSON.parse(s):s.trim();
  try{
    return {args:{table:Number(match[2]),join_table:Number(match[3]),join_type:match[1]?.toLowerCase()||'left',
      left_key:read(match[4]),right_key:read(match[5]||match[4])},rest:match[6]||''};
  }catch{return null}
}
