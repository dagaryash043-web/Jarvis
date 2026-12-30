import {el} from '../ui.js';
import {press,card,row,section,badge,waiting,empty,toggle} from './parts.js';

const prefix='/api/agent/setup/';
const note=text=>el('p',{text,className:'set-row-note'});
const line=(...nodes)=>el('div',{className:'set-line setup-line'},nodes);
const gib=n=>(n/2**30).toFixed(1)+' GiB';
const post=(kit,path,body)=>kit.api(prefix+path,{method:'POST',body});
const action=(name,label,run,main=false)=>press(name,async node=>{
  if(node.disabled)return;
  node.disabled=true;
  try{await run(node)}catch(e){const out=node.closest('.set-body')?.querySelector('.setup-feedback');if(out)out.textContent=e.message;else throw e}
  finally{node.disabled=false}
},{label,className:'set-button'+(main?' is-main':'')});
function view(kit,host){
  const current=kit.visit(),content=el('div',{},[waiting('Checking…')]),feedback=el('p',{className:'setup-feedback set-row-note',attrs:{role:'status'}});
  host.append(feedback,content);
  return {current,content,feedback,error:e=>{if(current()){feedback.textContent=e.message;content.querySelector('.is-waiting')?.remove()}}};
}

export const market={
  id:'market',icon:'chip',title:'Model store',note:'Choose a verified GGUF download or optimize a model you already own.',words:'hardware RAM graphics Magma Muse Glimmer local download Qwen',
  leave(){clearTimeout(this.timer)},
  render(kit,body){
    const {current,content,feedback,error}=view(kit,body);
    let info,version=0;
    const update=async(full=true)=>{
      clearTimeout(this.timer);
      const turn=++version;
      try{
        const data=await kit.api(prefix+(full?'models':'status'));
        if(!current()||turn!==version)return;
        if(!full && (data.jobs.some(j=>j.phase==='installed'&&!info.installed.some(m=>m.id===j.modelId)) || info.magma.ready!==data.magma.ready))return update();
        info={...info,...data};
        draw();
        if(info.jobs.some(j=>j.phase==='downloading')||info.magma.owned&&!info.magma.ready)this.timer=setTimeout(()=>update(false),1800);
      }catch(e){error(e)}
    };
    const run=async(path,id)=>{
      feedback.textContent='';
      const result=await post(kit,path,{id});
      if(path==='optimize'){
        feedback.textContent='Saved '+result.contextSize.toLocaleString()+' tokens and '+result.layers+' GPU layers. Loading…';
        await kit.ui.rescanLocalModels();
        await kit.ui.useLocalModel(id,{apply:true});
      }
      if(current())await update();
    };
    const draw=()=>{
      const {hardware:h,catalog,installed,runtime,jobs,magma}=info;
      const gpu=h.devices.join(', ')||h.backend||'No GPU detected';
      const details=[h.vram?gib(h.vramFree)+' of '+gib(h.vram)+' VRAM free':null,
        gib(h.ramFree)+' of '+gib(h.ram)+' RAM free',h.threads+' CPU threads',h.diskFree!=null?gib(h.diskFree)+' disk free':null].filter(Boolean);
      const state=magma.ready?'Ready · 262,144 tokens':magma.phase==='starting'?'Loading Muse on your GPU…':magma.error||'Requires AMD HIP, rocBLAS and the original 30B Q4_K_M file.';
      const muse=installed.find(i=>i.name===catalog.at(-1).file);
      const controls=[];
      if(magma.ready)controls.push(action('choose-magma','Use Magma',async node=>{
        const ready=await kit.api('/api/magma');
        if(!ready.ready)throw Error('Magma is offline.');
        if(await kit.save({activeModel:{type:'local'},baseUrl:ready.baseUrl,model:ready.model},node))feedback.textContent='Muse Glimmer · Magma 262K selected.';
      },true));
      if(magma.owned)controls.push(action('stop-magma','Stop Magma',()=>run('stop')));
      else if(!magma.ready && muse)controls.push(action('start-magma','Start Magma',()=>run('start',muse.id),true));
      const items=catalog.map((entry,index)=>{
        const match=installed.find(item=>item.name===entry.file);
        const job=jobs.find(j=>j.id===entry.id);
        const loading=job?.phase==='downloading';
        const detail=[entry.quant,gib(entry.size),entry.url.split('/')[3],entry.note];
        if(loading)detail.unshift((job.bytes/entry.size*100).toFixed(1)+'% downloaded');
        if(job?.error)detail.unshift(job.error);
        return row({id:'market-'+index,title:entry.id,note:detail.join(' · '),marks:entry.id===info.recommended?[badge('Suggested','on')]:[]},
          match?badge('On this PC','on'):loading?action('cancel-download','Cancel',()=>run('cancel',entry.id)):
          action('get-model','Download',()=>run('download',entry.id),entry.id===info.recommended));
      });
      const own=installed.map((item,i)=>row({id:'own-'+i,title:item.name,note:gib(item.size)},[
        action('tune-model','Optimize & load',()=>run('optimize',item.id)),
        runtime.loaded.includes(item.id)&&action('free-model','Unload',async()=>{await kit.api('/api/local-models/'+item.id+'/unload',{method:'POST',body:{}});await update()})
      ]));
      content.replaceChildren(card(row({id:'machine',title:gpu,note:details.join(' · ')},action('refresh-setup','Refresh',()=>update()))),
        section('Magma',card(row({id:'magma',title:'Muse Glimmer · AMD',note:state},controls))),
        section('Model library',note('Downloads come from Hugging Face. Jarvis checks the file size and SHA-256 before adding a model. Each model has its own license.'),card(...items)),
        section('On this PC',note('Optimize & load updates context and GPU layers using the current memory estimate. You can adjust both in Models.'),own.length?card(...own):empty('No GGUF files found.')));
    };
    void update();
  }
};

export const migrate={
  id:'migrate',icon:'plug',title:'Import Hermes',words:'migration skills instructions memories preferences',
  note:'Choose a Hermes profile folder or individual Markdown files. Select exactly what Jarvis should keep.',
  render(kit,body){
    const {content,current,feedback,error}=view(kit,body);
    const results=el('div');
    const read=async entries=>{
      results.replaceChildren();
      const files=[];let total=0,skipped=0;
      for(const file of entries){
        const parts=file.webkitRelativePath.split('/');
        if(!['MEMORY.md','USER.md','SKILL.md','config.yaml'].includes(file.name))continue;
        if(parts.length>1 && !(file.name==='SKILL.md'?parts[1]==='skills':file.name==='config.yaml'?parts.length===2:parts[1]==='memories'||parts.length===2))continue;
        if(file.size>64000||total+file.size>650000||files.length>=120){skipped++;continue}
        total+=file.size;
        let text=await file.text();
        if(file.name==='config.yaml')text=text.split(/\r?\n/).filter(v=>/^\s*(temperature|max_tokens|reasoning_effort):\s*(?:\d+(?:\.\d+)?|auto|low|medium|high)\s*$/.test(v)).join('\n');
        files.push({name:file.name,folder:parts.at(-2),body:text});
      }
      const data=await post(kit,'preview',{files});
      if(!current())return;
      feedback.textContent=data.items.length+' available · '+(skipped+data.skipped.length)+' skipped';
      if(!data.items.length)return results.append(empty('No supported settings, skills or memories found.'));
      const boxes=[];
      const rows=data.items.map((item,index)=>{
        const title=item.skill?.name||item.key||item.kind;
        const text=item.skill?[item.skill.description,item.skill.instructions].join('\n\n'):item.text||String(item.value);
        const input=el('input',{type:'checkbox',attrs:{'aria-label':'Import '+title}});
        boxes.push(input);
        return el('label',{className:'setup-import'},[input,el('div',{},[el('strong',{text:title}),note(text)])]);
      });
      results.replaceChildren(section('Review each item',note('Skills contain instructions. Import only trusted text. Memories and preferences go to Memory for approval. Selected answer settings replace their current values.'),
        card(...rows),line(action('import-hermes','Import selected',async()=>{
          const indices=boxes.flatMap((b,i)=>b.checked?[i]:[]);
          if(!indices.length)throw Error('Select an item first.');
          const done=await post(kit,'import',{id:data.id,indices});
          results.replaceChildren();feedback.textContent=done.added+' imported · '+done.issues.length+' skipped. Review memory proposals in Agent Hub.';
          kit.state.settings=await kit.api('/api/settings');
        },true))));
    };
    const pick=folder=>{
      const picker=el('input',{type:'file',attrs:{hidden:true,multiple:true,webkitdirectory:folder,accept:folder?undefined:'.md,.yaml','aria-label':'Hermes source files'}});
      picker.addEventListener('change',()=>{void read([...picker.files]).catch(error);picker.value=''});
      return [picker,action('pick-hermes'+(folder?'-folder':''),folder?'Choose folder':'Choose files',()=>picker.click(),folder)];
    };
    content.replaceChildren(section('From your computer',card(row({id:'hermes-source',title:'Hermes profile',note:'Reads MEMORY.md, USER.md, SKILL.md and three answer preferences in config.yaml. Credentials, scripts and chat logs stay out.',wide:true},line(...pick(true),...pick(false))))),results);
  }
};

export const whatsapp={
  id:'whatsapp',icon:'answers',title:'WhatsApp',words:'groups messages tasks linked devices QR',
  note:'Choose the groups Jarvis can see. Each outgoing message requires desktop confirmation.',
  leave(){clearTimeout(this.timer)},
  render(kit,body){
    const {content,feedback,current,error}=view(kit,body);
    const inbox=el('div'),editor=el('div'),groups=el('div'),head=el('div');
    content.replaceChildren(head,groups,editor,inbox);
    let previous='',target=null,sequence=0;
    const change=async(path,params={})=>{
      const seq=++sequence;
      clearTimeout(this.timer);
      try{
        const result=await (path?post(kit,'whatsapp/'+path,params):kit.api(prefix+'whatsapp'));
        if(current()&&seq===sequence){
          draw(result);
          if(['linking','online'].includes(result.phase))this.timer=setTimeout(()=>change(),result.phase==='online'?3500:1200);
        }
        return true;
      }catch(e){
        error(e);
        if(current()&&seq===sequence)this.timer=setTimeout(()=>change(),4000);
        return false;
      }
    };
    const edit=(group,message,task=false)=>{
      target=group.id;
      const draft=el('textarea',{className:'set-input setup-composer',attrs:{rows:5,maxlength:4000,'aria-label':task?'Reviewed task':'WhatsApp message'}});
      if(task)draft.value=message.text;
      const go=action(task?'run-assignment':'send-wa',task?'Run reviewed task':'Review & send',async()=>{
        const text=draft.value.trim();
        if(!text)throw Error('Enter text to continue.');
        if(task){
          if(kit.state.streaming)throw Error('Wait for the current task to finish.');
          if(kit.state.settings.activeModel.type==='agent')throw Error('Choose a GGUF, Magma or a connected chat model first.');
          if(kit.ui.modelLabel()!==model)throw Error('The selected model changed. Review this task again.');
          kit.close();
          await kit.ui.runReviewedTask(text);
        }else if(await change('send',{id:group.id,text})){
          feedback.textContent='Sent to '+group.name;editor.replaceChildren();target=null;
        }
      },true);
      const model=kit.ui.modelLabel();
      const extra=message&&!task?action('draft-wa','Draft locally',async()=>{
        const before=draft.value;
        const reply=await post(kit,'whatsapp/draft',{id:message.id});
        if(draft.value===before)draft.value=reply.text;
      }):null;
      editor.replaceChildren(section(task?'Review task':'Write to '+group.name,
        note(task?'Edit the request before running it. This starts a new task with '+model+'. A cloud model may receive the text. No reply is sent to WhatsApp.':
          'Draft locally uses only this message with a local GGUF or Magma. Check the destination and text before sending.'),
        message&&!task&&note(message.name+' · '+message.text),draft,line(extra,action('discard-wa','Cancel',()=>{editor.replaceChildren();target=null}),go)));
      draft.focus();
    };
    const draw=data=>{
      if(!current())return;
      const key=JSON.stringify([data.phase,data.groups,data.qr,data.error]);
      const enabled=data.groups.filter(g=>g.enabled);
      if(!enabled.some(g=>g.id===target)){editor.replaceChildren();target=null}
      if(previous!==key){
        previous=key;
        const online=data.phase==='online',connecting=data.phase==='linking';
        head.replaceChildren(card(row({id:'wa-link',title:online?'Connected':connecting?'Link your phone':'Link a WhatsApp account',
          note:data.error||(online?'New text messages only. Group selections and the last 100 messages are kept in memory until you disconnect or quit.':
            'This unofficial linked-device connector may put your WhatsApp account at risk. Use it only with consent. Jarvis protects link keys using desktop secure storage.'),
          wide:true},line(online?action('refresh-groups','Refresh groups',()=>change('groups')):!connecting&&action('link-wa','Connect WhatsApp',()=>change('connect'),true),
          action('unlink-wa','Disconnect & forget',async()=>{if(await change('disconnect'))feedback.textContent='Local link removed. Check Linked devices on your phone and remove any remaining session.'})))),
          ...(connecting?[note('On your phone open WhatsApp → Linked devices → Link a device. Scan this code privately.')]:[]),
          ...(data.qr?[el('img',{className:'setup-qr',attrs:{alt:'Private WhatsApp pairing QR code',src:data.qr}})]:[]));

        groups.replaceChildren();
        if(online)groups.append(section('Groups',data.groups.length?card(...data.groups.map((g,i)=>
          row({id:'wa-group-'+i,title:g.name,note:'Group ending in '+g.id.split('@')[0].slice(-6)},[
            g.enabled&&action('write-wa','Write',()=>edit(g)),
            toggle('wa-allow-'+i,g.enabled,on=>change('select',{id:g.id,on}),{label:'Allow '+g.name})
          ]))):empty('No groups found. Refresh after joining one.')));
      }
      const messages=data.messages.slice().reverse().flatMap(m=>{
        const g=enabled.find(v=>v.id===m.group);
        return g?[row({id:'wa-'+m.id,title:g.name+' · '+m.name+' · '+new Date(m.time).toLocaleTimeString(),note:m.text,
          marks:m.assigned?[badge('Possible task','on')]:[]},[action('reply-wa','Reply',()=>edit(g,m)),action('task-wa','Review task',()=>edit(g,m,true))])]:[];
      });
      inbox.replaceChildren();
      if(enabled.length)inbox.append(section('Inbox',messages.length?card(...messages):empty('Waiting for new text messages. Earlier history is not imported.')));
    };
    void change();
  }
};
