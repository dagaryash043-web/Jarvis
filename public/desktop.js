import { el,button } from './ui.js';

const verbs={invoke:'Activate',toggle:'Toggle',select:'Select',set:'Replace text',expand:'Expand',collapse:'Collapse',up:'Scroll up',down:'Scroll down'};
const byId=id=>document.getElementById(id);

export function createDesktop(ui){
  const dialog=byId('desktop-dialog');
  const status=byId('desktop-status');
  const windows=byId('desktop-window');
  const matches=byId('desktop-matches');
  const query=byId('desktop-app-query');
  const bar=byId('desktop-window-bar');
  const filter=byId('desktop-filter');
  const list=byId('desktop-controls');
  const call=body=>ui.api('/api/desktop',{method:'POST',body});
  const working='Waiting for approval or a response from Windows…';
  let session=null,busy=false,sequence=0;

  function clearControls(){
    byId('desktop-observed').hidden=true;
    byId('desktop-observed').textContent='';
    filter.value='';
    filter.hidden=true;
    list.replaceChildren();
  }

  function release(){
    const previous=session;
    session=null;
    windows.replaceChildren();
    matches.replaceChildren();
    bar.hidden=true;
    byId('desktop-refresh').textContent='List windows';
    clearControls();
    if(previous)call({action:'close',session:previous}).catch(()=>{});
  }

  function setBusy(value){
    busy=value;
    for(const input of dialog.querySelectorAll('[data-action="desktop-action"], select, textarea, #desktop-app-query')){
      input.disabled=value;
    }
  }

  function openDesktop(){
    status.textContent=ui.state.settings.toolPolicy!=='ask'||!ui.state.tools?.find(t=>t.id==='computer-use')?.enabled?
      'Enable Computer Use in Plugins and choose Ask each step in the message box.':
      'List windows to find buttons, text fields and other controls. Avoid passwords and sensitive pages.';
    ui.openDialog('desktop-dialog');
  }

  function renderControls(controls){
    clearControls();
    filter.hidden=!controls.length;
    for(const item of controls){
      const commands=el('div',{className:'task-controls'});
      const title=item.label;
      const area=el('section',{className:'task-card desktop-row'},[
        el('div',{},[
          el('span',{className:'task-kind',text:[item.role,item.state,!item.enabled&&'Disabled'].filter(Boolean).join(' · ')}),
          el('h3',{className:'task-title',text:title})
        ]),commands
      ]);
      if(item.enabled && item.actions.includes('set')){
        area.append(el('textarea',{className:'text-input',attrs:{
          rows:2,maxlength:4000,autocomplete:'off',placeholder:'New text replaces the entire field','aria-label':'New text for '+title
        }}));
      }
      for(const op of item.enabled?item.actions:[]){
        if(!Object.hasOwn(verbs,op))continue;
        commands.append(button('desktop-action',{className:'secondary-button',label:verbs[op],
          ariaLabel:verbs[op]+' · '+title,dataset:{kind:'control',operation:op,control:item.control}}));
      }
      list.append(area);
    }
  }

  filter.addEventListener('input',()=>{
    const text=filter.value.trim().toLowerCase();
    for(const row of list.children)row.hidden=!row.firstElementChild.textContent.toLowerCase().includes(text);
  });
  query.addEventListener('input',()=>{if(matches.childElementCount)release()});
  windows.addEventListener('change',()=>{
    byId('desktop-visual').checked=false;
    byId('desktop-expected').value='';
    clearControls();
    status.textContent='Inspect the selected window to see its controls.';
  });
  dialog.addEventListener('close',()=>{
    byId('desktop-visual').checked=false;
    byId('desktop-expected').value='';
    sequence++;
    query.value='';
    setBusy(false);
    release();
  });

  async function desktopAction({kind,operation,control,choice}){
    if(busy||!dialog.open)return;
    const seq=++sequence;
    const request={action:kind};
    if(kind==='find_app'){
      request.query=query.value.trim();
      if(request.query.length<2){status.textContent='Enter at least two characters of an installed app name.';return}
    }
    if(kind==='start_app'){request.session=session;request.choice=Number(choice)}
    if(kind==='open')request.app=byId('desktop-app').value;
    if(kind==='inspect'||kind==='control'){
      request.session=session;
      request.window=Number(windows.value);
    }
    if(kind==='inspect'){
      if(byId('desktop-visual').checked)request.visual=true;
      const expected=byId('desktop-expected').value.trim();
      if(expected)request.expect=expected;
    }
    if(kind==='control'){
      request.control=Number(control);
      request.operation=operation;
      if(operation==='set'){
        request.text=list.querySelector('[data-control="'+request.control+'"]').closest('section').querySelector('textarea').value;
        if(!request.text){status.textContent='Enter the new field text first.';return}
      }
    }
    if(kind==='windows'||kind==='open'||kind==='find_app')release();
    setBusy(true);
    status.textContent=working;
    try {
      const result=await call(request);
      if(seq!==sequence || !dialog.open){
        if(result.session)call({action:'close',session:result.session}).catch(()=>{});
        return;
      }
      if(kind==='find_app'){
        session=result.session;
        matches.replaceChildren(...result.apps.map(a=>button('desktop-action',{
          label:'Open '+a.name,className:'secondary-button',dataset:{kind:'start_app',choice:a.choice}
        })));
        status.textContent=result.apps.length?'Select an app to review its Windows entry.':'No matching apps. Try a shorter name.';
      }else if(kind==='windows'){
        session=result.session;
        windows.replaceChildren(...result.windows.map(w=>el('option',{text:w.title+' · '+w.process+' ('+w.pid+')',attrs:{value:w.window}})));
        bar.hidden=!windows.options.length;
        byId('desktop-refresh').textContent='Refresh windows';
        status.textContent=bar.hidden?'No available windows found.':'Select a window to inspect. The list expires in three minutes.';
      }else if(kind==='inspect'){
        renderControls(result.controls);
        if(request.visual){
          byId('desktop-observed').hidden=false;
          byId('desktop-observed').textContent=result.visualText || 'Windows could not read text from this window.';
        }
        status.textContent=result.controls.length||request.visual||request.expect?result.summary+(result.partial?' · Some controls could not be listed.':''):
          'Windows reported no accessible controls. Check that the window is visible.';
      }else{
        if(kind==='start_app')release();
        clearControls();
        status.textContent=result.text;
      }
    }catch(error){
      if(seq===sequence){
        if(kind==='control'||kind==='inspect')clearControls();
        status.textContent=error.message;
      }
    }finally{
      if(seq===sequence)setBusy(false);
    }
  }
  return {openDesktop,desktopAction};
}
