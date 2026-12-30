const stop = new Set(('what which while where when about these those this that please could would should tell help need were your from have with using earlier previously before remember again project there their then just into some does more only been want they chat '+
  'the and our you for did how who its but has are any can will all had why not one two was for give gave answer reply alone just number remind last said prior include return response').split(' '));
export function terms(text) {
  return new Set((String(text).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu) || [])
    .filter(t=>!stop.has(t)).slice(0,80));
}

export function relevance(query, text) {
  const tokens=terms(text);
  const concepts=new Set([...tokens].map(concept));
  let score=0;
  const covered=new Set();
  for(const word of query) {
    const key=concept(word);
    if(!concepts.has(key)||covered.has(key))continue;
    covered.add(key);
    score+=tokens.has(word)?(word.length>6?1.5:1.25):1;
  }
  return score;
}

// Index common aliases without expanding the original prompt or sending a
// saved chat to an embedding service. A local model handles freer paraphrases.
const aliases=new Map();
for(const group of [
  'budget allowance spending spend cap', 'cost price costs pricing', 'purchase buy bought purchasing',
  'meeting appointment meetup meetings appointments', 'flight airfare flights flying', 'hotel lodging accommodation',
  'doctor physician clinician', 'dentist dental', 'car vehicle automobile', 'deadline due cutoff',
  'invoice invoices bill bills billing', 'client customer clients customers', 'vendor supplier suppliers',
  'colour color colours colors', 'prefer preference favourite favorite preferred', 'name named called nickname',
  'repair fix debug troubleshoot', 'document file files documents', 'revenue sales turnover',
  'ship shipping shipment delivery deliver', 'address location venue', 'job occupation profession'
]){
  const words=group.split(' ');
  for(const word of words)aliases.set(word,words[0]);
}
export const concept=word=>aliases.get(word)||word;
export function expandTerms(words){
  const result=new Set(words);
  for(const word of words)if(aliases.has(word)){
    for(const [alias,base] of aliases)if(base===concept(word))result.add(alias);
  }
  return [...result];
}
