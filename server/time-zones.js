import {HttpError} from './store.js';

const invalid=message=>new HttpError(400,message);
const fold=text=>text.toLowerCase().replaceAll('_',' ').trim();
const places=new Map();
for(const zone of Intl.supportedValuesOf('timeZone')){
  const city=fold(zone.split('/').at(-1));
  places.set(city,places.has(city)?null:zone);
}
for(const city of ['india','delhi','new delhi','bangalore','bengaluru','mumbai','hyderabad','kolkata','pune','chennai'])
  places.set(city,'Asia/Kolkata');
for(const [city,zone] of Object.entries({
  nyc:'America/New_York','new york city':'America/New_York','san francisco':'America/Los_Angeles',
  seattle:'America/Los_Angeles',boston:'America/New_York',uk:'Europe/London',japan:'Asia/Tokyo',
  'abu dhabi':'Asia/Dubai',singapore:'Asia/Singapore',beijing:'Asia/Shanghai'
}))places.set(city,zone);

export function timeZone(value='local'){
  if(typeof value!=='string' || value.length>80)throw invalid('Choose a valid time zone.');
  const raw=fold(value);
  const name=raw==='my time'?raw:raw.replace(/ time$/,'');
  if(['local','my time','here'].includes(name))return Intl.DateTimeFormat().resolvedOptions().timeZone;
  if(['utc','gmt','z'].includes(name))return 'UTC';
  if(name==='kathmandu')return 'Asia/Kathmandu';
  if(places.get(name))return places.get(name);
  if(name.includes('/')){
    try{
      const zone=new Intl.DateTimeFormat('en',{timeZone:name.replaceAll(' ','_')}).resolvedOptions().timeZone;
      return zone==='Asia/Calcutta'?'Asia/Kolkata':zone;
    }catch{}
  }
  throw invalid('Choose a city or a region such as Asia/Kolkata or America/New_York. Abbreviations like IST and CST can mean several places.');
}

const formatters=new Map();
// UTC getters on the returned Date represent the civil fields of this zone.
// It is a calendar value, not the instant that should be scheduled.
export function wallDate(instant,zone){
  if(!formatters.has(zone))formatters.set(zone,new Intl.DateTimeFormat('en-GB',{
    timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
  }));
  const values={};
  for(const {type,value} of formatters.get(zone).formatToParts(instant))if(type!=='literal')values[type]=Number(value);
  return new Date(Date.UTC(values.year,values.month-1,values.day,values.hour,values.minute,values.second,new Date(instant).getUTCMilliseconds()));
}

// Sample offsets on both sides of a transition, then round-trip candidates.
// A skipped wall time has zero answers. A repeated time has two.
export function possibleTimes(wall,zone){
  const target=+wall;
  const offsets=new Set();
  for(const at of [target-36*3600000,target,target+36*3600000])
    offsets.add(+wallDate(at,zone)-at);
  return Array.from(offsets,offset=>target-offset).filter(at=>+wallDate(at,zone)===target).sort((a,b)=>a-b);
}

export function instantFor(wall,zone){
  const times=possibleTimes(wall,zone);
  if(!times.length)throw invalid('That local time does not exist because the clocks change. Choose another time.');
  if(times.length>1)throw invalid('That local time happens twice when the clocks change. Choose a different time or specify the instant in UTC.');
  return times[0];
}

export function parseWall(value){
  if(typeof value!=='string' || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(value))
    throw invalid('Choose a date and time in YYYY-MM-DDTHH:mm format.');
  const wall=new Date(value+'Z');
  if(!Number.isFinite(+wall) || !wall.toISOString().startsWith(value))
    throw invalid('Choose a valid calendar date and time.');
  return wall;
}

export function displayTime(at,zone){
  const text=new Intl.DateTimeFormat('en-US',{timeZone:zone,weekday:'short',year:'numeric',month:'short',day:'numeric',
    hour:'numeric',minute:'2-digit',timeZoneName:'longOffset'}).format(at);
  return text.replace('GMT','UTC')+' · '+zone;
}
