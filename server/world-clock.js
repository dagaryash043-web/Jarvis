import {HttpError} from './store.js';
import {timeZone,displayTime,wallDate,parseWall,instantFor} from './time-zones.js';

const guide='Try “/time Tokyo”, “/time London, Delhi, New York” or “/time 9 am London to Delhi tomorrow”. Use YYYY-MM-DD for an exact date.';
const clock=/^(\d{1,2})(?::(\d\d))?\s*(am|pm)?(?:\s+|$)/i;
const conversion=/^(?:convert |what(?: time)?(?: is|'s) )?\d{1,2}(?::\d\d)?\s*(?:am|pm)?\s+.+\s+(?:to|in)\s+.+$/i;
const current=/^(?:(?:what(?:'s| is) (?:the )?(?:current |local )?(?:date|time|day)|what (?:time|day|date) is it|time|current time)(?: right now| now)? (?:in|at) )(.+)$/i;
const follow=/^(?:(?:what|how) about(?: in| on)?|and (?:in|for|on)|what time (?:is|would) that (?:be )?in)\s+(.+)$/i;
const then=/^(?:please )?remind me (?:then|at that time)(?: to (.+))?$/i;
const tidy=value=>value.trim().replace(/[.?!]+$/,'').replace(/’/g,"'").replace(/\s+/g,' ');
const dateEnd=/\s+(?:on )?(today|tomorrow|yesterday|\d{4}-\d\d-\d\d)$/i;
const places=text=>text.split(/\s*(?:,|\band\b)\s*/i).map(place=>timeZone(place));

function report(at,zones,fixed=false){
  const unique=[...new Set(zones)];
  if(!unique.length || unique.length>8)throw new HttpError(400,'Compare up to eight time zones at once.');
  const content=unique.map(zone=>displayTime(at,zone)).join('\n\n');
  return {content,slot:{at,zones:unique,zone:unique[0],fixed}};
}

function dateAt(day,now,source,hour,minute){
  const wall=day && /^\d/.test(day)?parseWall(day+'T00:00'):wallDate(now,source);
  if(day==='tomorrow' || day==='yesterday')wall.setUTCDate(wall.getUTCDate()+(day==='tomorrow'?1:-1));
  wall.setUTCHours(hour,minute,0,0);
  return instantFor(wall,source);
}

function convert(raw,now){
  let text=raw.replace(/^(?:convert|what(?: time)?(?: is|'s))\s+/i,'');
  const date=dateEnd.exec(text);
  if(date)text=text.slice(0,date.index);
  const match=clock.exec(text);
  if(!match)throw new HttpError(400,guide);
  let hour=Number(match[1]);
  const minute=Number(match[2]||0);
  if(hour>23 || minute>59 || match[3] && (!hour || hour>12))throw new HttpError(400,'Choose a valid time, for example 9:30 am or 21:30.');
  if(match[3])hour=hour%12+(/pm/i.test(match[3])?12:0);
  let rest=text.slice(match[0].length);
  const leadingDate=/^(?:on )?(today|tomorrow|yesterday|\d{4}-\d\d-\d\d) /i.exec(rest);
  if(leadingDate && date)throw new HttpError(400,guide);
  rest=rest.slice(leadingDate?.[0].length||0).replace(/^in /i,'');
  const pair=/^(.+?)\s+(?:to|in)\s+(.+)$/i.exec(rest);
  const source=timeZone(pair?pair[1]:rest||'local');
  const destinations=pair?places(pair[2]):[timeZone()];
  const day=(date||leadingDate)?.[1].toLowerCase();
  return report(dateAt(day,now,source,hour,minute),[source,...destinations],true);
}

export function timeFollowup(raw){
  const text=tidy(raw);
  return follow.test(text) || then.test(text);
}

// Resolve the time from the preceding saved reply, never from an instant
// supplied by the client. "Remind me then" still uses schedule approvals.
export function clockRequest(raw,previous,now=Date.now()){
  const text=tidy(raw);
  const explicit=/^\/time(?: |$)/i.test(text);
  const prior=previous?.role==='assistant' && previous.privateTo==='local-command' && !previous.stopped &&
    previous.artifacts?.find(item=>item.clock)?.clock;
  const reminder=then.exec(text);
  if(reminder){
    if(!prior?.fixed || !(prior.at>now) || !reminder[1])return {schedule:{reply:'Specify a future time and reminder, for example “Remind me tomorrow at 9 am in Tokyo to call”.'}};
    return {schedule:{name:'create_schedule',args:{kind:'reminder',repeat:'once',text:reminder[1],zone:prior.zone,when:new Date(prior.at).toISOString()}}};
  }
  if(text.length>500)return explicit?{content:guide}:null;
  const next=prior && follow.exec(text);
  const changeDate=next && /^(today|tomorrow|yesterday|\d{4}-\d\d-\d\d)$/i.test(next[1]);
  try{
    if(changeDate){
      if(!prior.fixed)return {content:'Which time should I convert? Try “/time 9 am London to Delhi tomorrow”.'};
      const wall=wallDate(prior.at,prior.zone);
      return report(dateAt(next[1].toLowerCase(),now,prior.zone,wall.getUTCHours(),wall.getUTCMinutes()),prior.zones,true);
    }
    if(next){
      const zones=places(next[1]);
      return report(prior.fixed?prior.at:now,zones,prior.fixed);
    }
    const question=explicit?text.slice(5).trim():text;
    const currentZones=current.exec(question)?.[1];
    if(currentZones)return report(now,places(currentZones.replace(/ (?:right now|now|today)$/i,'')));
    if(conversion.test(question) || explicit && clock.test(question))return convert(question,now);
    if(explicit)return report(now,places(question||'local'));
    return null;
  }catch(error){
    if(!(error instanceof HttpError))throw error;
    if(changeDate || next && /^what time /i.test(text))return {content:error.message};
    if(next || !explicit && !current.test(text) && !/^(?:convert |what(?: time)?(?: is|'s) )?\d{1,2}(?::\d\d|\s*(?:am|pm))\b/i.test(text))return null;
    return {content:error.message};
  }
}

export const clockTool={type:'function',function:{
  name:'convert_time',description:'Read current time or convert an exact local date and time to other time zones offline. No scheduling.',
  parameters:{type:'object',properties:{
    from:{type:'string',description:'Source IANA time zone or city, or local.'},
    when:{type:'string',description:'now or a local date and time in YYYY-MM-DDTHH:mm format.'},
    to:{type:'array',items:{type:'string'},description:'Up to seven destination cities or time zones. Use [] for just the source.'}
  },required:['from','when','to']}
}};

export function clockResult({from,when,to},now=Date.now()){
  if(!Array.isArray(to) || to.length>7 || typeof from!=='string')throw new HttpError(400,guide);
  const source=timeZone(from);
  const at=when==='now'?now:instantFor(parseWall(when),source);
  return {summary:'Checked time zones locally',text:report(at,[source,...to.map(value=>timeZone(value))]).content};
}
