import { button, el } from './ui.js';
import { setMarkdown } from './markdown.js';

const names={reminder:'Reminder',search:'Web search',prompt:'AI prompt',task:'Task with tools'};
const toolNames=[['web_search','Search the web',true],['fetch_page','Read web pages',true],['calculate','Calculator',true],['convert_time','Time zones',true],
  ['list_files','List workspace files'],['read_file','Read workspace files'],['recall','Saved memories'],['list_skills','List skills'],['load_skill','Use skills'],['run_javascript','Isolated JavaScript']];
const date=value=>new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
const localZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
const inputDate=(value,timeZone)=>{
  const fields=new Intl.DateTimeFormat('en-GB',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(value);
  const p=Object.fromEntries(fields.map(({type,value})=>[type,value]));
  return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
};
const byId=id=>document.getElementById(id);
const note=text=>el('p',{className:'dialog-note',text});

export function createSchedules(ui) {
  const {api,openDialog,closeDialog,showToast,state}=ui;
  const dialog=byId('schedules-dialog');
  const form=byId('schedule-form');
  const history=byId('schedule-history');
  const list=byId('schedule-list');
  const kind=byId('schedule-kind');
  const text=byId('schedule-text');
  const status=byId('schedule-error');
  const when=byId('schedule-when');
  const repeat=byId('schedule-repeat');
  const zone=byId('schedule-zone');
  const zoneNote=byId('schedule-zone-note');
  const tools=byId('schedule-tools');
  const deliver=byId('schedule-deliver');
  const missed=byId('schedule-missed');
  for(const [name,label] of toolNames)tools.append(el('label',{className:'agent-check'},[
    el('input',{attrs:{type:'checkbox',value:name}}),el('span',{text:label})]));
  const toolBoxes=()=>[...tools.querySelectorAll('input')];
  const zones=new Set([localZone,'UTC',...Intl.supportedValuesOf('timeZone')]);
  function addZone(value){
    const name=value.replaceAll('_',' ')+(value===localZone?' (this computer)':'');
    zone.append(el('option',{text:name,attrs:{value}}));
  }
  for(const value of zones)addZone(value);
  function zoneHint(){
    zoneNote.textContent=zone.value===localZone?'The task stays on this time zone if you travel.':
      'Enter the time in '+zone.value+'. Review also shows the time on this computer.';
  }
  zone.addEventListener('change',zoneHint);
  let tasks=[],editing=null,previous='',latest=null,request=0;

  function renderCard(task) {
    const tag=[names[task.kind],task.repeat,task.model?.type==='agent'?'Codex agent':task.model?'Local GGUF':task.route?.label,task.deliver && '→ '+task.deliver.label].filter(Boolean).join(' · ');
    const next=task.due && inputDate(task.due,task.zone).replace('T',' ')+' · '+task.zone+
      (task.zone===localZone?'':' · '+date(task.due)+' here');
    const progress=task.running?'Running…':task.paused?'Paused':task.due?'Next run · '+next:'Completed';
    const controls=el('div',{className:'task-controls'});
    function option(operation,label,disabled=false) {
      controls.append(button('task-action',{className:'secondary-button',label,disabled,dataset:{id:task.id,operation}}));
    }
    option('history',task.unread?'Results ('+task.unread+' new)':'Results');
    option('run','Run now',task.running);
    if (task.running || task.due) option(task.paused?'resume':'pause',task.paused?'Resume':'Pause');
    option('edit','Edit',task.running);
    option('remove','Delete');
    return el('article',{className:'task-card'+(task.unread?' unread':'')},[
      el('div',{className:'task-kind',text:tag}),
      el('h3',{className:'task-title',text:task.text}), note(progress), controls
    ]);
  }

  async function refresh() {
    const seq=++request;
    const data=await api('/api/schedules');
    if (request!==seq) return;
    const key=JSON.stringify(data);
    if (previous===key) return;
    previous=key;
    tasks=data.tasks;
    list.replaceChildren(...(tasks.length?tasks.map(renderCard):[
      el('div',{className:'task-card'},[
        el('h3',{className:'task-title',text:'No scheduled tasks yet'}),
        note('Start here or type “Remind me tomorrow at 9 am to check my calendar” in a chat.')
      ])
    ]));
  }

  async function updateBadge(quiet=false) {
    const data=await api('/api/schedules/status');
    const count=byId('schedule-count');
    count.hidden=!data.unread;
    count.textContent=String(data.unread);
    if (!quiet && data.latest && data.latest!==latest && !window.jarvisDesktop?.onSchedule) {
      showToast('New result available in Schedules.');
    }
    latest=data.latest;
  }

  async function openSchedules() {
    const warning=byId('schedules-warning');
    warning.hidden=state.settings.toolPolicy==='ask' && !!state.tools.find(t=>t.id==='schedules' && t.enabled);
    warning.textContent='Turn on Scheduled tasks in Plugins and choose Ask each step. Otherwise due runs will be skipped.';
    openDialog('schedules-dialog');
    await refresh();
  }

  function describeKind() {
    const {type}=state.settings.activeModel;
    const prompt=kind.value==='prompt', task=kind.value==='task';
    tools.hidden=!task;
    byId('schedule-label').textContent=task?'Task':prompt?'Standalone prompt':kind.value==='search'?'Exact search query':'Reminder';
    text.maxLength=kind.value==='search'?500:task?2000:4000;
    text.placeholder=task?'Find new releases of Node.js this week and list what changed, with links.':prompt?'Write a short exercise for practicing Spanish.':kind.value==='search'?'Mumbai weather forecast':'Review tomorrow’s plan';
    const valid=task?type!=='agent':!prompt || ['gguf','agent'].includes(type);
    byId('schedule-review').disabled=!valid;
    byId('schedule-info').textContent=!valid?(task?'Choose a model other than the Codex agent first.':'Choose a GGUF model or Codex agent in the message box first.')
      : task?'Uses '+ui.modelLabel()+' with the tools you tick, without asking again. The tools only read. It cannot change files or use the desktop. It keeps this model if you change the chat model.'
      : prompt?'Uses '+ui.modelLabel()+' without other chats or tools. '+(type==='agent'?'Each run uses your cloud account. ':'')+'Changing models prevents the task from running.'
      : kind.value==='search'?'This query goes to web search providers on every run. Results appear here with links.'
      :'Jarvis will save the reminder here and request a desktop notification when it is due.';
  }

  // Only people already paired with an active messaging app can get results.
  async function loadPeople(current) {
    const {platforms=[]}=await api('/api/agent/gateways').catch(()=>({}));
    const people=platforms.filter(p=>p.enabled).flatMap(p=>p.paired.map(person=>({value:p.id+'|'+person.externalId,label:p.label+' · '+(person.displayName||person.externalId)})));
    const chosen=current?current.platform+'|'+current.externalId:'';
    if(chosen && !people.some(p=>p.value===chosen))people.push({value:chosen,label:current.label+' (not available)'});
    deliver.replaceChildren(el('option',{text:people.length?'Only here in Jarvis':'Only here (pair a chat in Agent Hub > Gateways)',attrs:{value:''}}),
      ...people.map(p=>el('option',{text:p.label,attrs:{value:p.value}})));
    deliver.value=chosen;
  }

  function editSchedule(task,slot) {
    editing=task;
    for(const box of toolBoxes())box.checked=task?.tools?task.tools.includes(box.value):toolNames.find(([name])=>name===box.value)[2]===true;
    missed.value=task?.catchUp===false?'skip':'run';
    void loadPeople(task?.deliver);
    byId('schedule-heading').textContent=task?'Edit and enable task':'New scheduled task';
    kind.value=task?.kind||'reminder';
    text.value=task?.text||'';
    const selected=task?.zone||slot?.zone||localZone;
    if(!zones.has(selected)){zones.add(selected);addZone(selected)}
    zone.value=selected;
    zoneHint();
    when.value=inputDate(slot?.at??(task?.due>Date.now()+60000?task.due:Date.now()+600000),selected);
    repeat.value=task?.repeat||'once';
    status.textContent='';
    describeKind();
    openDialog('schedule-editor');
    text.focus();
  }

  kind.addEventListener('change',describeKind);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const review=byId('schedule-review');
    if (review.disabled) return;
    review.disabled=true;
    status.textContent='';
    try {
      if(!when.value)throw Error('Choose a valid date and time.');
      const body={kind:kind.value,text:text.value,when:when.value,zone:zone.value,repeat:repeat.value,
        id:editing?.id,version:editing?.version,expectedModel:state.settings.activeModel,catchUp:missed.value!=='skip',
        ...(kind.value==='task' && {tools:toolBoxes().filter(box=>box.checked).map(box=>box.value)})};
      if(deliver.value){const at=deliver.value.indexOf('|');body.deliver={platform:deliver.value.slice(0,at),externalId:deliver.value.slice(at+1)}}
      await api('/api/schedules',{method:'POST',body});
      closeDialog('schedule-editor');
      await refresh();
    } catch (e) { status.textContent=e.message; }
    finally { describeKind(); }
  });

  function renderRun({output,failed,finished}) {
    const card=el('article',{className:'task-card'},[
      el('div',{className:failed?'task-failed':'task-kind',text:[failed?'Failed':'Completed',date(finished),output.model].filter(Boolean).join(' · ')}),
      el('h3',{className:'task-title',text:output.request})
    ]);
    if (failed || output.text!==output.request) {
      const answer=el('div',{className:['prompt','task'].includes(output.kind) && !failed?'markdown':'task-output'});
      if (['prompt','task'].includes(output.kind) && !failed) setMarkdown(answer,output.text);
      else answer.textContent=output.text;
      card.append(answer);
    }
    if (output.delivery) card.append(note(output.delivery.error?'Not sent to '+output.delivery.to+'. '+output.delivery.error:'Sent to '+output.delivery.to+'.'));
    for (const item of output.items||[]) {
      if (!/^https?:\/\//i.test(item.url) || !URL.canParse(item.url)) continue;
      card.append(el('div',{className:'task-source'},[
        el('a',{text:item.title,attrs:{href:item.url,rel:'noopener noreferrer',target:'_blank'}}),note(item.snippet)
      ]));
    }
    return card;
  }

  async function showResults(id) {
    const {runs}=await api('/api/schedules/'+id+'/results');
    history.replaceChildren(...(runs.length?runs.map(renderRun):[note('No results yet. Use Run now or wait until the next scheduled time.')]));
    openDialog('schedule-results');
    history.scrollTop=0;
    if (runs.length) await api('/api/schedules/'+id+'/seen',{method:'POST',body:{last:runs[0].id}});
    await Promise.all([refresh(),updateBadge(true)]);
  }

  async function scheduleReceipt(target){
    const option=target.closest('.schedule-receipt').querySelector('select').selectedOptions[0];
    if(!option)return;
    const {tasks}=await api('/api/schedules');
    if(!target.isConnected)return;
    const task=tasks.find(t=>t.id===option.value);
    if(task && target.dataset.operation==='history')return showResults(task.id);
    if(!task || task.version!==Number(option.dataset.version) || task.running)
      return showToast('This schedule changed or is running. Open Schedules to review it.','error');
    editSchedule(task);
  }

  async function taskAction(id,operation) {
    const task=tasks.find(t=>t.id===id);
    if (!task) return refresh();
    if (operation==='history') return showResults(id);
    if (operation==='edit') return editSchedule(task);
    const change=async()=>{
      const body={id,version:task.version,action:operation};
      if (operation==='run') await api('/api/schedules',{method:'POST',body});
      else await api('/api/schedules/'+id,{method:'PATCH',body});
      await Promise.all([refresh(),updateBadge(true)]);
    };
    if (operation==='remove') return ui.openConfirm({
      title:'Delete this task and its history?',message:task.text,confirmLabel:'Delete',onConfirm:change
    });
    return change();
  }

  function watchSchedules() {
    let stopped=false;
    window.addEventListener('pagehide',()=>{stopped=true;},{once:true});
    async function poll() {
      if (stopped) return;
      try {
        await updateBadge(latest===null);
        if (dialog.open) await refresh();
      } catch { /* A server restart will be retried automatically. */ }
      if (!stopped) setTimeout(poll,dialog.open?2000:15000);
    }
    window.jarvisDesktop?.onSchedule(async ({title})=>{
      try {
        await updateBadge(true);
        if (dialog.open) await refresh();
        else showToast(title+' · Open Schedules');
      } catch (err) { showToast(err.message,'error'); }
    });
    poll();
  }
  return {openSchedules,editSchedule,taskAction,scheduleReceipt,watchSchedules};
}
