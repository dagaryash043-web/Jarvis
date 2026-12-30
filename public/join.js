import {el} from './ui.js';

export function createJoin({state,api,showToast},draftsFor,readAttachments,send,tableFile){
  const field=name=>document.getElementById('join-'+name);
  const dialog=field('dialog'),fields=field('fields'),status=field('status');
  const submit=dialog.querySelector('[data-action="run-join"]');
  const left=field('left'),right=field('right'),keyA=field('left-key'),keyB=field('right-key');
  const operation=field('operation'),column=field('column'),group=field('group');
  const option=(text,value=text)=>el('option',{text,attrs:{value}});
  const fold=name=>name.trim().toLowerCase();
  let view;
  dialog.addEventListener('close',()=>{
    view?.controller.abort();
    view=null;
    for(const input of [left,right,keyA,keyB,column,group])input.replaceChildren();
  });
  function update(changed){
    const a=view.tables.find(t=>t.table===Number(left.value));
    const b=view.tables.find(t=>t.table===Number(right.value));
    if(!a || !b)return;
    if(changed===left || changed===right || !changed){
      keyA.replaceChildren(option('Choose a column',''),...a.columns.map(c=>option(c)));
      keyB.replaceChildren(option('Choose a column',''),...b.columns.map(c=>option(c)));
      const common=a.columns.filter(name=>b.columns.some(other=>fold(name)===fold(other)));
      if(common.length===1)keyA.value=common[0];
      const names=[a,b].flatMap(t=>t.columns.map(c=>t.table+'.'+c));
      column.replaceChildren(option('Choose a measure',''),...names.map(c=>option(c)));
      group.replaceChildren(option('All rows',''),option('Match status','Match'),...names.map(c=>option(c)));
    }
    if(!changed || [left,right,keyA].includes(changed)){
      const match=b.columns.find(c=>fold(c)===fold(keyA.value));
      if(match)keyB.value=match;
    }
    const raw=operation.value==='rows';
    column.parentElement.hidden=raw || operation.value==='count';
    group.parentElement.hidden=raw;
    const issue=a===b?'Choose different tables.':!keyA.value || !keyB.value?'Choose both matching columns.':
      !column.parentElement.hidden && !column.value?'Choose a measure.':'';
    submit.disabled=!!issue;
    status.textContent=issue || a.rows+' left rows · '+b.rows+' right rows';
    field('notice').textContent=(raw?'A key with several matches produces a row for each pair. ':
      'Use unique keys on the right. A right value repeats for each matching left row. ')+
      'Jarvis saves the attached tables and result in this chat.';
  }
  fields.addEventListener('change',event=>update(event.target));
  async function joinTables(){
    const screen=state.screen,assistant=screen==='assistants',draft=draftsFor(assistant);
    const files=draft.files().filter(tableFile),controller=new AbortController();
    const pending=view={screen,assistant,files,controller,draft:draft.capture(),tables:[]};
    fields.hidden=submit.disabled=true;
    status.textContent='Reading column names…';
    field('notice').textContent='';
    dialog.showModal();
    try {
      const attachments=await readAttachments(files);
      if(view!==pending || !dialog.open)return;
      const {tables}=await api('/api/analysis/tables',{method:'POST',body:{files:attachments},signal:controller.signal});
      if(view!==pending || !dialog.open)return;
      view.tables=tables.filter(t=>t.columns);
      if(view.tables.length<2){
        status.textContent=tables.find(t=>t.error)?.error||'Attach two tables or a workbook with at least two sheets.';
        return;
      }
      for(const select of [left,right])select.replaceChildren(...tables.map(t=>{
        const item=option(t.table+'. '+t.source+(t.error?' (unavailable)':''),t.table);
        item.disabled=!!t.error;
        return item;
      }));
      left.value=view.tables[0].table;
      right.value=view.tables[1].table;
      operation.value='rows';
      field('type').value='left';
      fields.hidden=false;
      update();
    }catch(error){if(view===pending)status.textContent=error.message}
  }
  function runJoin(){
    if(!view || !dialog.open || submit.disabled)return;
    const {screen,assistant,files,draft}=view;
    const current=draftsFor(assistant).files().filter(tableFile);
    if(screen!==state.screen || !draft.current() || current.length!==files.length || current.some((f,i)=>files[i]!==f)){
      dialog.close();
      return showToast('The draft changed. Choose the tables again.','error');
    }
    const quote=JSON.stringify;
    let text='/analyze '+field('type').value+' join '+left.value+' and '+right.value+' on '+quote(keyA.value)+' = '+quote(keyB.value);
    if(operation.value!=='rows'){
      text+=' then '+operation.value+' '+(operation.value==='count'?'rows':quote(column.value));
      if(group.value)text+=' by '+quote(group.value);
    }
    dialog.close();
    return send(assistant,text);
  }
  return {joinTables,runJoin};
}
