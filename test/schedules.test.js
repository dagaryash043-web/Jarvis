import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { Schedules } from '../server/schedules.js';
import {changePlan,scheduleChangeRequest} from '../server/schedule-changes.js';
import { nextDue, scheduleRequest, validateSchedule } from '../server/schedule-dates.js';
import { startServer } from '../server/index.js';
import {clockRequest,clockResult} from '../server/world-clock.js';
import {executeTool,buildToolDefinitions} from '../server/tools.js';

const friday = +new Date(2026,0,30,12,0,0);
const later = ms=>new Date(friday+ms).toISOString();
const day = 86400000;
const reminder={kind:'reminder',text:'Move',when:later(60000),repeat:'once'};

test('world clock resolves city dates, midnight crossings and zone offsets locally',async()=>{
  const now=Date.parse('2026-12-28T23:45:00Z');
  const ask=text=>clockRequest(text,null,now);
  const reading=ask('/time London, Tokyo and Mumbai');
  assert.match(reading.content,/Dec 28, 2026, 11:45 PM/);
  assert.match(reading.content,/Dec 29, 2026, 8:45 AM/);
  assert.match(reading.content,/Dec 29, 2026, 5:15 AM UTC\+05:30/);
  assert.equal(ask('What time is it in New York?').slot.at,now);
  assert.equal(ask('Convert 9 am in Tokyo to London tomorrow').slot.at,Date.parse('2026-12-30T00:00Z'));
  assert.equal(ask("What's 9 am tomorrow in Tokyo time in London?").slot.at,Date.parse('2026-12-30T00:00Z'));
  assert.equal(ask('/time 9:15 am New York to London on 2026-07-01').slot.at,Date.parse('2026-07-01T13:15Z'));
  assert.match(ask('/time 9 AM CST to Delhi').content,/Abbreviations/);
  assert.match(ask('/time 02:30 America/New_York to UTC on 2026-03-08').content,/does not exist/);
  assert.match(ask('/time 01:30 America/New_York to UTC on 2026-11-01').content,/twice/);
  assert.equal(ask('What about Tokyo?'),null);
  assert.equal(ask('Convert 24 GiB to GB'),null);
  assert.equal(ask('Set a reminder at 9am in London to call'),null);
  assert.equal(ask('/ask What time is it in Tokyo?'),null);
  const args={from:'London',when:'2026-12-15T09:00',to:['Asia/Kolkata']};
  assert.ok(buildToolDefinitions({calculator:true}).some(t=>t.function.name==='convert_time'));
  assert.ok(!buildToolDefinitions({calculator:false}).some(t=>t.function.name==='convert_time'));
  assert.match((await executeTool('convert_time',args,{enabled:{calculator:true}})).text,/2:30 PM/);
  assert.throws(()=>clockResult({...args,when:'2026-02-29T09:00'}),/valid calendar/);
});

test('date follow-ups maintain the original wall time and recompute offsets across clock changes',()=>{
  const now=Date.parse('2026-03-07T12:00Z');
  const prior=content=>({role:'assistant',privateTo:'local-command',artifacts:[{clock:clockRequest(content,null,now).slot}]});
  const meeting=prior('/time 9 am New York to London');
  assert.equal(meeting.artifacts[0].clock.at,Date.parse('2026-03-07T14:00Z'));
  const next=clockRequest('What about tomorrow?',meeting,now);
  assert.equal(next.slot.at,Date.parse('2026-03-08T13:00Z'));
  assert.match(next.content,/9:00 AM [^\n]+New_York[\s\S]+1:00 PM [^\n]+London/);
  assert.match(clockRequest('What about on 2026-03-08?',prior('/time 2:30 am New York to London'),now).content,/does not exist/);
  assert.match(clockRequest('How about tomorrow?',prior('/time New York'),now).content,/Which time/);
  assert.equal(clockRequest('What about London?',{...meeting,stopped:true},now),null);
  assert.equal(clockRequest('What about the report?',meeting,now),null);
  assert.ok(clockRequest('Remind me then to call',meeting,now+day).schedule.reply);
});

test('named reminders keep the selected calendar and handle missing and repeated times',()=>{
  const now=Date.parse('2026-01-15T02:00:00Z');
  const ask=text=>scheduleRequest('Remind me '+text,now);
  const next=ask('tomorrow at 9am in New York to call');
  assert.deepEqual(next.args,{kind:'reminder',when:'2026-01-15T14:00:00.000Z',text:'call',repeat:'once',zone:'America/New_York'});
  assert.equal(ask('to call at 9 am in New York tomorrow').args.when,next.args.when);
  assert.equal(ask('on 2026-07-12 at 9am in New York to call').args.when,'2026-07-12T13:00:00.000Z');
  assert.equal(ask('every Monday at 9am in Tokyo to call').args.repeat,'weekly');
  assert.equal(ask('on Monday at 9am in Tokyo to call').args.repeat,'once');
  assert.match(ask('at 10am IST to call').reply,/Abbreviations/);
  assert.match(ask('on 2026-02-30 at 10am UTC to call').reply,/calendar/);
  const task=(when,repeat='daily',zone='America/New_York')=>validateSchedule({...reminder,when,repeat,zone},{},now);
  const due=(task,after)=>new Date(nextDue(task,Date.parse(after))).toISOString();
  const march=task('2026-03-07T09:00');
  assert.equal(march.when,'2026-03-07T14:00:00.000Z');
  assert.equal(due(march,march.when),'2026-03-08T13:00:00.000Z');
  assert.equal(due(task('2026-03-07T02:30'),'2026-03-07T09:00Z'),'2026-03-09T06:30:00.000Z');
  assert.equal(due(task('2026-10-31T01:30'),'2026-11-01T05:45Z'),'2026-11-02T06:30:00.000Z');
  assert.equal(due(task('2026-01-31T09:00','monthly','Asia/Tokyo'),'2026-02-04T09:00Z'),'2026-02-28T00:00:00.000Z');
  assert.equal(due(task('2026-03-06T09:00','weekdays'),'2026-03-07T18:45Z'),'2026-03-09T13:00:00.000Z');
  assert.throws(()=>task('2026-03-08T02:30'),/does not exist/);
  assert.throws(()=>task('2026-11-01T01:30'),/twice/);
  assert.throws(()=>task('2026-05-01T09:00','daily','Not/AZone'),/Choose a city/);
});

test('schedule parsing respects local time, AM/PM, missing details and missed slots',()=>{
  const ask=message=>scheduleRequest(message,friday);
  assert.equal(ask('Remind me in 10 minutes to stretch').args.when,later(600000));
  assert.equal(ask('Remind me to eat tomorrow at 12:30am').args.when,new Date(2026,0,31,0,30).toISOString());
  assert.equal(ask('Remind me at 3 pm to call').args.when,new Date(2026,0,30,15).toISOString());
  assert.equal(ask('Remind me every Monday at 9am to read').args.when,new Date(2026,1,2,9).toISOString());
  assert.deepEqual(ask('Remind me at 9 am every day to stretch'),ask('Remind me daily at 9 am to stretch'));
  assert.deepEqual(ask('Remind me to eat at 12:30am tomorrow'),ask('Remind me tomorrow at 12:30am to eat'));
  assert.ok(ask('Remind me today at 3 pm tomorrow to read').reply);
  assert.equal(ask('Schedule a web search every weekday at 9 am for weather').args.kind,'search');
  assert.equal(ask('Schedule a prompt in 1 hour to write a story').args.text,'write a story');
  assert.equal(ask('Show my reminders').name,'list_schedules');
  assert.equal(ask('Explain how to schedule a task'),null);
  assert.ok(ask('Remind me at 35:00 to stretch').reply);
  assert.ok(ask('Remind me to rest').reply);
  assert.equal(nextDue(reminder,friday+day),null);
  assert.equal(nextDue({...reminder,repeat:'weekdays'},friday+day),friday+3*day+60000);
  const monthly={when:new Date(2026,0,31,9).toISOString(),repeat:'monthly'};
  assert.equal(nextDue(monthly,+new Date(2026,1,2)),+new Date(2026,1,28,9));
  assert.equal(nextDue(monthly,+new Date(2026,2,2)),+new Date(2026,2,31,9));
  assert.throws(()=>validateSchedule({...reminder,when:later(-1)},{},friday),/future/);
  assert.throws(()=>validateSchedule({...reminder,repeat:'continuously'},{},friday),/interval/);
});

async function fixture(t) {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-tasks-'));
  const state={now:friday,mode:'ask',web:true,model:{type:'gguf',id:'local-a'}};
  const actions=[],alerts=[],managers=[];
  const store={dataDir,getRawSettings:async()=>({toolPolicy:state.mode,activeModel:state.model}),
    getEnabledToolMap:async()=>({schedules:true,'web-search':state.web})};
  const create=()=>{
    const scheduler=new Schedules({store,clock:()=>state.now,notify:n=>alerts.push(n),
      search:async query=>{actions.push(query);return [{title:'Example',url:'https://example.org'}]},
      localModels:{resolve:async()=>({name:'fixture.gguf'}),streamChat:async request=>{actions.push(request);request.onDelta('local answer')}},
      agent:async request=>{actions.push(request);request.onDelta('agent answer');return {model:'fixture-agent'}}});
    managers.push(scheduler);
    return scheduler;
  };
  t.after(async()=>{
    for(const scheduler of managers) if (!scheduler.closing) await scheduler.close();
    await fs.rm(dataDir,{force:true,recursive:true});
  });
  return {state,actions,alerts,create,tasks:create()};
}

async function tick(manager) {
  await manager.tick();
  await Promise.all([...manager.active.values()].map(entry=>entry.done));
}

test('schedule updates distinguish a delayed or skipped occurrence from a recurring time change',async t=>{
  const {state,tasks,alerts}=await fixture(t);
  const {id}=await tasks.save(await tasks.prepare({...reminder,repeat:'daily'}));
  const change=async args=>(await changePlan(tasks,tasks.listTool().refs,{number:1,...args})).run();
  const original=tasks.get(id);
  await change({operation:'delay',minutes:15});
  assert.equal(tasks.get(id).due,original.due+15*60000);
  assert.equal(tasks.get(id).when,original.when);
  await assert.rejects(change({operation:'delay',minutes:1440}),/overlap/);
  await change({operation:'pause'});
  await change({operation:'resume'});
  state.now=original.due+1;
  await tick(tasks);
  assert.equal(alerts.length,0);
  state.now=original.due+15*60000+1;
  await tick(tasks);
  assert.equal(alerts.length,1);
  assert.equal(tasks.get(id).due,original.due+day);
  await change({operation:'skip'});
  assert.equal(tasks.get(id).due,original.due+2*day);
  await change({operation:'move',when:'4 pm'});
  assert.equal(tasks.get(id).due,+new Date(2026,1,1,16));
  await change({operation:'rename',text:'Walk'});
  assert.equal(tasks.get(id).text,'Walk');
  assert.equal(tasks.results(id)[0].output.request,'Move');
  state.now=+new Date(2026,1,1,16,1);
  await tick(tasks);
  assert.equal(tasks.get(id).due,+new Date(2026,1,2,16));
  assert.equal(tasks.results(id)[0].output.request,'Walk');
  assert.equal(alerts.length,2);
});

test('a stale change cannot overwrite an edit, re-enable a paused task or delay a run after its time passed',async t=>{
  const {tasks,state}=await fixture(t);
  const {id}=await tasks.save(await tasks.prepare(reminder));
  const plan=args=>changePlan(tasks,tasks.listTool().refs,{number:1,...args});
  const move=await plan({operation:'move',when:'tomorrow at 10 am'});
  await (await plan({operation:'pause'})).run();
  await assert.rejects(move.run(),/changed/);
  await (await plan({operation:'move',when:'tomorrow at 11:30 am'})).run();
  assert.ok(tasks.get(id).paused);
  assert.equal(tasks.get(id).due,+new Date(2026,0,31,11,30));
  await (await plan({operation:'resume'})).run();
  await assert.rejects(plan({operation:'skip'}),/no later run/);
  const pending=await plan({operation:'move',when:'1 pm today'});
  state.now+=2*3600000;
  await assert.rejects(pending.run(),/time has passed/);
  assert.equal(tasks.get(id).due,+new Date(2026,0,31,11,30));
  await assert.rejects(plan({operation:'move',when:'noon and change the prompt'}),/existing time zone/);
  await assert.rejects(plan({operation:'delay',minutes:0}),/positive/);
  const aborted=await plan({operation:'pause'});
  await assert.rejects(aborted.run(AbortSignal.abort()),{name:'AbortError'});
  assert.equal(tasks.get(id).paused,false);
});

test('chat changes recheck web and model permissions and cannot rewrite a saved prompt or search',async t=>{
  const {tasks,state,actions}=await fixture(t);
  const plan=(id,operation)=>changePlan(tasks,[tasks.listTool().refs.find(r=>r.id===id)],{number:1,operation});
  const search=await tasks.save(await tasks.prepare({...reminder,kind:'search',text:'exact topic'}));
  await (await plan(search.id,'pause')).run();
  const restore=await plan(search.id,'resume');
  assert.match(restore.display.access,/search providers/);
  state.web=false;
  await assert.rejects(restore.run(),/Online Search/);
  assert.equal(tasks.get(search.id).paused,true);
  await assert.rejects(plan(search.id,'rename'),/Only reminder/);
  state.model={type:'agent'};
  const cloud=await tasks.save(await tasks.prepare({...reminder,kind:'prompt',text:'test'}));
  assert.equal(tasks.listTool('reminder').refs.length,0);
  await (await plan(cloud.id,'pause')).run();
  const activate=await plan(cloud.id,'resume');
  assert.match(activate.display.access,/cloud account usage/);
  state.model={type:'gguf',id:'other'};
  await assert.rejects(activate.run(),/model changed/);
  assert.equal(tasks.get(cloud.id).paused,true);
  await assert.rejects(plan(cloud.id,'rename'),/Only reminder/);
  assert.deepEqual(actions,[]);
});

test('follow-ups bind one explicit number and never convert other instructions into a task change',()=>{
  const previous={role:'assistant',privateTo:'local-command',artifacts:[{scheduleRefs:[{kind:'search'},{kind:'reminder'}]}]};
  const parse=text=>scheduleChangeRequest(text,previous);
  assert.equal(parse('Pause reminder 1').name,undefined);
  assert.deepEqual(parse('Skip the next run of schedule 1').args,{operation:'skip',number:1});
  assert.deepEqual(parse('Delay reminder #2 by 2 hours').args,{operation:'delay',number:2,minutes:120});
  assert.deepEqual(parse('Rename reminder 2 to "Call Sam"').args,{operation:'rename',number:2,text:'Call Sam'});
  assert.equal(parse('Pause it').name,undefined);
  assert.deepEqual(parse('Pause task 2').args,{number:2,operation:'pause'});
  assert.equal(scheduleChangeRequest('Pause task 2',null),null);
  assert.equal(parse('Please explain how to pause a reminder'),null);
  assert.equal(parse('Delete schedule 2'),null);
  assert.equal(parse('Pause reminder 2 and delete the rest'),null);
  assert.equal(scheduleChangeRequest('Pause schedule 2',{...previous,stopped:true}).name,undefined);
});

test('chat rescheduling keeps the original time zone and month-end anchor through restart',async t=>{
  const {tasks,create,state}=await fixture(t);
  state.now=Date.parse('2026-01-30T00:00:00Z');
  const {id}=await tasks.save(await tasks.prepare({...reminder,when:'2026-01-31T09:00',zone:'America/New_York',repeat:'monthly'}));
  state.now=Date.parse('2026-02-01T00:00:00Z');
  await tick(tasks);
  const change=await changePlan(tasks,tasks.listTool().refs,{number:1,operation:'move',when:'4 pm'});
  assert.equal(change.display.time_zone,'America/New_York');
  await change.run();
  await tasks.close();
  const manager=create();
  assert.equal(manager.get(id).due,Date.parse('2026-02-28T21:00Z'));
  state.now=Date.parse('2026-03-01T00:00Z');
  await tick(manager);
  assert.equal(manager.get(id).due,Date.parse('2026-03-31T20:00Z'));
});

test('schedules survive restart, claim only once, catch up once and keep results',async t=>{
  const {state,create,tasks,alerts}=await fixture(t);
  const {id}=await tasks.save(await tasks.prepare({...reminder,repeat:'daily'}));
  await tasks.close();
  const first=create(), second=create();
  state.now+=day*7+120000;
  await Promise.all([tick(first),tick(second)]);
  assert.equal(alerts.length,1);
  assert.equal(first.status().unread,1);
  assert.equal(first.results(id)[0].output.text,'Move');
  assert.equal(first.get(id).due,friday+8*day+60000);
  first.markRead(id,first.results(id)[0].id);
  assert.equal(second.status().unread,0);
  first.change(id,first.get(id).version,'pause');
  state.now+=day*3;
  await tick(second);
  assert.equal(alerts.length,1);
  first.change(id,first.get(id).version,'resume');
  assert.ok(second.get(id).due>state.now);
  const stale=first.get(id);
  second.change(id,stale.version,'remove');
  assert.throws(()=>first.launch(stale,true),/changed/);
  assert.equal(first.list().length,0);
});

test('scheduled prompts are pinned to the reviewed model and isolated from tools and history',async t=>{
  const {tasks,state,actions}=await fixture(t);
  const prompt={...reminder,kind:'prompt',text:'Only this request'};
  const local=await tasks.save(await tasks.prepare(prompt));
  state.now+=60001;
  await tick(tasks);
  assert.deepEqual(actions[0].messages,[{role:'user',content:prompt.text}]);
  assert.deepEqual(actions[0].tools,[]);
  assert.equal(tasks.results(local.id)[0].output.text,'local answer');
  assert.equal(tasks.get(local.id).due,null);
  const second=await tasks.save(await tasks.prepare({...prompt,when:later(130000)}));
  state.model={type:'agent'};
  const third=await tasks.save(await tasks.prepare({...prompt,when:later(120000)}));
  state.now+=70000;
  await tick(tasks);
  assert.equal(actions.length,2);
  assert.equal(actions[1].input.length,1);
  assert.deepEqual(actions[1].tools,[]);
  assert.equal(actions[1].input[0].text,prompt.text);
  assert.match(tasks.results(second.id)[0].output.text,/model changed/);
  assert.equal(tasks.results(third.id)[0].output.text,'agent answer');
});

test('scheduled search respects revocation and never makes unapproved network calls',async t=>{
  const {tasks,state,actions}=await fixture(t);
  const spec=await tasks.prepare({...reminder,kind:'search',text:'exact public query',repeat:'hourly'});
  const {id}=await tasks.save(spec);
  state.now+=60001;
  await tick(tasks);
  assert.deepEqual(actions,['exact public query']);
  state.web=false;
  state.now+=3600000;
  await tick(tasks);
  assert.ok(tasks.results(id)[0].failed);
  state.web=true;
  state.mode='off';
  state.now+=3600000;
  await tick(tasks);
  assert.deepEqual(actions,['exact public query']);
  await assert.rejects(tasks.save(spec),/Scheduled tasks/);
});

test('an in-flight prompt is cancelled on pause and stale completion cannot write a result',async t=>{
  const {tasks,state}=await fixture(t);
  const ready=Promise.withResolvers();
  tasks.models.streamChat=({signal})=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    ready.resolve();
  });
  const {id}=await tasks.save(await tasks.prepare({...reminder,kind:'prompt',repeat:'daily'}));
  state.now+=60001;
  await tasks.tick();
  await ready.promise;
  const entry=tasks.active.get(id);
  tasks.change(id,tasks.get(id).version,'pause');
  await entry.done;
  assert.ok(entry.controller.signal.aborted);
  assert.deepEqual(tasks.results(id),[]);
});

async function changeChat(t){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-change-chat-'));
  const now=Date.parse('2026-07-02T12:00Z');
  const server=await startServer({port:0,dataDir,schedules:{clock:()=>now},agent:async()=>{throw Error('Unexpected cloud request')}});
  t.after(async()=>{await server.close();await fs.rm(dataDir,{force:true,recursive:true})});
  const {url,store}=server;
  const chat=await store.createChat();
  const other=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  const routes=['/api/chat/'+chat.id,'/api/assistant-chats/'+other.id];
  const post=(route,body)=>fetch(url+route,{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(8000)});
  async function send(message,assistant=false,allow=()=>true){
    const approvals=[];
    const expectedModel=(await store.getRawSettings()).activeModel;
    const response=await post(routes[Number(assistant)]+'/stream',{message,expectedModel});
    let buffer='',answer,error;
    for await (const part of response.body.pipeThrough(new TextDecoderStream())){
      const lines=(buffer+part).split('\n');
      buffer=lines.pop();
      for (const line of lines.filter(l=>l.startsWith('data: '))){
        const e=JSON.parse(line.slice(6));
        if(e.type==='approval'){
          approvals.push(e.approval);
          const approved=await allow(e.approval);
          assert.ok((await post('/api/tool-approvals/'+e.approval.id,{approved})).ok);
        }
        if(e.type==='done')answer=e.message;
        if(e.type==='error')error=e.error;
      }
    }
    return {answer,error,approvals};
  }
  return {...server,send,chat};
}

test('schedule follow-ups stay local, bind to the displayed order, and reject concurrent or ambiguous changes',async t=>{
  const {store,schedules,send}=await changeChat(t);
  await store.updateSettings({activeModel:{type:'agent'}});
  const create=await send('Remind me every day at 9 am in New York to report');
  assert.equal(create.answer.privateTo,'local-command');
  const a=create.answer.artifacts[0].scheduleRefs[0].id;
  const other=await send('Remind me at 2 pm in London to call',true);
  const b=other.answer.artifacts[0].scheduleRefs[0].id;
  const moved=await send('Move it to 4 pm');
  assert.equal(moved.approvals[0].args.text,'report');
  assert.equal(moved.approvals[0].args.time_zone,'America/New_York');
  assert.equal(schedules.get(a).due,Date.parse('2026-07-02T20:00Z'));
  const denied=await send('Pause it',true,()=>false);
  assert.equal(denied.approvals[0].args.text,'call');
  assert.equal(schedules.get(b).paused,false);
  assert.equal(denied.answer.artifacts,undefined);
  const list=await send('Show my reminders',true);
  assert.deepEqual(list.answer.artifacts[0].scheduleRefs.map(r=>r.id),[b,a]);
  const ambiguous=await send('Pause it',true);
  assert.match(ambiguous.answer.content,/number/);
  assert.equal(ambiguous.approvals.length,0);
  const resolved=await send('Pause task 1',true,()=>false);
  assert.equal(resolved.approvals[0].args.text,'call');
  assert.equal(schedules.get(b).paused,false);
  await send('Show my schedules',true);
  const earlier=await schedules.save(await schedules.prepare({kind:'reminder',text:'inserted',when:'2026-07-02T12:01Z'}));
  const paused=await send('Pause schedule 2',true);
  assert.equal(paused.approvals[0].name,'update_schedule');
  assert.equal(schedules.get(a).paused,true);
  assert.equal(schedules.get(b).paused,false);
  assert.equal(schedules.get(earlier.id).paused,false);
  const stale=await send('Pause it');
  assert.match(stale.error,/changed/);
  assert.equal(stale.approvals.length,0);
  const resume=await send('Resume it',true);
  assert.equal(resume.approvals[0].args.new_status,'Active');
  const race=await send('Delay it by 10 minutes',true,async approval=>{
    assert.equal(approval.args.action,'Delay only the next run');
    const task=schedules.get(a);
    schedules.change(a,task.version,'pause');
    return true;
  });
  assert.match(race.error,/changed/);
  assert.equal(schedules.get(a).paused,true);
  assert.equal(schedules.get(a).due,Date.parse('2026-07-02T20:00Z'));
  await send('Show my schedules');
  const revoked=await send('Pause schedule 1',false,async()=>{
    await store.setToolEnabled('schedules',false);
    return true;
  });
  assert.match(revoked.error,/blocked|changed/i);
  assert.equal(schedules.get(earlier.id).paused,false);
});

test('model schedule changes require a list in this turn and approval for the exact task',async t=>{
  const {localModels,store,schedules,send}=await changeChat(t);
  const expectedModel={type:'gguf',id:'a'.repeat(16)};
  await store.updateSettings({activeModel:expectedModel});
  const {id}=await schedules.save(await schedules.prepare({kind:'reminder',text:'meeting',when:'2026-07-02T14:00Z'}));
  localModels.resolve=async id=>({name:'Muse test',id});
  let first=true;
  localModels.streamChat=async opts=>{
    const update=()=>opts.executeTool('update_schedule',{operation:'pause',number:1},'change');
    await assert.rejects(update(),/Show my schedules/);
    if(first){
      const list=await opts.executeTool('list_schedules',{},'list');
      assert.match(list.text,/1\. Reminder/);
      assert.ok(!JSON.stringify(list).includes(id));
      const result=await update();
      assert.match(result.text,/Paused/);
      first=false;
    }
    opts.onDelta('Checked');
  };
  const result=await send('Can you put the meeting reminder on hold?');
  assert.equal(result.answer?.content,'Checked',result.error);
  assert.deepEqual(result.approvals.map(a=>a.name),['list_schedules','update_schedule']);
  assert.equal(result.approvals[1].args.text,'meeting');
  assert.ok(schedules.get(id).paused);
  assert.equal((await send('Check again')).answer?.content,'Checked');
});

test('both chats convert a meeting offline, follow up across cities and confirm the exact reminder once',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-clock-chat-'));
  let now=Date.parse('2026-12-30T21:00:00Z'),calls=0;
  const {url,close,store,schedules}=await startServer({port:0,dataDir,schedules:{clock:()=>now},agent:async()=>{calls++;throw Error('Unexpected cloud call')}});
  t.after(async()=>{await close();await fs.rm(dataDir,{force:true,recursive:true})});
  const expectedModel={type:'agent'};
  await store.updateSettings({activeModel:expectedModel});
  const post=(path,body)=>fetch(url+path,{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(7000)});
  const chat=await store.createChat();
  const other=await store.createAssistantChat({assistantId:(await store.listAssistants())[0].id});
  const first='/api/chat/'+chat.id,second='/api/assistant-chats/'+other.id;
  async function ask(route,message,allow){
    const response=await post(route+'/stream',{message,expectedModel});
    let buffer='',answer,approval;
    for await(const part of response.body.pipeThrough(new TextDecoderStream())){
      const lines=(buffer+part).split('\n');
      buffer=lines.pop();
      for(const line of lines.filter(l=>l.startsWith('data: '))){
        const event=JSON.parse(line.slice(6));
        assert.notEqual(event.type,'error',event.error);
        if(event.type==='approval'){
          assert.equal(typeof allow,'boolean');
          approval=event.approval;
          assert.equal(approval.name,'create_schedule');
          assert.ok((await post('/api/tool-approvals/'+approval.id,{approved:allow})).ok);
        }
        if(event.type==='done')answer=event.message;
      }
    }
    assert.ok(answer);
    return {answer,approval};
  }
  const expected=Date.parse('2026-12-31T09:00Z');
  for(const [route,allow] of [[first,false],[second,true]]){
    const {answer}=await ask(route,'/time 9 am London to Delhi tomorrow');
    assert.equal(answer.privateTo,'local-command');
    assert.equal(answer.artifacts[0].clock.at,expected);
    if(route===first)assert.match((await ask(second,'Remind me then to call')).answer.content,/Specify a future time/);
    now+=40000;
    const follow=await ask(route,'What about Tokyo?');
    assert.equal(follow.answer.artifacts[0].clock.at,expected);
    assert.match(follow.answer.content,/6:00 PM/);
    const {approval}=await ask(route,'Remind me then to call',allow);
    assert.equal(approval.args.text,'call');
    assert.equal(approval.args.time_zone,'Asia/Tokyo');
    assert.equal(schedules.list().length,Number(allow));
  }
  assert.equal(schedules.list()[0].due,expected);
  now=expected+1000;
  await tick(schedules);
  await tick(schedules);
  assert.equal(schedules.status().unread,1);
  assert.equal(calls,0);
});

test('chat reminders work in both composers offline, require approval and fire only once',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-schedule-chat-'));
  let now=friday;
  const {url,close,store,schedules}=await startServer({port:0,dataDir,schedules:{clock:()=>now}});
  t.after(async()=>{await close();await fs.rm(dataDir,{force:true,recursive:true})});
  const post=(path,body)=>fetch(url+path,{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(7000)});
  const chat=await store.createChat();
  const profile=(await store.listAssistants())[0];
  const other=await store.createAssistantChat({assistantId:profile.id});
  for(const [route,allow] of [['/api/chat/'+chat.id,false],['/api/assistant-chats/'+other.id,true]]) {
    const response=await post(route+'/stream',{message:'Remind me in 2 minutes to stretch'});
    let input='',pending,final;
    for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
      const lines=(input+part).split('\n');
      input=lines.pop();
      for(const line of lines.filter(l=>l.startsWith('data: '))) {
        const e=JSON.parse(line.slice(6));
        if (e.type==='approval') {
          pending=e.approval;
          assert.equal(pending.name,'create_schedule');
          assert.equal(pending.args.text,'stretch');
          assert.equal(schedules.list().length,0);
          assert.ok((await post('/api/tool-approvals/'+pending.id,{approved:allow})).ok);
        }
        if (e.type==='done') final=e.message;
      }
    }
    assert.ok(pending);
    assert.match(final.content,allow?/Scheduled Reminder/:/skipped/);
    assert.equal(schedules.list().length,Number(allow));
  }
  now+=121000;
  await tick(schedules);
  await tick(schedules);
  assert.equal(schedules.status().unread,1);
});
