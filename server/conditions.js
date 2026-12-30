import {HttpError} from './store.js';

const command=/^\/(weather|aqi)(?:\s|$)/i;
const follow=/^(?:and |what about |how about )?(?:today|tomorrow|this week|next 7 days|(?:in )?(?:fahrenheit|celsius)|(?:the )?(?:aqi|air quality|weather) there)[?!.]*$/i;
const validCity=value=>typeof value==='string' && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'’\-]{0,79}$/u.test(value)
  && value.split(/\s+/).length<=7 && !/\b(?:without|offline|password|token|secret|address|private|email|ignore|instead|never|don't|do not|search|calculate|explain|write|send|open|and|yesterday)\b/i.test(value);
const safeLabel=value=>typeof value==='string' && /^[\p{L}\p{N}\p{M} .,'’()–\-]{1,96}$/u.test(value);
const savedLocation=value=>value && Number.isSafeInteger(value.id) && value.id>0 && safeLabel(value.label);
const cityPrompt='Enter a city or postal code below. You can add a region or country, such as Paris, France.';
const unsupported='Use a city or postal code. Try /weather Mumbai tomorrow or /aqi Delhi.';

export function conditionsCandidate(message){
  const text=message.trim();
  return command.test(text)||follow.test(text)||/^(?:what about|how about|and in) /i.test(text)||
    /\b(?:weather|temperature|aqi|air quality|forecast)\b/i.test(text);
}

export function conditionsRequest(message,previous,ref){
  const raw=message.trim();
  const explicit=command.exec(raw);
  const prior=previous?.role==='assistant' && previous.privateTo==='local-command' && !previous.stopped &&
    previous.artifacts?.find(a=>a.conditions)?.conditions;
  let location=null;
  if(ref!==undefined){
    const option=Number.isInteger(ref.index)?prior?.options?.[ref.index]:prior?.location;
    if(!explicit || !savedLocation(option) || ref.index!==undefined && !Number.isInteger(ref.index))
      throw new HttpError(409,'Select a saved weather location in this chat.');
    location=option;
  }
  let text=raw.replace(/[?!.]+$/,'').trim();
  if(!explicit && (text.length>160 || /\n/.test(text) || /^(?:what(?: is| are|['’]s) (?:an? )?(?:weather|air quality|temperature|aqi)|(?:what|how) (?:does|do) .*)$/i.test(text)))return null;
  let kind,city='',days='today',fahrenheit=false;
  if(explicit){
    kind=explicit[1].toLowerCase();
    city=text.slice(explicit[0].length).trim();
  }else if(savedLocation(prior?.location) && follow.test(text)){
    location=prior.location;
    kind=/aqi|air quality/i.test(text)?'aqi':'weather';
    if(/(?:celsius|fahrenheit)$/i.test(text))days=prior.days;
    fahrenheit=prior.fahrenheit;
    city=text.replace(/^(?:and |what about |how about )/i,'').replace(/^(?:the )?(?:aqi|weather|air quality) there$/i,'');
  }else{
    const another=savedLocation(prior?.location) && text.match(/^(?:what about |how about |and )(in )?(.+)$/i);
    if(another && validCity(another[2]) && (another[1] || another[2].split(/\s+/).every(s=>/^[\p{Lu}\d]/u.test(s))) &&
      !/\b(?:that|it|your|my|you|me|the|this|cost|price|news|why|how|weather|aqi|air quality)\b/i.test(another[2])){
      kind=prior.kind;days=prior.days;fahrenheit=prior.fahrenheit;
      city=another[2];
      // A capitalized subject might be a person or a project. Keep it local
      // until the user explicitly chooses to use it as a place.
      if(!another[1])return {kind,days,fahrenheit,city,needsCity:true,
        reply:'Did you mean '+(kind==='aqi'?'air quality':'the weather')+' in '+city+'? Check the place below before looking it up.'};
    }else{
      const match=text.match(/^(?:(?:please )?(?:what(?:['’]s| is)|how(?:['’]s| is)|show me|tell me|give me|check) )?(?:the )?(?:(current|today['’]?s|tomorrow['’]?s|weekly|7[ -]day) )?(weather(?: forecast)?|forecast|temperature|air quality(?: index)?|aqi)(?: like)?(?: (?:in |for |at |of )?(.+))?$/i);
      if(!match)return null;
      kind=/^a/i.test(match[2])?'aqi':'weather';
      city=match[3]||'';
      if(/tomorrow/i.test(match[1]))days='tomorrow';
      if(/weekly|7[ -]day/i.test(match[1]))days='week';
      if(/^(?:forecast|temperature)$/i.test(match[2]) && !city)return null;
      if(/^(?:is|was|will|can|should|does|are|app|data|model|models)\b/i.test(city) ||
         /\b(?:meaning|mean|means|defined|definition|stand for|calculated|work|difference|sensor|conversion|convert|gpu|cpu|weather app|api|code|report on)\b/i.test(city))return null;
    }
  }
  city=city.replace(/^(today|tomorrow|this week|next 7 days|7 days) (?:in|for) (.+)$/i,'$2 $1');
  if(/\bnext week\b/i.test(city))return {reply:'I can check seven days starting today. Try /weather London 7 days.'};
  for(let n=0;n<3;n++){
    const suffix=city.match(/(?:^|\s+)(today|tomorrow|(?:for )?(?:this week|next 7 days|7 days)|right now|now|(?:in )?(?:fahrenheit|celsius|°[fc]))$/i);
    if(!suffix)break;
    const value=suffix[1].toLowerCase();
    if(/fahrenheit|celsius|°[fc]/.test(value))fahrenheit=/fahrenheit|°f/.test(value);
    else days=value==='tomorrow'?'tomorrow':/week|7 days/.test(value)?'week':'today';
    city=city.slice(0,suffix.index).trim();
  }
  city=city.replace(/^(?:in|for)\s+/i,'');
  if(/^(?:here|near me|my (?:city|location|area)|outside|local)$/i.test(city))city='';
  if(kind==='aqi' && days!=='today')return {reply:'I can check current air quality. Use /aqi followed by the city.'};
  if(location && city)throw new HttpError(400,'Choose a saved location or type a new one.');
  if(!location && !city)return {kind,days,fahrenheit,reply:cityPrompt,needsCity:true};
  if(!location && !validCity(city))return {reply:unsupported};
  return {kind,days,fahrenheit,city,location};
}

const geo='https://geocoding-api.open-meteo.com/v1/';
const forecast='https://api.open-meteo.com/v1/forecast';
const air='https://air-quality-api.open-meteo.com/v1/air-quality';
const unavailable=()=>new HttpError(502,'Open-Meteo did not return a usable, current reading. Try again later.');
async function get(endpoint,params,fetchImpl,signal){
  const url=new URL(endpoint);
  url.search=new URLSearchParams(params).toString();
  signal.throwIfAborted();
  const response=await fetchImpl(url,{redirect:'error',signal,credentials:'omit'});
  if(!response.ok)throw new HttpError(502,'Open-Meteo returned HTTP '+response.status+'. Try again later.');
  const chunks=[];
  let size=0;
  for await(const chunk of response.body||[]){
    if((size+=chunk.byteLength)>128*1024)throw unavailable();
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  return JSON.parse(Buffer.concat(chunks).toString());
}

function place(row){
  if(!row||!safeLabel(row.name)||!Number.isFinite(row.latitude)||!Number.isFinite(row.longitude)||
    Math.abs(row.latitude)>90||Math.abs(row.longitude)>180)return null;
  const label=[...new Set([row.name,row.admin1,row.country].filter(safeLabel))].join(', ');
  const location={id:row.id,label};
  if(!savedLocation(location))return null;
  return {location,latitude:row.latitude,longitude:row.longitude,population:Number(row.population)||0};
}

function localTime(data,now){
  const time=data?.current?.time,offset=data?.utc_offset_seconds;
  if(!Number.isSafeInteger(time)||!Number.isSafeInteger(offset)||Math.abs(offset)>50400||
    time*1000>now+5*60000||time*1000<now-90*60000)throw unavailable();
  const iso=ms=>new Date(ms+offset*1000).toISOString();
  const day=n=>iso(now+n*86400000).slice(0,10);
  return {label:iso(time*1000).slice(0,16).replace('T',' ')+' local time',day};
}

function condition(code){
  if(!Number.isInteger(code))return '';
  if(code>=0&&code<=3)return ['Clear','Mostly clear','Partly cloudy','Overcast'][code];
  if([45,48].includes(code))return 'Fog';
  if([51,53,55].includes(code))return 'Drizzle';
  if([56,57,66,67].includes(code))return 'Freezing precipitation';
  if([61,63,65].includes(code))return 'Rain';
  if([71,73,75,77,85,86].includes(code))return 'Snow';
  if([80,81,82].includes(code))return 'Showers';
  if([95,96,99].includes(code))return 'Thunderstorms';
  return '';
}
const valid=(v,lo,hi)=>Number.isFinite(v)&&v>=lo&&v<=hi;
function readings(data,request,now){
  const {label,day}=localTime(data,now);
  const values=data.current,units=data.current_units;
  if(request.kind==='aqi'){
    if(!valid(values.us_aqi,0,2000)||!/^(?:US AQI|USAQI|U\.S\. AQI)$/i.test(units?.us_aqi))throw unavailable();
    const lines=['**US AQI '+Math.round(values.us_aqi)+'** · '+label];
    if(valid(values.pm2_5,0,10000)&&/^[μµ]g\/m³$/.test(units.pm2_5))lines.push('PM2.5 · '+values.pm2_5+' µg/m³');
    lines.push('Modeled air quality from CAMS via Open-Meteo. Local station readings and other AQI scales can differ.');
    return lines.join('\n\n');
  }
  const temp=value=>{
    if(!valid(value,-110,75))throw unavailable();
    return +(request.fahrenheit?value*1.8+32:value).toFixed(1)+(request.fahrenheit?'°F':'°C');
  };
  const lines=[];
  if(request.days==='today'){
    if(units?.temperature_2m!=='°C')throw unavailable();
    const current=['**'+temp(values.temperature_2m)+'**',condition(values.weather_code)];
    if(valid(values.apparent_temperature,-110,75)&&units.apparent_temperature==='°C')current.push('Feels like '+temp(values.apparent_temperature));
    if(valid(values.relative_humidity_2m,0,100)&&units.relative_humidity_2m==='%')current.push('Humidity '+values.relative_humidity_2m+'%');
    if(valid(values.wind_speed_10m,0,500)&&units.wind_speed_10m==='km/h')current.push('Wind '+values.wind_speed_10m+' km/h');
    lines.push(current.filter(Boolean).join(' · '));
  }
  const daily=data.daily,du=data.daily_units;
  const start=request.days==='tomorrow'?1:0,count=request.days==='week'?7:1;
  if(du?.temperature_2m_min!=='°C'||du?.temperature_2m_max!=='°C')throw unavailable();
  for(let i=start;i<start+count;i++){
    const time=daily?.time?.[i];
    if(!Number.isSafeInteger(time)||time!==(Date.parse(day(i)+'T00:00:00Z')/1000-data.utc_offset_seconds))throw unavailable();
    const min=daily.temperature_2m_min?.[i],max=daily.temperature_2m_max?.[i];
    if(min>max)throw unavailable();
    const chance=daily.precipitation_probability_max?.[i];
    const fields=[day(i),condition(daily.weather_code?.[i]),temp(min)+' to '+temp(max)];
    if(valid(chance,0,100)&&du.precipitation_probability_max==='%')fields.push('Peak precipitation chance '+chance+'%');
    lines.push(fields.filter(Boolean).join(' · '));
  }
  lines.push('Open-Meteo model · '+label);
  return lines.join('\n\n');
}

export async function conditionsLookup(request,{signal,check,fetchImpl=fetch,now=Date.now}){
  const {kind,days,fahrenheit,city,location}=request;
  const abort=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  const sources=[{title:'GeoNames · Places',url:'https://www.geonames.org/'}];
  const result=(text,extra)=>({text,summary:kind==='aqi'?'Air quality':'Weather',sources,
    artifact:{conditions:{kind,days,fahrenheit,...extra}}});
  try{
    await check();
    const lookup=location?await get(geo+'get',{id:location.id},fetchImpl,abort):
      await get(geo+'search',{name:city,count:8,language:'en'},fetchImpl,abort);
    await check();
    const rows=(location?[lookup]:lookup?.results||[]).map(place).filter(Boolean);
    if(location && rows[0]?.location.id!==location.id)throw unavailable();
    if(!rows.length)return result('No matching location found. '+cityPrompt,{needsCity:true});
    const exact=rows.filter(p=>p.location.label.split(',')[0].toLowerCase()===city?.split(',')[0].toLowerCase());
    const matches=(exact.length?exact:rows).sort((a,b)=>b.population-a.population);
    const first=matches[0];
    if(matches.length>1 && (!first.population||first.population<5*matches[1].population)){
      return result('Which location did you mean?',{options:matches.map(p=>p.location)});
    }
    const aqi=kind==='aqi';
    const params={latitude:first.latitude,longitude:first.longitude,timezone:'auto',timeformat:'unixtime',
      current:aqi?'us_aqi,pm2_5':'temperature_2m,apparent_temperature,weather_code,relative_humidity_2m,wind_speed_10m'};
    if(!aqi)Object.assign(params,{forecast_days:days==='week'?7:2,
      daily:'weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max'});
    const data=await get(aqi?air:forecast,params,fetchImpl,abort);
    await check();
    const body=readings(data,request,now());
    sources.unshift({title:'Open-Meteo',url:aqi?'https://open-meteo.com/en/docs/air-quality-api':'https://open-meteo.com/en/docs'});
    if(aqi)sources.push({title:'CAMS ENSEMBLE',url:'https://atmosphere.copernicus.eu/'});
    return result('**'+first.location.label+'**\n\n'+body,{location:first.location});
  }catch(error){
    signal.throwIfAborted();
    if(error instanceof HttpError && error.status!==502)throw error;
    const text=error instanceof HttpError?error.message:'Could not reach Open-Meteo or read its response. Try again later.';
    return {failed:true,text,summary:'Weather lookup unavailable'};
  }
}
