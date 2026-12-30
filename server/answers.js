import Decimal from 'decimal.js';

const Amount = Decimal.clone({ precision: 32, maxE: 1000, minE: -1000 });

// Parse only arithmetic. Never evaluate user input as JavaScript.
export function calculate(raw) {
  const expression = raw.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-')
    .replace(/(\d)\s*%\s*of\s+/gi, '$1% * ').trim();
  if (!expression || expression.length > 256) return null;
  const tokens = expression.match(/\d+(?:\.\d*)?|\.\d+|[^\s]/g) || [];
  let index = 0;
  const take = op => tokens[index] === op && ++index;
  function factor() {
    if (take('-')) return factor().neg();
    if (take('+')) return factor();
    let value;
    if (take('(')) {
      value = sum();
      if (!take(')')) throw Error();
    } else {
      if (!/^[.\d]/.test(tokens[index])) throw Error();
      value = new Amount(tokens[index++]);
    }
    if (take('%')) value = value.div(100);
    if (take('^')) {
      const power = factor();
      if (!power.isInteger() || power.abs().gt(1000)) throw Error();
      value = value.pow(power);
    }
    return value;
  }
  function product() {
    let n = factor();
    while (true) {
      if (take('*')) n = n.times(factor());
      else if (take('/')) n = n.div(factor());
      else return n;
    }
  }
  function sum() {
    let n = product();
    while (true) {
      if (take('+')) n = n.plus(product());
      else if (take('-')) n = n.minus(product());
      else return n;
    }
  }
  try {
    const n = sum();
    if (index !== tokens.length || !n.isFinite()) return null;
    return n.toString();
  } catch { return null; }
}

// Match local status questions narrowly. Comparisons, troubleshooting other
// software and requests to change settings still go to the selected model.
export function runtimeRequest(text) {
  if (text.length>180) return false;
  const q=text.trim().toLowerCase().replace(/’/g,"'").replace(/[?!.]+$/,'').replace(/\s+/g,' ')
    .replace(/^(?:please )?(?:tell me |show me )?/,'');
  return /^(?:(?:what(?:'s| is| are)|show|check) )?(?:(?:my|your|our|the|current|local|jarvis|muse|model) )*(?:gpu (?:usage|status|utilization|memory)|vram(?: usage)?|token speed|generation speed|tokens? (?:per second|\/s)|tokens?\/s|context (?:window|size|length)(?: size)?)(?: (?:we (?:are|r) getting|right now|now))?$/.test(q)
    || /^(?:(?:what(?:'s| is)|show|check) )?(?:(?:my|your|our|the|current|local|jarvis|muse|model) )*context(?: window)? (?:usage|used|remaining|left|available)$/.test(q)
    || /^how much (?:of (?:the |your |my )?)?context(?: window)? (?:is |have (?:we|you|i) |do (?:we|you|i) have )?(?:left|remaining|free|available|used|in use)(?: right now)?$/.test(q)
    || /^how many context tokens (?:are |do (?:we|you|i) have )?(?:left|used|free|remaining|available)$/.test(q)
    || /^how many tokens (?:are |do (?:we|you|i) have )?(?:left|remaining|available|used|free) in (?:the |your |my )?context(?: window)?$/.test(q)
    || /^how many tokens (?:per second|a second)(?: (?:are|r) (?:you|u|we|i) (?:generating|getting|running))?$/.test(q)
    || /^(?:why )?(?:is|are|isn't|isnt|aren't|arent|is not|are not) (?:the model|you|u|jarvis|muse(?: glimmer)?|it) (?:not )?(?:running on|loaded (?:in|on)|using|being loaded (?:in|on)) (?:the |my |a )?gpu(?: right now)?$/.test(q)
    || /^why (?:is )?(?:the model|muse|jarvis|it) (?:isn'?t|is not) (?:being )?(?:loaded (?:in|on)|using|running on) (?:my |the )?gpu$/.test(q)
    || /^(?:why is only \d+(?:\.\d+)?\s*gi?b|how much) (?:of )?(?:gpu memory|vram|memory) (?:being used|(?:is|are) (?:you|u|jarvis|muse|the model) using)(?: right now)?$/.test(q);
}

export function runtimeAnswer(target,info) {
  const name=target.label.replace(/[*_<>[\]\x60\r\n]/g,'');
  const selected='**'+name+'**';
  if (!info || info.id!==target.id) return selected+' is selected. Jarvis has no live readings for this model yet.';
  if (info.phase==='loading') return selected+(info.preparing?' is preparing its context.':' is loading ('+Math.round((info.progress||0)*100)+'%).');
  if (info.phase==='error') return selected+' failed to load. Check Settings → Local models for the error.';
  if (info.phase!=='ready') return selected+' is selected but is not reporting as ready.';
  const lines=[];
  const gpu=info.gpuLayers>0;
  const device=info.devices?.join(', ').replace(/[*_<>[\]\x60\r\n]/g,'');
  const backend=info.backend==='vulkan'?'Vulkan':info.backend?.toUpperCase();
  lines.push(gpu?selected+' has **'+info.gpuLayers+' layers on the GPU**'+
    (device?' ('+device+')':'')+(backend?' via '+backend:'')+'.':selected+' is loaded with **0 GPU layers** and is using the CPU.');
  if (Number.isFinite(info.contextSize)) lines.push('Context window · **'+info.contextSize.toLocaleString('en-US')+' tokens**');
  const stats=info.generation;
  if (Number.isSafeInteger(stats?.contextUsed) && stats.contextUsed>=0 && stats.contextUsed<=info.contextSize) {
    lines.push((stats.running?'Current model call':'Last model call')+' · **'+stats.contextUsed.toLocaleString('en-US')+
      ' used** · **'+(info.contextSize-stats.contextUsed).toLocaleString('en-US')+' free**'+
      (stats.running?' so far.':' at the end. Jarvis rebuilds context for each reply.'));
    if (stats.shortened) lines.push('Some conversation text was shortened to fit the window. The saved chat is unchanged.');
    if (stats.limited) lines.push('The model reached the output token limit for this call.');
  } else if (info.contextSize) lines.push('No context usage measurement yet.');
  if (Number.isFinite(stats?.tokensPerSecond)) {
    lines.push((stats.running?'Current generation':'Last generation')+' · **'+stats.tokensPerSecond.toFixed(1)+' tokens/s**'+
      (stats.outputTokens?' · '+stats.outputTokens+' output tokens':'')+(stats.toolMs?' · '+(stats.toolMs/1000).toFixed(1)+' s on tools and approvals excluded':''));
  } else lines.push('No speed measurement yet. Generate a longer reply first.');
  if (gpu && Number.isFinite(info.utilization)) lines.push('Jarvis GPU activity · **'+info.utilization+'%**'+
    (info.utilization===0?' · The GPU can be idle between replies while the model stays loaded.':''));
  const gib=n=>(n/2**30).toFixed(1);
  if (info.vram?.total && Number.isFinite(info.vram.used)) {
    lines.push('GPU memory reported by the runtime · **'+gib(info.vram.used)+' of '+gib(info.vram.total)+' GiB**');
    if (gpu) lines.push('Memory use depends on model size, context and working buffers. The GPU can run the model with memory left over.');
  }
  return lines.join('\n\n');
}

// Conversion factors are exact decimal quantities in the group's base unit.
// Ratios let us convert mph and km/h without rounding an intermediate value.
const units=new Map();
function group(rows) {
  for (const [aliases,factor,divisor=1] of rows) {
    const names=aliases.split(' ');
    const unit={group:rows,label:names[0],factor,divisor};
    for (const name of names) units.set(name.toLowerCase(),unit);
  }
}
group([['m meter meters metre metres',1],['mm millimeters millimetres',0.001],['cm centimeters centimetres',0.01],
  ['km kilometer kilometers kilometre kilometres',1000],['in inch inches',0.0254],['ft foot feet',0.3048],
  ['yd yard yards',0.9144],['mi mile miles',1609.344]]);
group([['kg kilogram kilograms',1],['g gram grams',0.001],['mg milligrams',0.000001],
  ['lb lbs pound pounds',0.45359237],['oz ounce ounces',0.028349523125]]);
group([['L liter liters litre litres',1],['mL milliliters millilitres',0.001]]);
group([['s sec second seconds',1],['ms milliseconds',0.001],['min mins minute minutes',60],
  ['h hr hrs hour hours',3600],['d day days',86400],['wk week weeks',604800]]);
group([['m/s',1],['km/h kph kmph',1000,3600],['mph',1609.344,3600]]);
group([['B byte bytes',1],['kB kilobytes',1000],['MB megabytes',1e6],['GB gigabytes',1e9],['TB terabytes',1e12],
  ['KiB kibibytes',1024],['MiB mebibytes',1024**2],['GiB gibibytes',1024**3],['TiB tebibytes',1024**4]]);
const temperatures=new Map([['c','°C'],['celsius','°C'],['f','°F'],['fahrenheit','°F'],['k','K'],['kelvin','K']]);

function convertUnits(input) {
  const match=input.match(/^(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(°?[a-z/]+) (?:in|to|into|as) (°?[a-z/]+)$/i);
  if (!match) return null;
  const [,number,from,to]=match;
  const value=new Amount(number);
  const temp=name=>temperatures.get(name.toLowerCase().replace(/^°/,''));
  const a=temp(from),b=temp(to);
  let result,label;
  if (a && b) {
    const c=a==='°F'?value.minus(32).times(5).div(9):a==='K'?value.minus('273.15'):value;
    if (c.lt('-273.15')) return null;
    result=b==='°F'?c.times(9).div(5).plus(32):b==='K'?c.plus('273.15'):c;
    label=b;
  } else {
    // A lowercase b can mean bits. Avoid silently counting bits as bytes.
    if ([from,to].some(name=>/^(?:[kKmMgGtT][iI]?)?b$/.test(name))) return null;
    const source=units.get(from.toLowerCase()),dest=units.get(to.toLowerCase());
    if (!source || source.group!==dest?.group) return null;
    result=value.times(source.factor).times(dest.divisor).div(new Amount(source.divisor).times(dest.factor));
    label=dest.label;
  }
  const rounded=result.toSignificantDigits(14);
  return (rounded.eq(result)?'':'≈ ')+'**'+rounded.toFixed()+' '+label+'**';
}

function percentageAnswer(expr) {
  const change=expr.match(/^(?:the )?(?:percent(?:age)?|%) (?:change|increase|decrease) from (\d+(?:\.\d+)?) to (\d+(?:\.\d+)?)$/);
  const share=expr.match(/^what (?:percent(?:age)?|%) (?:is (\d+(?:\.\d+)?) of (\d+(?:\.\d+)?)|of (\d+(?:\.\d+)?) is (\d+(?:\.\d+)?))$/);
  if (change || share) {
    const base=new Amount(change?change[1]:share[2] ?? share[3]);
    if (base.isZero()) return null;
    const part=change?new Amount(change[2]).minus(base):new Amount(share[1] ?? share[4]);
    const result=part.abs().times(100).div(base);
    const rounded=result.toSignificantDigits(14);
    const direction=!change?'':part.isZero()?' (no change)':part.isNegative()?' decrease':' increase';
    return (rounded.eq(result)?'':'≈ ')+'**'+rounded.toFixed()+'%**'+direction;
  }
  const verb=expr.match(/^(increase|decrease|reduce) (\d+(?:\.\d+)?) by (\d+(?:\.\d+)?)%$/);
  const infix=expr.match(/^(\d+(?:\.\d+)?) (plus|minus|increased by|decreased by|reduced by) (\d+(?:\.\d+)?)%$/);
  const discount=expr.match(/^(\d+(?:\.\d+)?)% off (\d+(?:\.\d+)?)$/);
  if (!verb && !infix && !discount) return null;
  const base=new Amount(verb?.[2] ?? infix?.[1] ?? discount[2]);
  const rate=new Amount(verb?.[3] ?? infix?.[3] ?? discount[1]);
  const up=verb?.[1]==='increase' || ['plus','increased by'].includes(infix?.[2]);
  return '**'+base.times(new Amount(100).plus(up?rate:rate.neg())).div(100)+'**';
}

export function mathAnswer(text) {
  if (text.length>280) return null;
  const input=text.trim().replace(/[?!.\s]+$/, '').replace(/’/g,"'").replace(/\s+/g,' ')
    .replace(/^(?:please )?(?:calculate|compute|solve|convert|what is|what's|how much is) /i,'')
    .replace(/\s*=\s*$/, '').replace(/(?<=\d),(?=\d{3}(?:\D|$))/g,'');
  const conversion=convertUnits(input);
  if (conversion) return conversion;
  const expr=input.toLowerCase().replace(/(\d)\s*(?:percent\b|%)/g,'$1%');
  const percentage=percentageAnswer(expr);
  if (percentage) return percentage;
  const arithmetic=expr.replace(/ plus /g,' + ').replace(/ minus /g,' - ')
    .replace(/ (?:times|multiplied by) /g,' * ').replace(/ divided by /g,' / ');
  if (!/[+*×÷%^/]|[0-9)]\s*[-−]/.test(arithmetic) || /^\d{4}-\d{2}-\d{2}$/.test(arithmetic)) return null;
  const result=calculate(arithmetic);
  return result===null?null:'**'+result+'**';
}

export function calculationReport(input) {
  const lines=input.trim().split(/\r?\n/).filter(line=>line.trim());
  if (!lines.length) return 'Try \x60/calc 15% of 240\x60 or \x60/calc 24 GiB to GB\x60. Use one calculation per line.';
  if (lines.length>100) return 'Use up to 100 calculations per message.';
  return lines.map((line,i)=>(lines.length>1?(i+1)+'. ':'')+
    (mathAnswer(line) ?? 'Could not calculate this locally. Check the expression, units or zero divisor.')).join('\n\n');
}

export function localAnswer(text, target, now = new Date()) {
  const question = text.trim().toLowerCase().replace(/[?!.\s]+$/, '').replace(/’/g, "'");
  if (/^(?:what(?:'s| is) (?:the )?(?:current |local |today'?s )?(?:time|date|day)(?: today| now| right now)?|what (?:day|time|date) is it(?: today| now)?|what day is today|today'?s date|current time)$/.test(question)) {
    return new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeStyle: 'long' }).format(now);
  }
  if (/^(?:(?:what|which) (?:ai |llm |language )?model (?:are (?:you|u)|is this|am i (?:using|talking to))(?: (?:using|running|running on))?|what (?:are (?:you|u)|is jarvis) powered by|(?:are (?:you|u)|is (?:this|jarvis)) (?:powered by |running on |using )?(?:chatgpt|gpt[- ]?[\d.]+|muse(?: glimmer)?))$/.test(question)) {
    return 'Jarvis is using **' + target.label.replace(/[*_<>[\]\x60]/g, '') + '** locally via llama.cpp.';
  }
  return mathAnswer(text);
}
