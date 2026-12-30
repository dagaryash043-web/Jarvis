import { HttpError, cleanText } from './store.js';
import {timeZone,instantFor,possibleTimes,wallDate,parseWall} from './time-zones.js';
import { SUBAGENT_TOOL_NAMES } from './subagents.js';

export const repeats = ['once','hourly','daily','weekdays','weekly','monthly'];
const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const invalid = message => new HttpError(400,message);
const minute = 60000;
export const displayDate = (value,timeZone) => new Date(value).toLocaleString(undefined,{
  timeZone,
  year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'
});

// Anchor wall-clock recurrence to the chosen time, including after a missed run.
// Each invocation returns the first future slot, never a backlog of repeated work.
export function nextDue(spec, now) {
  const first = new Date(spec.when);
  if (+first > now) return +first;
  if (spec.repeat === 'once') return null;
  if (spec.repeat === 'hourly') return +first + (Math.floor((now-first)/3600000)+1)*3600000;
  const zone=spec.zone || timeZone();
  const anchor=wallDate(first,zone);
  const next=wallDate(now,zone);
  next.setUTCHours(anchor.getUTCHours(),anchor.getUTCMinutes(),anchor.getUTCSeconds(),anchor.getUTCMilliseconds());
  // Skip nonexistent slots. During a backward clock change the first
  // occurrence owns this date, even after a restart in the second hour.
  for(;;){
    if(spec.repeat==='monthly'){
      next.setUTCDate(1);
      const last=new Date(Date.UTC(next.getUTCFullYear(),next.getUTCMonth()+1,0)).getUTCDate();
      next.setUTCDate(Math.min(anchor.getUTCDate(),last));
    }
    const day=next.getUTCDay();
    if((spec.repeat!=='weekly' || day===anchor.getUTCDay()) &&
        (spec.repeat!=='weekdays' || ![0,6].includes(day))){
      const due=possibleTimes(next,zone)[0];
      if(due>now)return due;
    }
    if(spec.repeat==='monthly')next.setUTCMonth(next.getUTCMonth()+1,1);
    else next.setUTCDate(next.getUTCDate()+1);
  }
}

export function validateSchedule(input, settings, now=Date.now()) {
  const {kind,when,repeat='once'} = input || {};
  if (!['reminder','search','prompt','task'].includes(kind) || !repeats.includes(repeat)) throw invalid('Choose a schedule type and repeat interval.');
  const text = cleanText(input.text,'Task',{max:kind==='search'?500:kind==='task'?2000:4000});
  if (typeof when!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)?$/.test(when)) {
    throw invalid('Choose a date and time.');
  }
  const zone=timeZone(input.zone);
  const absolute=/(?:Z|[+-]\d\d:\d\d)$/.test(when);
  const wall=parseWall(when.replace(/(?:Z|[+-]\d\d:\d\d)$/,''));
  const first = new Date(absolute?when:instantFor(wall,zone));
  if (!Number.isFinite(+first) || +first<=now) throw invalid('Choose a time in the future.');
  if (repeat==='weekdays' && [0,6].includes(wallDate(first,zone).getUTCDay())) throw invalid('Choose a weekday for the first run.');
  const spec = {kind,text,when:first.toISOString(),repeat,zone};
  if (input.catchUp===false) spec.catchUp=false;
  if (kind==='task') {
    const tools=input.tools===undefined?['web_search','fetch_page','calculate','convert_time']:input.tools;
    if (!Array.isArray(tools) || tools.some(name=>!SUBAGENT_TOOL_NAMES.includes(name))) throw invalid('Choose read-only tools for a scheduled task.');
    spec.tools=[...new Set(tools)];
    const active=settings.activeModel, expected=input.expectedModel;
    if (expected && (active.type!==expected.type || active.id!==expected.id)) throw invalid('Model changed. Review your schedule again.');
  }
  if (kind==='prompt') {
    const model = settings.activeModel;
    if (!['gguf','agent'].includes(model.type)) throw invalid('Choose a local GGUF or Codex agent for scheduled prompts.');
    if (input.expectedModel && (model.type!==input.expectedModel.type || model.id!==input.expectedModel.id)) {
      throw invalid('Model changed. Review your schedule again.');
    }
    spec.model = model.type==='agent' ? {type:'agent'} : {type:'gguf',id:model.id};
  }
  return spec;
}

// Explicit local requests work without a model connection, including in Assistant mode.
export function scheduleRequest(raw,now=Date.now()) {
  const text=raw.trim().replace(/^(?:(?:can|could|will|would) (?:you|u) )?(?:please )?/i,'');
  if (/^(?:list|show)(?: me)?(?: my)? (?:schedules|scheduled tasks|reminders|automations)[.?!]*$/i.test(text)) {
    return {name:'list_schedules',args:/reminders[.?!]*$/i.test(text)?{kind:'reminder'}:{}};
  }
  const match=text.match(/^(remind me|set (?:a )?reminder|schedule (?:a )?(?:web )?search|schedule (?:a |an )?(?:prompt|task))\s+(.+)$/is);
  if (!match) return null;
  const kind=/search/i.test(match[1])?'search':/task|prompt/i.test(match[1])?'prompt':'reminder';
  const guidance = {reply:'Please specify the time and task. Try “Remind me in 10 minutes to stretch” or open /schedules to choose a date.'};
  let body=match[2].trim().replace(/^for\s+(?=tomorrow|today|every|at |in )/i,'');
  let when,zone,repeat='once';
  const relative=body.match(/(?:^|\s)in (\d{1,5})\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/i);
  const calendar='every (?:day|weekday|week|'+weekdays.join('|')+')|daily|weekly|weekdays|today|tomorrow|(?:on )?(?:\\d{4}-\\d\\d-\\d\\d|'+weekdays.join('|')+')';
  const at=String.raw`(\d{1,2})(?::(\d{2}))?(?:\s*(am|pm))?\b`;
  // Keep both “tomorrow at 9 am” and “at 9 am tomorrow” in the time match.
  const clock=body.match(new RegExp('(?:^|\\s)(?:('+calendar+')\\s+(?:at\\s+)?|at\\s+)'+at+'(?:\\s+('+calendar+')\\b)?','i'));
  const hourly=body.match(/(?:^|\s)(?:hourly|every hour)\b/i);
  // "Remind me about our earlier decision" asks for recall. Keep scheduling
  // when an actual time, interval or calendar day accompanies the request.
  if (/^remind me$/i.test(match[1]) && /^(?:about|what|how|of|which|why)\b/i.test(body) &&
      !relative && !clock && !hourly && !new RegExp('\\b(?:'+calendar+'|tonight|later|next|soon)\\b','i').test(body)) return null;
  if ([relative,clock,hourly].filter(Boolean).length!==1) return guidance;
  const time=relative||clock||hourly;
  if (relative) {
    const count=Number(relative[1]);
    if (!count) return guidance;
    const factor={s:1000,m:minute,h:60*minute,d:1440*minute}[relative[2][0].toLowerCase()];
    when=new Date(now+count*factor);
  } else if (hourly) {
    repeat='hourly';
    when=new Date(now+60*minute);
  } else {
    let hour=Number(clock[2]);
    const mins=Number(clock[3]||0);
    if (mins>59 || hour>23 || (clock[4] && (!hour || hour>12))) return guidance;
    if (clock[4]) hour=hour%12+(/pm/i.test(clock[4])?12:0);
    if (clock[1] && clock[5]) return guidance;
    let date=(clock[1]||clock[5]||'').toLowerCase().replace(/^on /,'');
    const suffix=body.slice(clock.index+clock[0].length);
    if(/^:\d/.test(suffix))return guidance;
    const location=/^\s+(?:in\s+)?([^,;:\n]+?)(?=\s+(?:to|for|tomorrow|today|every|daily|weekly|weekdays|on)\b|[,;:]|$)/i.exec(suffix);
    if(location && !/^\s+(?:to|for)\b/i.test(suffix)){
      const name=location[1].replace(/[.!?]+$/,'');
      try{zone=timeZone(name.replace(/ time$/i,''))}
      catch(error){
        if(/^\s+in /i.test(suffix) || /\btime$|\//i.test(name) || /^[A-Z]{2,5}$/.test(name) ||
            /\s+(?:to|for)\s/i.test(suffix) || /^(?:ist|pst|est|cst|cet|edt|pdt|cdt|mst|bst|gmt|utc)\b/i.test(name))
          return {reply:error.message};
      }
    }
    if(zone){
      clock[0]+=location[0];
      const after=body.slice(clock.index+clock[0].length).match(new RegExp('^\\s+('+calendar+')\\b','i'));
      if(after){
        if(date)return guidance;
        date=after[1].toLowerCase().replace(/^on /,'');
        clock[0]+=after[0];
      }
    }
    const day=weekdays.indexOf(date.replace(/^every /,''));
    if (day>=0 && date.startsWith('every ') || date==='every week' || date==='weekly') repeat='weekly';
    if (['daily','every day'].includes(date)) repeat='daily';
    if (['weekdays','every weekday'].includes(date)) repeat='weekdays';
    try{
      const place=zone||timeZone();
      const today=wallDate(now,place);
      const exact=/^\d/.test(date);
      const wall=exact?parseWall(date+'T00:00'):new Date(today);
      wall.setUTCHours(hour,mins,0,0);
      if((date==='today' || exact) && +wall<=+today)return guidance;
      if(date==='tomorrow' || +wall<=+today)wall.setUTCDate(wall.getUTCDate()+1);
      while((day>=0 && wall.getUTCDay()!==day) || (repeat==='weekdays' && [6,0].includes(wall.getUTCDay())))
        wall.setUTCDate(wall.getUTCDate()+1);
      when=new Date(instantFor(wall,place));
    }catch(error){return {reply:error.message}}
  }
  body=(body.slice(0,time.index)+' '+body.slice(time.index+time[0].length)).trim()
    .replace(/^[,:\s-]*(?:(?:to|for)\s+)?/i,'').replace(/[.,;!\s]+$/,'').trim();
  if (!body || /\b(?:every|tomorrow|daily|weekly|weekdays|today)\b|\b(?:at \d|on \d{4}-)/i.test(body)) return guidance;
  return {name:'create_schedule',args:{kind,text:body,when:when.toISOString(),repeat,...(zone && {zone})}};
}
