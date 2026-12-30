import {el} from './ui.js';

const key=row=>[row.assistant,row.chat,row.id].join('/');
const transcript=rows=>rows.map(row=>(row.role==='user'?'You':'Jarvis')+'\n'+row.content).join('\n\n');
const ordered=selection=>[...selection.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||
  a.chat.localeCompare(b.chat)||a.position-b.position);

export function createExcerpts(ui,draftsFor,addFiles,closeMenu){
  const {state,els,api,openDialog}=ui;
  const dialog=document.getElementById('excerpt-dialog');
  const get=id=>dialog.querySelector(id);
  const query=get('#excerpt-query'),list=get('#excerpt-list'),status=get('#excerpt-status');
  const range=get('#excerpt-range'),note=get('#excerpt-note'),paging=get('.excerpt-paging');
  const back=get('[data-step="-1"]'),next=get('[data-step="1"]');
  const reviewButton=get('[data-action=review-excerpts]'),submit=get('[data-action=attach-excerpts]');
  let current,timer;
  const active=view=>view===current && dialog.open;
  function cancel(){
    clearTimeout(timer);
    current?.request?.abort();
  }
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    cancel();
    current=null;
    list.replaceChildren();
    query.value='';
  });
  function update(view){
    const count=view.selected.size;
    const length=transcript(ordered(view.selected)).length;
    const tooBig=length>80000 || count>100;
    status.textContent=tooBig?'Choose up to 100 messages totaling 80,000 characters.':
      count+' selected · '+length.toLocaleString()+' characters';
    reviewButton.disabled=view.busy || (!view.reviewing && (!count||tooBig));
    submit.disabled=view.busy || !count || tooBig;
  }
  function item(view,row){
    const check=el('input',{type:'checkbox',attrs:{checked:view.selected.has(key(row))}});
    check.addEventListener('change',()=>{
      if(check.checked)view.selected.set(key(row),row);
      else view.selected.delete(key(row));
      update(view);
    });
    const when=new Date(row.createdAt).toLocaleString();
    const meta=[row.assistant?'Assistant chat':'Chat',row.role==='user'?'You':'Jarvis',when].join(' · ');
    const text=row.content.replace(/\s+/g,' ');
    const at=Math.max(0,text.toLowerCase().indexOf(query.value.trim().toLowerCase())-45);
    const snippet=(at?'…':'')+text.slice(at,at+220)+(text.length>at+220?'…':'');
    return el('div',{className:'saved-row'},[
      el('label',{},[check,el('span',{className:'saved-caption'},[
        el('strong',{text:row.title}),el('small',{text:meta}),
        el('span',{className:'excerpt-snippet',text:snippet})
      ])]),
      text.length>220 && el('details',{},[el('summary',{text:'Full text'}),el('pre',{text:row.content})])
    ]);
  }
  async function load(view,offset=0){
    if(!active(view))return;
    cancel();
    const {signal}=view.request=new AbortController();
    view.offset=offset;
    next.disabled=back.disabled=true;
    list.textContent='Searching saved chats…';
    range.textContent='';
    try{
      const result=await api('/api/history/excerpts',{method:'POST',signal,body:{query:query.value.trim(),offset,projectId:view.projectId}});
      if(!active(view)||signal.aborted)return;
      list.replaceChildren(...result.rows.map(row=>item(view,row)));
      list.scrollTop=0;
      back.disabled=offset===0;
      next.disabled=offset+result.rows.length>=result.total;
      if(!result.rows.length)list.textContent='No eligible messages here. Try a different search.';
      range.textContent=result.rows.length?(offset+1)+'–'+(offset+result.rows.length)+' of '+result.total:'';
    }catch(error){if(active(view)&&!signal.aborted)list.textContent=error.message}
  }
  query.addEventListener('input',()=>{
    cancel();
    list.replaceChildren();
    next.disabled=back.disabled=true;
    const view=current;
    timer=setTimeout(()=>load(view),200);
  });
  function display(view){
    const review=view.reviewing;
    reviewButton.textContent=review?'Back':'Review';
    submit.hidden=!review;
    paging.hidden=query.hidden=review;
    note.textContent=review?'This exact text will be attached as a file. Sending the message shares it with the model you choose.':
      (view.projectId?'This project':'Both chat modes')+' · Only ordinary messages are available. Protected turns, files and tool data are excluded.';
    if(review){
      cancel();
      list.replaceChildren(el('pre',{text:transcript(ordered(view.selected))}));
      list.scrollTop=0;
    }else{
      load(view,view.offset);
      query.focus();
    }
    update(view);
  }
  function open(term=''){
    cancel();
    closeMenu();
    const screen=state.screen,assistant=screen==='assistants';
    const drafts=draftsFor(assistant),draft=drafts.capture(),files=drafts.files();
    const view=current={screen,assistant,files,selected:new Map(),offset:0,
      projectId:assistant?null:ui.activeProjectId(),valid:()=>state.screen===screen && draft.current() && files===drafts.files()};
    query.value=term.slice(0,160);
    openDialog(dialog.id);
    display(view);
  }
  async function attach(){
    const view=current;
    if(!view?.reviewing || submit.disabled || !active(view))return;
    view.busy=true;
    update(view);
    const rows=ordered(view.selected);
    const {signal}=view.request=new AbortController();
    try{
      const selection=rows.map(({id,chat,assistant})=>({id,chat,assistant}));
      const result=await api('/api/history/excerpts',{method:'POST',signal,body:{selection,projectId:view.projectId}});
      if(!active(view)||signal.aborted)return;
      if(!view.valid())throw Error('Your destination changed. Reopen Chat excerpts.');
      if(result.rows.length!==rows.length||result.rows.some((r,i)=>key(r)!==key(rows[i])||
        r.content!==rows[i].content||r.role!==rows[i].role))throw Error('A message changed. Reopen Chat excerpts.');
      const names=new Set(view.files.map(f=>f.name.toLowerCase()));
      let name='Chat excerpts.txt';
      for(let n=2;names.has(name.toLowerCase());n++)name='Chat excerpts '+n+'.txt';
      const file=new File([transcript(rows)],name,{type:'text/plain'});
      if(view.files.length>=8 || view.files.reduce((sum,f)=>sum+f.size,file.size)>8388608)
        throw Error('Your draft can hold up to eight files totaling 8 MiB.');
      addFiles(view.assistant,[file]);
      dialog.close();
      (view.assistant?els.assistantPrompt:els.prompt).focus();
    }catch(error){
      if(active(view)&&!signal.aborted){
        view.busy=false;
        update(view);
        status.textContent=error.message;
      }
    }
  }
  return {openExcerpts:open,attachExcerpts:attach,
    pageExcerpts:step=>load(current,Math.max(0,current.offset+20*step)),
    reviewExcerpts:()=>{current.reviewing=!current.reviewing;display(current)}};
}
