import {el} from './ui.js';

const hostOf=address=>address?new URL(address).hostname:'';
export const tabLabel=tab=>tab.title||hostOf(tab.address)||'New tab';
export function pageFileName(item,used){
  const stem=(item.selected?'Selection':'Page')+' - '+item.host.replace(/[^a-z0-9.-]/gi,'').slice(0,80);
  let name=stem+'.txt';
  for(let i=2;used.has(name.toLowerCase());i++)name=stem+' ('+i+').txt';
  used.add(name.toLowerCase());
  return name;
}

export function createPagePicker({state,addFiles,capturePageDraft,showToast},bridge){
  const dialog=document.getElementById('page-picker');
  const list=document.getElementById('page-picker-list');
  const note=document.getElementById('page-picker-note');
  const status=document.getElementById('page-picker-status');
  const control=op=>dialog.querySelector('[data-page="'+op+'"]');
  const review=control('review-pages'),back=control('choose-again'),add=control('add-pages');
  let current;
  const valid=view=>current===view && dialog.open && state.screen===view.screen && view.draft.current();
  const selected=()=>current.choices.filter(choice=>choice.input.checked).map(choice=>choice.tab);
  function update(){
    if(!current)return;
    const {files}=current.draft;
    const total=current.items?.length??selected().length;
    const empty=current.items?.some(item=>!item.area.value.trim());
    const room=8-files.length;
    status.textContent=empty?'Each page needs some text.':total>room?'Space for '+room+' more files.':
      total?total+' selected':'Choose pages to attach';
    review.disabled=add.disabled=!total || total>room || !!empty || current.busy;
  }
  list.addEventListener('input',update);
  dialog.addEventListener('close',()=>{current=null;list.inert=false;list.replaceChildren()});
  function choose(tabs){
    const screen=state.screen,assistant=screen==='assistants';
    if(!assistant && screen!=='chat')return showToast('Return to a chat first.');
    const choices=tabs.map(tab=>{
      const input=el('input',{attrs:{type:'checkbox'}});
      input.disabled=!tab.address || tab.loading || !!tab.error;
      return {tab,input};
    });
    current={choices,screen,assistant,draft:capturePageDraft(assistant)};
    note.textContent='Choose up to eight tabs. Review the visible text from each page before adding it to your draft.';
    list.replaceChildren(...choices.map(({tab,input})=>el('label',{},[input,el('span',{},[
      tabLabel(tab),el('small',{text:[hostOf(tab.address),input.disabled?'Unavailable':''].filter(Boolean).join(' · ')})
    ])])));
    review.hidden=false;
    back.hidden=add.hidden=true;
    update();
    if(!dialog.open)dialog.showModal();
  }
  async function read(view){
    const pages=selected();
    view.busy=true;
    list.inert=review.disabled=true;
    status.textContent='Reading visible text…';
    let issue='';
    try{
      const result=await bridge.page('pages',pages);
      if(!valid(view)){
        if(current===view){dialog.close();showToast('The draft changed. Choose the pages again.','error')}
        return;
      }
      if(result?.error || result?.items?.length!==pages.length){
        issue=result?.error||'Reopen the tab list and try again.';
        back.hidden=false;
        return;
      }
      const used=new Set(view.draft.files.map(file=>file.name.toLowerCase()));
      view.items=result.items.map((item,i)=>{
        const name=pageFileName(item,used);
        const area=el('textarea',{className:'text-input',attrs:{'aria-label':name,maxlength:32000,spellcheck:'false'}});
        area.value=item.text;
        const row=el('label',{},[el('span',{},[tabLabel(pages[i]),
          el('small',{text:name+(item.truncated?' · First 32,000 characters':'')})]),area]);
        return {name,area,row};
      });
      list.replaceChildren(...view.items.map(item=>item.row));
      note.textContent='Edit or remove private text here. These copies stay in your draft until you send them to the selected model.';
      review.hidden=true;
      back.hidden=add.hidden=false;
    }finally{
      if(current===view)list.inert=false;
      view.busy=false;
      if(valid(view)){update();if(issue)status.textContent=issue}
    }
  }
  return async (op,tabs)=>{
    if(op==='cancel-pages')return dialog.close();
    if(op==='choose-pages'||op==='choose-again')return choose(tabs);
    const view=current;
    if(!view || view.busy)return;
    if(!valid(view)){dialog.close();return showToast('The draft changed. Choose the pages again.','error')}
    if(op==='review-pages' && !review.disabled)return read(view);
    if(op!=='add-pages' || !view.items || add.disabled)return;
    const files=view.items.map(({name,area})=>new File([area.value],name,{type:'text/plain'}));
    if([...view.draft.files,...files].reduce((sum,f)=>sum+f.size,0)>8388608){
      status.textContent='The draft exceeds 8 MiB. Shorten the text or choose fewer tabs.';
      return;
    }
    addFiles(view.assistant,files);
    dialog.close();
    document.getElementById(view.assistant?'assistant-prompt':'prompt').focus();
  };
}
