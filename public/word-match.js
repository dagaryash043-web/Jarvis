// Finds words in any order at the start of a word, or the exact phrase
// anywhere. The server and the sidebar use the same rules.
// Every character keeps its position, so found places fit the original text.
const fold=text=>text.replace(/[\u00c0-\u024f\u1e00-\u1eff]/g,letter=>letter.normalize('NFD')[0]).toLowerCase();
const WINDOW=110;

export function queryWords(text) {
  return [...new Set(fold(String(text)).match(/[\p{L}\p{N}\p{M}_]+/gu)||[])].slice(0,12);
}

export function wordMatcher(query,words=queryWords(query)) {
  const phrase=fold(String(query).trim());
  const patterns=words.map(word=>new RegExp('(?<![\\p{L}\\p{N}\\p{M}_])'+word,'gu'));
  const places=text=>patterns.map(pattern=>Array.from(text.matchAll(pattern),match=>match.index));
  return {
    words,
    // Where to look first, how much matched, and the best place for an excerpt.
    find(raw) {
      const text=fold(raw), exact=phrase?text.indexOf(phrase):-1;
      if (exact!==-1) return {at:exact,end:exact+phrase.length,matched:words.length,all:true,exact:true};
      const found=places(text), matched=found.filter(list=>list.length).length;
      if (!matched) return null;
      const all=found.flatMap((list,word)=>list.slice(0,200).map(at=>({at,word}))).sort((a,b)=>a.at-b.at);
      let best={count:0};
      for (let i=0;i<all.length;i++) {
        const near=new Map();
        for (let j=i;j<all.length && all[j].at<all[i].at+WINDOW;j++) if (!near.has(all[j].word)) near.set(all[j].word,all[j].at+words[all[j].word].length);
        if (near.size>best.count) best={count:near.size,at:all[i].at,end:Math.max(...near.values())};
      }
      return {at:best.at,end:best.end,matched,all:matched===words.length,exact:false};
    },
    // Start and end of everything to highlight in one piece of text.
    ranges(raw,exact) {
      const text=fold(raw), list=[];
      if (exact) {
        const at=phrase?text.indexOf(phrase):-1;
        return at===-1?[]:[[at,at+phrase.length]];
      }
      places(text).forEach((starts,i)=>{for (const at of starts) list.push([at,at+words[i].length])});
      return list;
    }
  };
}
