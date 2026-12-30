// How much a model thinks before it answers. Measurements are in qa/speed.md.
//
// Without any limit, Muse sometimes thought until the reply limit was used up
// and answered nothing. Without any thinking it asked for a random tool even
// when the message was "Hi", so replies that may use tools always get some.
export const THINKING=['auto','low','medium','high'];

// About 40 seconds on a fast graphics card. A share of the reply limit alone
// is not enough: with a limit of 20,000 the model could think for minutes.
const LONGEST=1500;

// The most tokens a local chat reply may spend on thinking, or undefined for
// no separate limit. Project tasks can use multiple passes.
export function thoughtLimit(setting,{work=false,tools=false,project=false,maxTokens=2048}={}) {
  // Leave room in an automatic project pass for edits and their verification.
  // This controls hidden thought only. It does not cap calls or task passes.
  if (work && project && tools && setting==='auto')
    return Math.max(1,Math.min(3072,Math.floor((Number(maxTokens)||2048)/2)));
  if (work) return undefined;
  const room=Math.max(256,Math.floor(Math.min(Number(maxTokens)||2048,32768)*.6));
  if (setting==='low') return tools?Math.min(200,room):0;
  if (setting==='medium') return Math.min(400,room);
  return setting==='high'?Math.min(4*LONGEST,room):Math.min(LONGEST,room);
}

// Cloud models have their own sensible default, and more thinking costs money.
export const cloudThinking=setting=>setting && setting!=='auto'?setting:undefined;
