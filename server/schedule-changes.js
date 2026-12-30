import {HttpError,cleanText} from './store.js';
import {displayDate,nextDue} from './schedule-dates.js';
import {instantFor,parseWall,wallDate} from './time-zones.js';

const invalid=message=>new HttpError(400,message);
const refresh='That schedule changed or is no longer available. Ask “Show my schedules” and choose again.';
const choose='Ask “Show my schedules”, then use the number shown, for example “Pause schedule 2”.';
const operations={pause:'Pause',resume:'Resume',move:'Change the scheduled time',delay:'Delay only the next run',skip:'Skip the next run',rename:'Change reminder text'};
export const updateScheduleTool={type:'function',function:{
  name:'update_schedule',
  description:'Only on explicit request. First call list_schedules in this turn. Use its number to update one existing task. Never guess the number. Move keeps the zone and recurrence. Delay and skip affect one upcoming run. Rename only applies to reminders.',
  parameters:{type:'object',properties:{
    number:{type:'integer',minimum:1,description:'Number from the most recent list_schedules result in this turn.'},
    operation:{type:'string',enum:Object.keys(operations)},
    when:{type:'string',description:'Move only. HH:mm on the next run date or YYYY-MM-DDTHH:mm in the existing time zone.'},
    minutes:{type:'integer',description:'Delay only. Minutes after the next scheduled time.'},
    text:{type:'string',description:'Rename only. New reminder text.'}
  },required:['number','operation']}
}};

export const scheduleRef=({id,kind,version,paused,due,running})=>({id,kind,version,paused:!!paused,complete:!due && !running});

// The number is an index in a saved receipt, never a new sort of the
// scheduler database. Unrelated turns and other chats have no selection.
export function scheduleChangeRequest(raw,previous){
  const text=raw.trim().replace(/^(?:(?:can|could|would|will) (?:you|u) )?(?:please )?/i,'').replace(/[.!?]+$/,'');
  const match=/^(pause|resume|unpause|move|reschedule|delay|postpone|skip|rename) (it|that|(?:this |that |the )?(?:reminder|schedule|(?:scheduled )?task)(?: #?\d+)?|#\d+|its next run|the next run)(?: (.+))?$/i.exec(text.replace(/^skip (?:the )?next run (?:of|for) /i,'skip '));
  if(!match)return null;
  const refs=previous?.role==='assistant' && previous.privateTo==='local-command' && !previous.stopped &&
    previous.artifacts?.find(a=>a.scheduleRefs)?.scheduleRefs;
  const subject=match[2],tail=match[3]||'';
  const number=Number(subject.match(/\d+$/)?.[0]??(refs?.length===1?1:0));
  if(!refs?.length)return /^(it|that|#\d+|(?:this |that |the )?task(?: #?\d+)?)$/i.test(subject)?null:{reply:choose};
  if(!refs[number-1] || /reminder/i.test(subject) && refs[number-1].kind!=='reminder')
    return {reply:'Which task from the list above? Include its number, for example “Pause schedule 1”.',refs};
  const verb=match[1].toLowerCase();
  const operation=({unpause:'resume',postpone:'delay',reschedule:'move'})[verb]||verb;
  const args={number,operation};
  if(operation==='move'){
    const when=/^(?:to|for) (.+)$/i.exec(tail)?.[1];
    if(!when)return {reply:'Choose a time, for example “Move it to 4 pm” or “Move it to tomorrow at 9 am”.'};
    args.when=when;
  }else if(operation==='delay'){
    const length=/^(?:by |for )?(\d{1,5})\s*(min(?:ute)?s?|hours?|hrs?)$/i.exec(tail);
    if(!length)return {reply:'Give a delay, for example “Delay it by 30 minutes”.'};
    args.minutes=Number(length[1])*(/^h/i.test(length[2])?60:1);
  }else if(operation==='rename'){
    const label=/^to ["“](.+)["”]$/i.exec(tail);
    if(!label)return {reply:'Put the new reminder in quotes, for example “Rename reminder 1 to "Call Alex"”.'};
    args.text=label[1];
  }else if(tail)return null;
  return {name:'update_schedule',args,refs};
}

function movedTime(task,when,now){
  if(typeof when!=='string' || when.length>100)throw invalid('Choose a time for the next run.');
  const value=when.trim();
  const match=/^(?:(today|tomorrow|\d{4}-\d\d-\d\d)(?: at |T| ))?(\d{1,2})(?::(\d\d))?\s*(am|pm)?(?: (?:on )?(today|tomorrow|\d{4}-\d\d-\d\d))?$/i.exec(value);
  if(!match || match[1] && match[5])throw invalid('Use a time in the existing time zone, such as 4 pm or 2027-07-12T16:00.');
  let hour=Number(match[2]);
  const minute=Number(match[3]||0);
  if(hour>23 || minute>59 || match[4] && (!hour || hour>12))throw invalid('Choose a valid time.');
  if(match[4])hour=hour%12+(/pm/i.test(match[4])?12:0);
  const date=(match[1]||match[5]||'').toLowerCase();
  const wall=/^\d/.test(date)?parseWall(date+'T00:00'):wallDate(date?now:task.due,task.zone);
  if(date==='tomorrow')wall.setUTCDate(wall.getUTCDate()+1);
  wall.setUTCHours(hour,minute,0,0);
  if(task.repeat==='weekdays' && [0,6].includes(wall.getUTCDay()))throw invalid('Choose a weekday for this schedule.');
  const due=instantFor(wall,task.zone);
  if(due<=now)throw invalid('That time has passed in '+task.zone+'. Include a future date.');
  // A monthly task on the 31st may currently be waiting for February 28.
  // Changing only its hour must not move all subsequent runs to the 28th.
  let anchor=due;
  if(task.repeat==='monthly' && !date){
    const original=wallDate(new Date(task.when),task.zone);
    if(original.getUTCDate()>wall.getUTCDate()){
      original.setUTCHours(hour,minute,0,0);
      anchor=instantFor(original,task.zone);
    }
  }
  return {due,when:new Date(anchor).toISOString()};
}

export async function changePlan(manager,refs,args){
  const {number,operation}=args;
  if(!Number.isSafeInteger(number) || number<1 || !refs?.[number-1])throw invalid(choose);
  if(typeof operation!=='string' || !Object.hasOwn(operations,operation))throw invalid('Choose a supported schedule change.');
  const ref=refs[number-1];
  const task=manager.get(ref.id);
  if(task.version!==ref.version || task.kind!==ref.kind)throw invalid(refresh);
  if(task.running || !task.due)throw invalid('This task is running or complete. Open Schedules to review it.');
  const now=manager.clock();
  let {due,paused,when,text}=task;
  if(operation==='pause'){
    if(paused)throw invalid('This schedule is already paused.');
    paused=true;
  }else if(operation==='resume'){
    if(!paused)throw invalid('This schedule is already active.');
    due=due>now?due:nextDue(task,now);
    if(!due)throw invalid('The time has passed. Move the reminder to a future date first.');
    paused=false;
  }else if(operation==='rename'){
    if(task.kind!=='reminder')throw invalid('Only reminder text can be changed in chat. Edit prompts and searches in Schedules.');
    text=cleanText(args.text,'Reminder',{max:4000});
  }else if(operation==='move'){
    ({due,when}=movedTime(task,args.when,now));
  }else{
    if(paused || due<=now)throw invalid('Choose an active task with a future run.');
    const next=nextDue(task,due);
    if(operation==='skip'){
      if(!next)throw invalid('This task has no later run. Pause it instead.');
      due=next;
    }else{
      if(!Number.isSafeInteger(args.minutes) || args.minutes<1 || args.minutes>525600)
        throw invalid('Choose a positive delay of up to 365 days.');
      due+=args.minutes*60000;
      if(next && due>=next)throw invalid('The delay would overlap the following run. Use a shorter delay or skip the next run.');
    }
  }
  const spec={text,when,zone:task.zone,kind:task.kind,repeat:task.repeat,...(task.model && {model:task.model}),
    ...(task.route && {route:task.route,tools:task.tools}),...(task.deliver && {deliver:task.deliver}),...(task.catchUp===false && {catchUp:false})};
  if(!paused)await manager.validateAccess(spec);
  const display={action:operations[operation],number,task:task.kind,text:task.text,
    ...(text!==task.text && {new_text:text}),time_zone:task.zone,repeat:task.repeat,
    previous_time:displayDate(task.due,task.zone),new_status:paused?'Paused':'Active'};
  if(operation!=='pause'){
    display.scheduled_time=displayDate(due,task.zone);
    display.on_this_computer=displayDate(due);
  }
  if(!paused && task.kind!=='reminder'){
    const {access,model}=await manager.describe(spec,'Run once now');
    Object.assign(display,{access,model});
  }
  return {display,async run(signal){
    if(!paused)await manager.validateAccess(spec);
    signal?.throwIfAborted();
    if(!paused && due<=manager.clock())throw invalid('The reviewed time has passed. Review the schedule again.');
    if(!manager.commitChange(ref,spec,due,paused))throw invalid(refresh);
    const summary=display.new_status+' · '+displayDate(due,task.zone)+' · '+task.zone+' · '+task.repeat;
    return {summary,text:summary+'\n'+text,refs:[{...ref,paused,version:ref.version+1}]};
  }};
}
