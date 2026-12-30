import { button, el } from './ui.js';

const byId=id=>document.getElementById(id);
const label=name=>name.replace(/[-_]+/g,' ').replace(/^./,c=>c.toUpperCase());
const types=property=>[...new Set([property,...(property.anyOf||property.oneOf||[])].flatMap(p=>p.type||[]).filter(t=>t!=='null'))];

function field(name,property,required) {
  const allowed=types(property);
  const type=allowed.length===1?allowed[0]:'json';
  const choices=property.enum || (type==='boolean'?[true,false]:null);
  const structured=['array','object','json'].includes(type);
  const input=el(choices?'select':structured||type==='string'?'textarea':'input',{
    className:'text-input',attrs:{required,autocomplete:'off','aria-label':label(name)}
  });
  if (choices) {
    input.append(el('option',{text:'Choose…',attrs:{value:''}}));
    for(const c of choices) input.append(el('option',{text:String(c),attrs:{value:JSON.stringify(c)}}));
  } else if (['integer','number'].includes(type)) {
    input.type='number';
    input.step=type==='integer'?'1':'any';
    if (property.minimum!=null) input.min=property.minimum;
    if (property.maximum!=null) input.max=property.maximum;
  } else {
    input.rows=2;
    if (structured) input.placeholder='Enter JSON';
  }
  const node=el('label',{className:'field'},[
    el('span',{text:label(name)+(required?' *':'')}),
    property.description?el('small',{text:String(property.description).slice(0,420)}):null,input
  ]);
  function value() {
    if (input.value==='') return undefined;
    if (choices || structured) {
      try { return JSON.parse(input.value); } catch { throw Error('Check the JSON in '+label(name)+'.'); }
    }
    return type==='string'?input.value:Number(input.value);
  }
  return {name,node,value};
}

export function createConnectedApps(ui) {
  const {state,api,openDialog,closeDialog}=ui;
  const status=byId('linked-status');
  const list=byId('linked-list');
  const form=byId('app-action-form');
  const select=byId('app-action-name');
  const filter=byId('app-action-search');
  const info=byId('app-action-info');
  const review=byId('review-app-action');
  const note=byId('app-action-status');
  const result=byId('app-action-result');
  let current, actions=[], fields=[], request=0;

  function render(apps) {
    status.textContent=apps.length?'Only linked, enabled apps can receive requests. Unlink removes access in Jarvis.':'No apps linked yet. Use Find apps to check availability.';
    list.replaceChildren(...apps.map(app=>{
      const enabled=state.plugins.some(p=>p.id===app.id && p.enabled);
      const group=el('div',{className:'task-controls'});
      const option=(operation,text,disabled=false)=>group.append(button('app-operation',{
        label:text,className:'secondary-button',dataset:{id:app.id,operation},disabled
      }));
      if (app.linked && enabled) option('actions','Actions',app.unavailable);
      if (app.linked && !enabled) option('enable','Enable');
      option(app.linked?'unlink':'link',app.linked?'Unlink':'Link app');
      return el('div',{className:'task-card schedule-bar'},[
        el('div',{},[el('h3',{className:'task-title',text:app.name}),
          el('p',{className:'task-kind',text:[
            app.unavailable?'Unavailable':app.linked?(enabled?'Linked':'Switched off'):'Available',
            app.count?app.count+' actions':''
          ].filter(Boolean).join(' · ')})]),group
      ]);
    }));
  }

  async function openConnectedApps() {
    const panel=byId('choice-panel');
    if (panel.matches(':popover-open')) panel.hidePopover();
    closeDialog('plugin-dialog');
    openDialog('linked-dialog');
    status.textContent='Checking linked apps…';
    const seq=++request;
    const response=await api('/api/connected-apps');
    if (seq===request) render(response.apps);
  }

  async function discoverApps() {
    const seq=++request;
    byId('find-apps').disabled=true;
    status.textContent='Checking available actions through your Codex sign-in…';
    try {
      const response=await api('/api/connected-apps/refresh',{method:'POST'});
      if (seq===request) {
        render(response.apps);
        if (!response.apps.length) status.textContent='No available connections were reported. Check your Codex apps and sign-in.';
      }
    } catch (e) { status.textContent=e.message; }
    finally { byId('find-apps').disabled=false; }
  }

  function updateForm() {
    const definition=actions.find(a=>a.action===select.value);
    fields=[];
    info.textContent='';
    note.textContent='';
    result.replaceChildren();
    review.disabled=!definition;
    if (definition) {
      info.textContent=definition.scope+'\n'+definition.description;
      const req=definition.required;
      fields=Object.entries(definition.properties).sort(([a],[b])=>Number(req.includes(b))-Number(req.includes(a)))
        .map(([name,p])=>field(name,p,req.includes(name)));
    }
    byId('app-action-inputs').replaceChildren(...fields.map(f=>f.node));
  }
  function showActions() {
    const words=filter.value.toLowerCase().split(/\s+/);
    const matched=actions.filter(a=>words.every(word=>(label(a.action)+' '+a.description).toLowerCase().includes(word)));
    select.replaceChildren(...matched.map(a=>el('option',{text:label(a.action),attrs:{value:a.action}})));
    updateForm();
    if (!matched.length) note.textContent='No matching actions.';
  }
  filter.addEventListener('input',showActions);
  select.addEventListener('change',updateForm);

  async function appOperation(id,operation) {
    const seq=++request;
    if (operation==='actions') {
      current=id;
      const plugin=state.plugins.find(p=>p.id===id);
      byId('app-actions-title').textContent=plugin.name+' actions';
      filter.value='';
      actions=[];
      showActions();
      note.textContent='Loading action details…';
      openDialog('app-actions-dialog');
      try {
        const data=await api('/api/connected-apps/'+encodeURIComponent(id)+'/actions');
        if (seq!==request) return;
        actions=data.actions;
        showActions();
      } catch (e) { note.textContent=e.message; }
      return;
    }
    try {
      if (operation==='enable') {
        await ui.togglePlugin(id);
        return openConnectedApps();
      }
      const data=await api('/api/connected-apps/'+encodeURIComponent(id),{method:'PATCH',body:{linked:operation==='link'}});
      if (seq!==request) return;
      state.plugins=data.plugins;
      ui.renderEnabledPlugins();
      ui.renderPlugins();
      render(data.apps);
    } catch(e) { status.textContent=e.message; }
  }

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (review.disabled) return;
    const seq=request;
    review.disabled=true;
    filter.disabled=select.disabled=true;
    result.replaceChildren();
    try {
      const args=Object.fromEntries(fields.map(f=>[f.name,f.value()]).filter(([,v])=>v!==undefined));
      const body={app:current,action:select.value,arguments_json:JSON.stringify(args)};
      note.textContent='Waiting for your approval and the app result…';
      const data=await api('/api/connected-apps/use',{method:'POST',body});
      if (seq!==request) return;
      note.textContent=data.summary;
      let text=data.text;
      try { text=JSON.stringify(JSON.parse(text),null,2); } catch { /* plain text */ }
      result.textContent=text;
      result.scrollIntoView({block:'start'});
    } catch (e) { if (seq===request) note.textContent=e.message; }
    finally { review.disabled=!select.value; filter.disabled=select.disabled=false; }
  });
  return {openConnectedApps,discoverApps,appOperation};
}
