'use strict';

const {WebContentsView,session}=require('electron');
const {randomUUID}=require('node:crypto');

// This is a manual, temporary browser. It gets neither Jarvis's preload nor
// the cookies, permissions or download handlers of the application session.
module.exports=function sideBrowser(owner,appUrl){
  const appPort=new URL(appUrl).port;
  const pages=new Map();
  let active=null, isolated=null,sequence=0;
  function address(input){
    if(typeof input!=='string' || !input.trim() || input.length>8192)return null;
    try{
      const url=new URL(input);
      if(!['https:','http:'].includes(url.protocol) || url.port===appPort || url.username || url.password)return null;
      return url.href;
    }catch{return null}
  }
  function describe(page){
    const tab=page?.view?.webContents;
    const live=tab && !tab.isDestroyed();
    const url=live && !page.error && address(tab.getURL()) || page?.attempted || '';
    return {id:page?.id,revision:page?.revision,address:url,error:page?.error||'',
      title:live?tab.getTitle().slice(0,220):'',loading:!!live && tab.isLoadingMainFrame(),
      back:!!live && tab.navigationHistory.canGoBack(),forward:!!live && tab.navigationHistory.canGoForward()};
  }
  function report(openFind=false){
    if(owner.isDestroyed() || owner.webContents.isDestroyed())return;
    owner.webContents.send('jarvis:page-state',{...describe(active),tabs:Array.from(pages.values(),describe),
      openFind,match:active?.find?.result});
  }
  function clearFind(page){
    if(!page?.find)return;
    page.find=null;
    if(!page.view.webContents.isDestroyed())page.view.webContents.stopFindInPage('clearSelection');
  }
  function select(page){
    if(active!==page){
      clearFind(active);
      active?.view?.setVisible(false);
      active=page;
      if(page)page.used=++sequence;
    }
    report();
  }
  function discard(page){
    pages.delete(page.id);
    const view=page.view;
    if(!view)return;
    if(!owner.isDestroyed())owner.contentView.removeChildView(view);
    if(!view.webContents.isDestroyed())view.webContents.close({waitForBeforeUnload:false});
  }
  function close(){
    active=null;
    const storage=isolated;
    isolated=null;
    if(storage){
      // Keep the navigation guard in force until the last view is gone.
      const tabs=[...pages.values()].map(p=>p.view?.webContents).filter(t=>t && !t.isDestroyed());
      const clear=()=>{
        storage.webRequest.onBeforeRequest(null);
        void storage.clearStorageData().catch(()=>{});
      };
      let pending=tabs.length;
      if(!pending)clear();
      for(const tab of tabs)tab.once('destroyed',()=>{if(!--pending)clear()});
    }
    for(const page of pages.values())discard(page);
  }
  function newPage(){
    const page={id:randomUUID(),revision:0,attempted:'',error:'',used:0,view:null};
    pages.set(page.id,page);
    return page;
  }
  function temporarySession(){
    const isolated=session.fromPartition('jarvis-page-'+randomUUID(),{cache:false});
    isolated.setPermissionRequestHandler((_wc,_perm,answer)=>answer(false));
    isolated.setPermissionCheckHandler(()=>false);
    isolated.on('will-download',event=>event.preventDefault());
    isolated.webRequest.onBeforeRequest((request,done)=>{
      const localAsset=request.resourceType!=='mainFrame' && /^(blob:|data:|about:blank)/i.test(request.url);
      done({cancel:!localAsset && !address(request.url)});
    });
    return isolated;
  }
  function create(page){
    isolated??=temporarySession();
    const view=page.view=new WebContentsView({webPreferences:{
      session:isolated,sandbox:true,nodeIntegration:false,contextIsolation:true,
      webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,
      disableDialogs:true,navigateOnDragDrop:false
    }});
    view.setVisible(false);
    owner.contentView.addChildView(view);
    const tab=view.webContents;
    tab.on('before-input-event',(event,input)=>{
      if(active!==page || input.type!=='keyDown' || !(input.control||input.meta) ||
        input.alt || input.shift || input.key.toLowerCase()!=='f')return;
      event.preventDefault();
      owner.webContents.focus();
      report(true);
    });
    tab.on('found-in-page',(_event,result)=>{
      if(page!==active || page.find?.request!==result.requestId || !result.finalUpdate)return;
      page.find.result={index:result.activeMatchOrdinal,count:result.matches,token:page.find.token};
      report();
    });
    tab.setWindowOpenHandler(({url,disposition})=>{
      if(active===page && address(url) && ['foreground-tab','background-tab'].includes(disposition)){
        const version=page.revision;
        setImmediate(()=>{
          if(active!==page || page.revision!==version || owner.isDestroyed())return;
          const next=newPage();
          if(disposition==='foreground-tab')select(next);
          navigate(url,next);
        });
      }
      return {action:'deny'};
    });
    const guard=(event,url)=>{if(!address(event.url||url))event.preventDefault()};
    tab.on('will-navigate',guard);
    tab.on('will-redirect',guard);
    tab.on('did-start-navigation',(_e,url,_inPlace,main)=>{
      if(!main || !pages.has(page.id))return;
      clearFind(page);
      page.revision++;
      page.attempted=address(url)||page.attempted;
      page.error='';
      report();
    });
    tab.on('did-fail-load',(_e,code,_desc,_url,main)=>{
      if(!main || code===-3 || !pages.has(page.id))return;
      page.error='Could not load this page. Check the address and try again.';
      report();
    });
    tab.on('render-process-gone',()=>{
      if(!pages.has(page.id))return;
      page.error='The page stopped responding. Reload to try again.';
      report();
    });
    for(const event of ['did-navigate','did-navigate-in-page','page-title-updated','did-stop-loading','did-start-loading']){
      tab.on(event,()=>{if(pages.has(page.id))report()});
    }
  }
  function navigate(value,page=active){
    const url=address(value);
    if(!url)return {error:'Enter an HTTP or HTTPS address outside Jarvis.'};
    if(!page)select(page=newPage());
    if(!page.view)create(page);
    const tab=page.view.webContents;
    page.attempted=url;
    page.error='';
    page.revision++;
    tab.loadURL(url).catch(e=>{
      if(e.code==='ERR_ABORTED' || !pages.has(page.id) || page.attempted!==url)return;
      page.error='Could not open the page. Check the address and try again.';
      report();
    });
    return {};
  }
  async function action(operation,arg){
    if(operation==='close'){close();return {}}
    if(operation==='new'){select(newPage());return {}}
    if(operation==='source'){
      const url=address(arg);
      if(!url)return {error:'Enter an HTTP or HTTPS address outside Jarvis.'};
      const existing=[...pages.values()].find(item=>!item.error && describe(item).address===url);
      if(existing){select(existing);return {}}
      if(active?.view)select(newPage());
      return navigate(url);
    }
    if(operation==='switch' || operation==='dismiss'){
      const page=pages.get(arg);
      if(!page)return {error:'This tab is no longer open.'};
      if(operation==='switch'){select(page);return {}}
      if(pages.size===1){close();report();return {}}
      if(page===active)select([...pages.values()].filter(other=>other!==page).sort((a,b)=>b.used-a.used)[0]||null);
      discard(page);
      report();
      return {};
    }
    if(operation==='go')return navigate(arg);
    if(operation==='pages')return readPages(arg);
    const view=active?.view;
    if(!view)return {};
    const tab=view.webContents;
    if(operation==='find'){
      if(arg?.id!==active.id || arg.revision!==active.revision || typeof arg.text!=='string' ||
        arg.text.length>300 || !Number.isSafeInteger(arg.token) || tab.isLoadingMainFrame() || active.error)
        return {error:'Wait for this page to finish loading.'};
      if(!arg.text){clearFind(active);return {}}
      const fresh=active.find?.text!==arg.text;
      const request=tab.findInPage(arg.text,{forward:arg.forward!==false,findNext:fresh});
      active.find={request,text:arg.text,token:arg.token};
      return {};
    }
    if(operation==='bounds'){
      if(arg && arg.id!==active.id)return {};
      if(!arg){view.setVisible(false);return {}}
      const zoom=owner.webContents.getZoomFactor();
      const [x,y,width,height]=[arg.x,arg.y,arg.width,arg.height].map(n=>n*zoom);
      const [w,h]=owner.getContentSize();
      if(![x,y,width,height].every(Number.isFinite)||x<0||y<0||width<1||height<1||x+width>w+2||y+height>h+2){
        view.setVisible(false);
        return {};
      }
      view.setBounds({x:Math.round(x),y:Math.round(y),width:Math.round(width),height:Math.round(height)});
      view.setVisible(true);
    }
    if(operation==='back' && tab.navigationHistory.canGoBack())tab.navigationHistory.goBack();
    if(operation==='forward' && tab.navigationHistory.canGoForward())tab.navigationHistory.goForward();
    if(operation==='reload'){
      if(active.error)return navigate(active.attempted);
      tab.reload();
    }
    if(operation==='stop')tab.stop();
    if(operation==='excerpt'){
      if(arg?.id!==active.id || arg.revision!==active.revision)return {error:'The page changed. Try again.'};
      const {items,error}=await readPages([arg],true);
      return error?{error}:items[0];
    }
    return {};
  }
  async function readPages(refs,selection=false){
    if(!Array.isArray(refs) || !refs.length || refs.length>8 || new Set(refs.map(ref=>ref?.id)).size!==refs.length)
      return {error:'Select one to eight different pages.'};
    const current=active,stamp=sequence;
    const valid=ref=>{
      const page=pages.get(ref?.id),tab=page?.view?.webContents;
      return current===active && stamp===sequence && tab && !tab.isDestroyed() && page.revision===ref.revision &&
        !page.error && !tab.isLoadingMainFrame() && address(tab.getURL()) && tab.getURL()===ref.address;
    };
    const stale={error:'A page changed. Check the tabs and try again.'};
    if(!refs.every(valid))return stale;
    let timeout;
    try{
      const reads=Promise.all(refs.map(async ref=>{
        const tab=pages.get(ref.id).view.webContents;
        // Request only rendered text. Don't inspect cookies, history or
        // selected input values. Never interpolate page or user strings.
        const result=await tab.executeJavaScriptInIsolatedWorld(1001,[{code:`(()=>{
          const selection=${selection?'window.getSelection()?.toString().trim()':"''"};
          if(selection && (document.activeElement?.matches('input,textarea') || document.activeElement?.isContentEditable))
            return {editing:true};
          const body=selection || document.body?.innerText.trim() || '';
          return {text:body.slice(0,32000),selected:!!selection,truncated:body.length>32000};
        })()`}]);
        return {...result,host:new URL(ref.address).hostname};
      }));
      const items=await Promise.race([reads,new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),10000)})]);
      if(!items)return {error:'A page did not respond. Try fewer tabs or reload it.'};
      if(!refs.every(valid))return stale;
      if(items.some(item=>item.editing))return {error:'Select page text outside the form first.'};
      if(items.some(item=>!item.text))return {error:'A selected page has no readable text.'};
      return {items};
    }catch{return stale}
    finally{clearTimeout(timeout)}
  }
  return {action,close};
};
