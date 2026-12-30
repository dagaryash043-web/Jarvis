import {el,button} from './ui.js';
import {createPagePicker,pageFileName,tabLabel} from './page-picker.js';

export function createSidePage(ui){
  const {state,addFiles,showToast,capturePageDraft}=ui;
  const bridge=window.jarvisDesktop;
  if(!bridge?.page)return ()=>{};
  const picker=createPagePicker(ui,bridge);
  const byId=id=>document.getElementById(id);
  const pane=byId('side-page'),nav=byId('browser-nav'),surface=byId('page-surface');
  const field=byId('page-address'),hint=byId('page-hint'),title=byId('page-title');
  const control=name=>pane.querySelector('[data-page="'+name+'"]');
  const strip=byId('page-tabs');
  strip.addEventListener('wheel',event=>{
    if(event.ctrlKey || event.metaKey || event.shiftKey || event.deltaX || strip.scrollWidth<=strip.clientWidth)return;
    event.preventDefault();
    strip.scrollLeft+=event.deltaY*(event.deltaMode===1?16:1);
  },{passive:false});
  const blank={title:'Browser',address:'',loading:false,tabs:[]};
  let tabKey='';
  function renderTabs(next){
    const key=JSON.stringify([next.id,...next.tabs.map(t=>[t.id,t.title,t.address])]);
    if(key===tabKey)return;
    tabKey=key;
    strip.hidden=next.tabs.length<2;
    control('choose-pages').hidden=strip.hidden;
    const focused=strip.contains(document.activeElement)?document.activeElement.dataset:null;
    strip.replaceChildren(...next.tabs.map(tab=>{
      const current=next.id===tab.id,label=tabLabel(tab);
      return el('div',{className:'page-tab'+(current?' current':'')},[
        button('page-control',{dataset:{page:'switch',tab:tab.id},label,title:tab.address||label,
          attrs:{'aria-pressed':String(current)}}),
        button('page-control',{dataset:{page:'dismiss',tab:tab.id},label:'×',title:'Close tab',ariaLabel:'Close '+label})
      ]);
    }));
    if(focused)strip.querySelector('[data-tab="'+focused.tab+'"][data-page="'+focused.page+'"]')?.focus({preventScroll:true});
    strip.querySelector('.current')?.scrollIntoView({inline:'nearest',block:'nearest'});
  }
  let info=blank,editing=false,geometry='',queued=false;
  const findBar=byId('page-find-bar'),find=byId('page-find'),matches=byId('page-matches');
  let token=0;
  function setMatches(match){
    matches.textContent=match?match.count?match.index+' of '+match.count:'No matches':find.value?'…':'';
    control('previous-match').disabled=control('next-match').disabled=!(match?.count>1);
  }
  function openFind(){
    if(control('find').disabled)return;
    findBar.hidden=false;
    control('find').setAttribute('aria-expanded','true');
    find.focus();
    find.select();
  }
  function closeFind(){
    findBar.hidden=true;
    find.value='';
    token++;
    setMatches();
    control('find').setAttribute('aria-expanded','false');
  }
  async function search(forward=true){
    const request={id:info.id,revision:info.revision,text:find.value,token:++token,forward};
    setMatches();
    const reply=await bridge.page('find',request);
    if(request.token===token && reply?.error)matches.textContent='Try again';
  }
  find.addEventListener('input',event=>{if(!event.isComposing)search().catch(e=>showToast(e.message,'error'))});
  find.addEventListener('keydown',event=>{
    if(event.isComposing)return;
    if(event.key==='Escape'){event.preventDefault();control('end-find').click()}
    if(event.key==='Enter'){
      event.preventDefault();
      search(!event.shiftKey).catch(e=>showToast(e.message,'error'));
    }
  });
  pane.addEventListener('keydown',event=>{
    if((event.ctrlKey||event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==='f'){
      event.preventDefault();openFind();
    }
  });
  closeFind();
  nav.hidden=false;
  function syncBounds(){
    queued=false;
    if(pane.hidden)return;
    const overlay=document.querySelector('dialog[open],:popover-open,.menu:not([hidden]):not([popover])');
    const rect=surface.getBoundingClientRect();
    const scale=window.visualViewport?.scale||1;
    const bounds=overlay||info.error||!info.address||document.hidden?null:{
      id:info.id,x:rect.left*scale,y:rect.top*scale,width:rect.width*scale,height:rect.height*scale
    };
    const key=JSON.stringify(bounds);
    if(geometry===key)return;
    geometry=key;
    bridge.page('bounds',bounds).catch(()=>{geometry=''});
  }
  function schedule(){
    if(queued||pane.hidden)return;
    queued=true;
    requestAnimationFrame(syncBounds);
  }
  new ResizeObserver(schedule).observe(surface);
  new MutationObserver(schedule).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open','hidden']});
  for(const event of ['toggle','visibilitychange','transitionend'])document.addEventListener(event,schedule,true);
  window.addEventListener('resize',schedule);
  function refresh(next){
    if(next.id!==info.id || next.revision!==info.revision || next.error)closeFind();
    if(next.id!==info.id){editing=false;geometry=''}
    renderTabs(next);
    info=next;
    if(!editing)field.value=next.address;
    title.textContent=next.loading?'Loading…':next.title||'Browser';
    control('back').disabled=!next.back;
    control('forward').disabled=!next.forward;
    const reload=control('reload');
    reload.disabled=!next.address;
    reload.textContent=next.loading?'×':'↻';
    reload.title=next.loading?'Stop loading':'Reload';
    reload.setAttribute('aria-label',reload.title);
    control('excerpt').disabled=!next.address || next.loading || !!next.error;
    control('find').disabled=control('excerpt').disabled;
    if(next.openFind)openFind();
    if(next.match?.token===token)setMatches(next.match);
    hint.textContent=next.error || (next.address?'':'Open a link from chat or enter a URL. Searches use DuckDuckGo.');
    schedule();
  }
  bridge.onPageState(next=>{if(!pane.hidden)refresh(next)});
  function show(){
    pane.hidden=false;
    nav.setAttribute('aria-expanded','true');
    nav.classList.add('is-active');
    schedule();
  }
  field.addEventListener('input',()=>{editing=true});
  field.addEventListener('focus',()=>field.select());
  field.addEventListener('keydown',event=>{
    if(event.key==='Escape'){editing=false;field.value=info.address;field.blur()}
  });
  byId('page-address-form').addEventListener('submit',event=>{
    event.preventDefault();
    const raw=field.value.trim();
    if(!raw)return;
    let url=raw;
    if(/^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(raw))url='http://'+raw;
    else if(!/^https?:\/\//i.test(raw)){
      if(/^[\w.-]+\.[\w-]+(:\d+)?([/?#]\S*)?$/i.test(raw))url='https://'+raw;
      else if(/^[a-z][a-z0-9+.-]*:/i.test(raw))return showToast('Enter an HTTP or HTTPS address.','error');
      else url='https://duckduckgo.com/?q='+encodeURIComponent(raw);
    }
    pageControl('go',url).catch(e=>showToast(e.message,'error'));
  });
  // Only a deliberate click in a reply opens a page. Login and download
  // flows keep their existing destinations. Ctrl-click opens externally.
  document.addEventListener('click',event=>{
    if(event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
    const link=event.target.closest('.message-body a[href]:not([download])');
    if(!link || !/^https?:$/.test(link.protocol) || link.origin===location.origin)return;
    event.preventDefault();
    pageControl('source',link.href).catch(e=>showToast(e.message,'error'));
  });
  async function pageControl(op,url){
    if(op==='find')return openFind();
    if(op==='end-find'){closeFind();control('find').focus();return search()}
    if(op==='next-match' || op==='previous-match')return search(op==='next-match');
    if(['choose-pages','choose-again','review-pages','add-pages','cancel-pages'].includes(op))return picker(op,info.tabs);
    if(op==='toggle'){
      if(!pane.hidden)return pageControl('close');
      show();field.focus();return;
    }
    if(op==='close'){
      pane.hidden=true;
      nav.setAttribute('aria-expanded','false');
      nav.classList.remove('is-active');
      geometry='';editing=false;refresh(blank);
      await bridge.page('close');nav.focus();return;
    }
    if(op==='go'||op==='source'){
      show();
      editing=false;field.value=url;
      geometry='';
    }
    const assistant=state.screen==='assistants';
    const chatKey=assistant?'currentAssistantChat':'currentChat';
    const chat=state[chatKey];
    if(op==='excerpt' && !['chat','assistants'].includes(state.screen))return showToast('Return to a chat to attach text.');
    const draft=op==='excerpt' && capturePageDraft(assistant);
    const result=await bridge.page(op==='reload' && info.loading?'stop':op,
      op==='excerpt'?{id:info.id,address:info.address,revision:info.revision}:url);
    if(result?.error){
      field.value=info.address;
      if(!info.address)hint.textContent=result.error;
      return showToast(result.error,'error');
    }
    if(op==='new')field.focus();
    if(op==='excerpt' && result?.text){
      if(pane.hidden || !draft.current() || chat!==state[chatKey] || state.screen!==(assistant?'assistants':'chat'))return;
      const name=pageFileName(result,new Set(draft.files.map(file=>file.name.toLowerCase())));
      const file=new File([result.text],name,{type:'text/plain'});
      addFiles(assistant,[file]);
      if(result.truncated)showToast('Page text shortened to 32,000 characters.');
      byId(assistant?'assistant-prompt':'prompt').focus();
    }
  }
  return pageControl;
}
