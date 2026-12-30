import { el, button } from './ui.js';

function step(label,command,options={}) {
  return button('browse-step',{label,dataset:{command},...options});
}

function controlRow(item) {
  const {number,label,type,href,options,editable,newTab,state,selected}=item;
  const name=number+' · '+label;
  const row=el('div',{className:'browse-row',dataset:{control:number}});
  if(state){
    const on=state==='true',radio=type==='radio';
    row.append(el('span',{className:'browse-label',text:name+' · '+type+' · '+(on?'Checked':state==='mixed'?'Mixed':'Unchecked')}));
    row.append(step(on&&!radio?'Uncheck':'Check',(on&&!radio?'uncheck ':'check ')+number,{disabled:on&&radio}));
    if(state==='mixed'&&!radio)row.append(step('Uncheck','uncheck '+number));
  }else if (editable || options) {
    row.append(el('span',{className:'browse-label',text:name}));
    if (editable) {
      row.append(el('input',{type:'text',attrs:{autocomplete:'off','aria-label':label,
        maxlength:4000,placeholder:'Public text only'}}),
        step('Fill','fill '+number),step('Clear','clear '+number,{title:'Empty this field on the website'}),
        step('Press Enter','enter '+number,{title:'Submit the field on the website'}));
    } else {
      row.append(el('select',{attrs:{'aria-label':label}},options.map(text=>el('option',{text,attrs:{value:text,selected:text===selected}}))),
        step('Select','select '+number));
    }
  } else {
    if (type==='file') {
      row.append(el('span',{className:'browse-label',text:name}),el('input',{type:'text',attrs:{'aria-label':label+' workspace file',maxlength:120,placeholder:'Workspace file, such as report.pdf'}}),step('Upload','upload '+number));
      return row;
    }
    row.append(step(name,'click '+number,{title:href || label,className:'browse-target'}));
    if(href)row.append(step('Save file','download '+number,{title:'Save the file behind this link to the Jarvis workspace'}));
    if(href && !newTab)row.append(step('New tab','new '+number,{title:'Open '+label+' in a new tab'}));
    else row.append(el('span',{className:'browse-type',text:newTab?'Opens a new tab':type}));
  }
  return row;
}

export function browseCommand(button) {
  const {command}=button.dataset;
  if (command.startsWith('focus ')) {
    const section=button.closest('.browse-card').querySelector('.browse-controls');
    section.open=true;
    const row=section.querySelector('[data-control="'+Number(command.slice(6))+'"]');
    row?.querySelector('input, select')?.focus();
    return null;
  }
  const field=button.parentElement.querySelector('input, select');
  if (command.startsWith('enter ') && field?.value) {
    throw new Error('Choose Fill to update the website first, then press Enter.');
  }
  let value='';
  if (command==='new' || /^(?:fill|find|wait|select|upload)\b/.test(command)) {
    value=field.value.trim();
    if(command==='new'){
      if(!/^https?:\/\/\S+$/i.test(value)||!URL.canParse(value)||new URL(value).username||new URL(value).password){
        field.focus();
        throw new Error('Enter a public http:// or https:// address without credentials.');
      }
    }
    if (!value) {
      field.focus();
      throw new Error('Enter text or choose an option first.');
    }
  }
  return {text:'/browse '+command+(value?' '+value:''),pageId:button.closest('.browse-card').dataset.page};
}

function pageImage(view) {
  const image=el('img',{className:'browse-image',attrs:{src:view.image,width:1280,height:850,
    alt:'Website preview. Use the highlighted controls or the list below to interact.'}});
  const frame=el('div',{className:'browse-frame'},[image]);
  for (const {number,label,editable,options,box} of view.controls) {
    if (!Array.isArray(box) || box.length!==4 || !box.every(n=>Number.isFinite(n) && n>=0 && n<=1)) continue;
    const hit=step('',(editable || options?'focus ':'click ')+number,{
      className:'browse-hit',title:number+' · '+label,ariaLabel:label,attrs:{tabindex:'-1'}
    });
    const [left,top,width,height]=box.map(n=>100*n+'%');
    Object.assign(hit.style,{left,top,width,height});
    frame.append(hit);
  }
  return frame;
}

// A saved message has only an opaque view ID and host. The screenshot, text
// and buttons below exist while the matching browser session is available.
export async function showBrowser(parent,info,api,signal,scroll) {
  const card=el('section',{className:'browse-card',dataset:{page:info.id},attrs:{'aria-label':'Browser preview'}});
  parent.append(card);
  const closed=()=>card.replaceChildren(el('span',{className:'browse-note',text:'Page closed · '+info.host}));
  let view;
  try { view=await api('/api/browser/'+encodeURIComponent(info.id),{signal}); }
  catch {
    if (!signal.aborted) card.append(el('span',{className:'browse-note',text:'Preview unavailable. Use /browse read to try again.'}));
    return;
  }
  if (signal.aborted || !card.isConnected) return;
  if (!view.active || Date.now()>=view.expiresAt) return closed();
  const expire=setTimeout(closed,view.expiresAt-Date.now());
  signal.addEventListener('abort',()=>{clearTimeout(expire);closed()},{once:true});
  const nearBottom=scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<80;
  const heading=el('div',{className:'browse-heading'},[
    el('div',{},[el('strong',{text:view.title || info.host}),el('span',{text:view.url,title:view.url})]),
    step(view.tabs?.length>1?'Close all tabs':'Close page','close')
  ]);
  const tools=el('div',{className:'browse-tools'},[
    step('Back','back'),step('Forward','forward'),step('Read page','read',{title:'Update the view without reloading'}),
    step('Up','up',{disabled:!view.canUp}),step('Down','down',{disabled:!view.canDown}),
    el('span',{text:view.position+'%',title:'Page position'}),
    ...(window.jarvisDesktop?[step('Sign in','sign in',{title:'Open a window to sign in to this site yourself'})]:[])
  ]);
  card.append(heading,tools);
  if (view.needsRead) {
    for (const button of tools.querySelectorAll('button')) button.disabled=button.dataset.command!=='read';
    card.append(el('span',{className:'browse-note',text:'Choose Read page to check the current controls before continuing.'}));
    return;
  }
  if(view.tabs?.length){
    const tabs=el('div',{className:'browse-tabs',attrs:{role:'group','aria-label':'Open browser tabs'}});
    for(const {id,host,title,active} of view.tabs){
      tabs.append(step(id+' · '+(title || host),'tab '+id,{
        disabled:active,title:(active?'Current tab ':'Switch to tab ')+id+' · '+host+(title?' · '+title:''),attrs:{'aria-current':active?'page':null}
      }));
    }
    if(view.tabs.length>1)tabs.append(step('Close tab','close tab',{title:'Close the current tab only'}));
    const address=el('input',{type:'url',attrs:{'aria-label':'New tab address',autocomplete:'off',maxlength:4096,placeholder:'https://example.com'}});
    const open=step('New tab','new');
    address.addEventListener('keydown',event=>{
      if(event.key==='Enter' && !event.isComposing){event.preventDefault();open.click();}
    });
    card.insertBefore(tabs,tools);
    const current=tabs.querySelector('[aria-current="page"]');
    if(current)tabs.scrollLeft=Math.max(0,current.offsetLeft-tabs.offsetLeft-(tabs.clientWidth-current.offsetWidth)/2);
    card.append(el('div',{className:'browse-row browse-address'},[address,open]));
  }
  if (view.image?.startsWith('data:image/jpeg;base64,')) {
    card.append(pageImage(view));
  }
  const find=el('div',{className:'browse-row'},[
    el('input',{type:'search',attrs:{'aria-label':'Find on page',maxlength:250,placeholder:'Find on page'}}),step('Find','find'),
    step('Wait for text','wait',{title:'Wait up to 12 seconds for this text to appear'})
  ]);
  find.firstElementChild.addEventListener('keydown',event=>{
    if (event.key==='Enter' && !event.isComposing) {event.preventDefault();find.querySelector('[data-command="find"]').click()}
  });
  card.append(find);
  const controls=el('details',{className:'browse-controls',attrs:{open:view.controls.length>0 && view.controls.length<=5}},[
    el('summary',{text:'Page controls ('+view.controls.length+')'}),
    el('div',{className:'browse-list'},view.controls.map(controlRow))
  ]);
  const text=el('details',{className:'browse-text'},[
    el('summary',{text:'Visible text'}),el('pre',{text:view.text || 'No visible text found.'})
  ]);
  card.append(controls,text,el('span',{className:'browse-note',
    text:'Tabs share this chat’s isolated session. All tabs close after 10 minutes of inactivity. '+(view.signedIn?.length?'Signed in to '+view.signedIn.join(', ')+'. Every step on this page asks first.':'Use public information only.')}));
  if (nearBottom) scroll.scrollTop=scroll.scrollHeight;
}
