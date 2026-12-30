import {el} from './ui.js';

const limit=8*1024**2;
const size=n=>n<1024? n+' B':n<1024**2?Math.ceil(n/1024)+' KiB':(n/1024**2).toFixed(1)+' MiB';
export const savedFileUrl=item=>'/api/'+(item.image?'images':'workspace')+'/'+encodeURIComponent(item.name)+
  (item.version!==undefined?'?version='+encodeURIComponent(item.version):'');

export function downloadLink(item,label,className='file-result'){
  const href=savedFileUrl(item)+(item.image?(item.version===undefined?'?':'&')+'download=1':'');
  const link=el('a',{className,text:label,attrs:{href,download:item.name},
    dataset:{name:item.name,image:!!item.image,version:item.version,bytes:item.bytes}});
  link.dataset.action='download-result';
  return link;
}

async function readSaved(item,signal){
  const response=await fetch(savedFileUrl(item),{signal,cache:'no-store',redirect:'error'});
  if(response.status===409)throw new Error(item.name+' changed after it was saved. Review the current copy in Saved files.');
  if(!response.ok)throw new Error('Cannot open '+item.name+'. Reopen Saved files to refresh the list.');
  const blob=await response.blob();
  if(item.bytes!=null && blob.size!==item.bytes)throw new Error(item.name+' changed. Reopen Saved files before attaching it.');
  return blob;
}

function savedItem(target){
  const {name,image,bytes,version}=target.dataset;
  return {name,image:image==='true',bytes:bytes?Number(bytes):undefined,version};
}

async function downloadResult(target){
  const item=savedItem(target);
  const blob=await readSaved(item);
  const href=URL.createObjectURL(blob);
  el('a',{attrs:{href,download:item.name}}).click();
  setTimeout(()=>URL.revokeObjectURL(href),30000);
}

export function createSavedFiles(ui,draftsFor,addFiles,closeComposerMenu){
  const {api,state,els,openDialog}=ui;
  const dialog=document.getElementById('saved-files-dialog');
  const list=document.getElementById('saved-files-list');
  const query=document.getElementById('saved-files-query');
  const status=document.getElementById('saved-files-status');
  const submit=dialog.querySelector('[data-action="attach-saved"]');
  let current;

  function destination(){
    const screen=state.screen,assistant=screen==='assistants';
    const draft=draftsFor(assistant).capture();
    const attached=draftsFor(assistant).files();
    return {assistant,attached,current:()=>state.screen===screen && draft.current() && draftsFor(assistant).files()===attached};
  }

  function issue(attached,items){
    const names=new Set(attached.map(file=>file.name.toLowerCase()));
    if(items.some(item=>names.has(item.name.toLowerCase())))return 'A file with this name is already attached.';
    if(items.some(item=>/\.webp$/i.test(item.name)))return 'Use PNG or JPEG for image attachments.';
    if(items.length+attached.length>8 || [...attached,...items].reduce((sum,f)=>sum+(f.size??f.bytes),0)>limit)
      return 'Your draft can hold up to eight files totaling 8 MiB.';
    return '';
  }

  async function attach(dest,items,signal){
    const problem=issue(dest.attached,items);
    if(problem)throw new Error(problem);
    const files=await Promise.all(items.map(async item=>{
      const blob=await readSaved(item,signal);
      return new File([blob],item.name,{type:blob.type,lastModified:item.modified??Date.now()});
    }));
    if(signal?.aborted)return;
    if(!dest.current())throw new Error('The chat changed. Choose the files again in the intended chat.');
    const conflict=issue(dest.attached,files);
    if(conflict)throw new Error(conflict);
    addFiles(dest.assistant,files);
  }

  function update(){
    const items=[...current.selected];
    const problem=issue(current.dest.attached,items);
    status.textContent=problem || (items.length?items.length+' selected · '+size(items.reduce((n,file)=>n+file.bytes,0)):'Choose files to add');
    submit.disabled=!items.length || !!problem || current.busy;
  }
  function render(){
    if(!current?.items)return;
    const needle=query.value.trim().toLowerCase();
    const rows=current.items.filter(item=>item.name.toLowerCase().includes(needle)).map(item=>{
      const reason=issue(current.dest.attached,[item]);
      const check=el('input',{attrs:{type:'checkbox','aria-label':'Select '+item.name,checked:current.selected.has(item),disabled:!!reason}});
      check.addEventListener('change',()=>{
        if(check.checked)current.selected.add(item);
        else current.selected.delete(item);
        update();
      });
      const preview=item.image?el('img',{attrs:{src:savedFileUrl(item),loading:'lazy',alt:''}}):
        el('span',{className:'saved-type',text:item.name.split('.').at(-1).toUpperCase()});
      const meta=size(item.bytes)+' · '+new Date(item.modified).toLocaleString();
      return el('div',{className:'saved-row'},[
        el('label',{},[check,preview,el('span',{className:'saved-caption'},[
          el('strong',{text:item.name}),el('small',{text:meta}),reason && el('small',{text:reason})
        ])]),
        el('a',{className:'preview-text',text:'Download',attrs:{href:savedFileUrl(item)+(item.image?'?download=1':''),download:item.name,'aria-label':'Download '+item.name}})
      ]);
    });
    list.replaceChildren(...rows);
    if(!rows.length)list.textContent=needle?'No matching files.':'Files and images created in Jarvis will appear here.';
    update();
  }
  query.addEventListener('input',render);
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    current?.controller.abort();
    current=null;
    list.replaceChildren();
  });
  async function openSavedFiles(){
    closeComposerMenu();
    current?.controller.abort();
    const view=current={dest:destination(),controller:new AbortController(),selected:new Set()};
    query.value='';
    list.inert=false;
    list.textContent='Loading saved files…';
    submit.disabled=true;
    status.textContent='';
    openDialog(dialog.id);
    query.focus();
    try{
      const [docs,pictures]=await Promise.all([api('/api/workspace'),api('/api/images')]);
      if(current!==view || !dialog.open)return;
      view.items=[...docs.files,...pictures.images.map(item=>({...item,image:true,modified:item.created}))]
        .sort((a,b)=>b.modified-a.modified);
      render();
    }catch(error){
      if(current===view)list.textContent=error.message;
    }
  }
  async function attachSaved(){
    const view=current;
    if(!view || view.busy || !view.selected.size)return;
    view.busy=true;
    list.inert=true;
    update();
    try{
      await attach(view.dest,[...view.selected],view.controller.signal);
      if(current!==view || !dialog.open)return;
      dialog.close();
      (view.dest.assistant?els.assistantPrompt:els.prompt).focus();
    }catch(error){
      if(current!==view || !dialog.open)return;
      view.busy=list.inert=false;
      update();
      status.textContent=error.message;
    }
  }
  async function reuseFile(target){
    const dest=destination();
    await attach(dest,[savedItem(target)]);
    (dest.assistant?els.assistantPrompt:els.prompt).focus();
  }
  return {openSavedFiles,attachSaved,reuseFile,downloadResult};
}
