// Help for replacements whose original text is not in the file exactly once.
const escape=text=>text.replace(/[.*+?^${}()|[\]\\/]/g,'\\$&');
const trimEnd=text=>text.replace(/[ \t]+$/,'');

// Accept only other line endings and spaces at line ends. Everything else,
// such as indentation, can carry meaning and needs the real text.
export function looseMatch(source,find,replacement) {
  if(!find.trim() || find.length>20000)return null;
  const rows=find.split(/\r?\n/), trailing=/[ \t]$/.test(find);
  let pattern='';
  rows.forEach((row,i)=>{
    if(i)pattern+=(pattern && !/^(?:\\r\?\\n)+$/.test(pattern)?'[ \\t]*':'')+'\\r?\\n';
    pattern+=escape(trimEnd(row));
  });
  // Without its last spaces "n=3 " must not match the start of "n=35".
  if(trailing)pattern+='(?=[ \\t]*(?:\\r?\\n|$))';
  let match;
  try {
    const search=new RegExp(pattern,'g');
    match=search.exec(source);
    if(!match)return null;
    search.lastIndex=match.index+1;
    if(search.exec(source))return null;
  } catch {return null}
  const [old]=match, sample=old.includes('\n')?old:source;
  const text=(trailing?trimEnd(replacement):replacement).replace(/\r?\n/g,sample.includes('\r\n')?'\r\n':'\n');
  return {start:match.index,end:match.index+old.length,old,text};
}

const words=line=>new Set(line.toLowerCase().match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu)||[]);

// Up to three places which look most like the wanted text, as numbered lines.
export function closest(source,find,size=1200) {
  const lines=source.split(/\r?\n/), wanted=find.split(/\r?\n/);
  const exact=[];
  const needle=find.replace(/\r?\n/g,source.includes('\r\n')?'\r\n':'\n');
  for(let at=source.indexOf(needle);needle && at>=0 && exact.length<3;at=source.indexOf(needle,at+1))
    exact.push(source.slice(0,at).split('\n').length-1);
  let starts=[...new Set(exact)];
  if(!starts.length) {
    // The richest lines say most about the place.
    const anchors=wanted.map((line,i)=>({i,bag:words(line)})).filter(item=>item.bag.size)
      .sort((a,b)=>b.bag.size-a.bag.size).slice(0,5);
    const scores=new Map();
    lines.forEach((line,n)=>{
      const has=words(line);
      if(!has.size)return;
      for(const {i,bag} of anchors) {
        let same=0;
        for(const word of bag)if(has.has(word))same++;
        const score=2*same/(bag.size+has.size);
        if(score>=0.5)scores.set(Math.max(0,n-i),(scores.get(Math.max(0,n-i))||0)+score);
      }
    });
    for(const [start] of [...scores].sort((a,b)=>b[1]-a[1] || a[0]-b[0])) {
      if(starts.every(other=>Math.abs(other-start)>=Math.max(2,wanted.length)))starts.push(start);
      if(starts.length===3)break;
    }
  }
  if(!starts.length)return 'No similar text is in this file.';
  const room=Math.floor((size-70)/starts.length);
  // One line around a repeated text can make the next request unique.
  const around=exact.length?1:0;
  return (exact.length?'Places with this text, real lines:':'Closest places, real text:')+starts.map(start=>{
    let text='';
    for(let n=Math.max(0,start-around);n<Math.min(lines.length,start+Math.min(wanted.length,12)+around);n++) {
      const row='\n'+(n+1)+'  '+lines[n];
      if(text.length+row.length>room-4){text+=text?'\n…':row.slice(0,room-6)+'…';break}
      text+=row;
    }
    return text;
  }).join('\n--');
}
