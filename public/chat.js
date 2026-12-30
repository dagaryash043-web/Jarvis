import { planMessage, planOf } from './skill-commands.js';
import { createTaskQuestions, runsTasks, spentLine, spentText, taskProblem } from './cloud-tasks.js';
import { el, button } from './ui.js';
import { createHistory } from './history.js';
import { createExcerpts } from './excerpts.js';
import { sourceFollowup } from './source-followup.js';
import { codeFollowup } from './code-followup.js';
import { createDrafts } from './drafts.js';
import { createMentions, chosenPaths, takesFiles } from './mentions.js';
import { createQueue } from './queue.js';
import { chatFileName, chatMarkdown, downloadText } from './chat-export.js';
import { createSavedFiles, downloadLink, savedFileUrl } from './saved-files.js';
import { analysisCard } from './analysis.js';
import { changesCard } from './folder-history.js';
import { createJoin } from './join.js';
import { browseCommand, showBrowser } from './browser.js';
import { setMarkdown, setPlainText } from './markdown.js';
import { elapsed, enterNew, flash, keepPlace, stepTitle, streamMarkdown, swapPart, syncSteps } from './motion.js';

const tableFile = file => /\.(?:csv|tsv|xlsx)$/i.test(file.name);

function projectCard(info,canRepair) {
  const mobile=info.view==='mobile';
  // Preserve literal arguments through the /apptest parser, including
  // empty strings, Windows paths, spaces and both kinds of quotes.
  const quote=value=>/^[\w@:/.,=+{}-]+$/.test(value)?value:"'"+value.replaceAll("'","'\"'\"'")+"'";
  const command=info.app && [info.app.program,...info.app.args.map(quote)].join(' ');
  const heading=el('div',{className:'preview-heading'},[
    el('strong',{text:(info.app?'App · ':'')+info.file,title:info.title}),
    el('span',{text:(mobile?'Phone':'Desktop')+' · '+(info.image?info.width+' × '+info.height:'No screenshot')})
  ]);
  const card=el('section',{className:'project-preview',dataset:{scope:info.scope,file:info.file,view:info.view,command},
    attrs:{'aria-label':'Project preview'}},[heading]);
  if (/^[a-f0-9-]{36}\.jpg$/.test(info.image)) {
    const href='/api/project-previews/'+info.image;
    card.append(el('a',{className:'preview-snapshot',attrs:{href,download:'preview-'+info.view+'.jpg',title:'Download screenshot'}},[
      el('img',{attrs:{src:href,loading:'lazy',alt:'Screenshot of '+(info.title||info.file),width:info.width,height:info.height}})
    ]));
  }
  const results=el('div',{className:'preview-results'});
  for (const item of info.results) {
    results.append(el('div',{className:item.passed?'':'preview-error',
      text:(item.passed?'✓ ':'Failed · ')+item.line+(item.reason?' — '+item.reason:'')}));
  }
  if (info.issues.length) {
    results.append(el('details',{attrs:{open:true}},[
      el('summary',{text:'Page issues ('+info.issues.length+')',className:'preview-error'}),
      ...info.issues.map(text=>el('div',{text}))
    ]));
  }
  if (info.responses?.length) {
    results.append(el('details',{className:'app-responses'},[
      el('summary',{text:'Server responses ('+info.responses.length+')'}),
      ...info.responses.map(({method,path,status,checked})=>button('add-preview-step',{
        label:(checked?'✓ ':'')+status+' · '+method+' '+path,
        className:status>=400 && !checked?'preview-error':'',
        title:'Add this response check to the test',
        ariaLabel:'Add check for '+method+' '+path+' returning '+status,
        dataset:{step:'response '+method+' '+path+' '+status}
      }))
    ]));
  }
  if (info.live?.length) {
    results.append(el('details',{className:'app-sockets'},[
      el('summary',{text:'WebSocket activity ('+info.live.length+')'}),
      ...info.live.map(({id,kind,path,code,format,bytes,checked})=>{
        const step='socket '+kind+' '+path+(code?' '+code:'');
        const detail=format?' · '+format+' · '+bytes+' B':code?' · '+code:'';
        return button('add-preview-step',{
          label:(checked?'✓ ':'')+'#'+id+' · '+kind+' '+path+detail,
          title:'Add this WebSocket check to the test',
          ariaLabel:'Add check for '+step,
          dataset:{step}
        });
      }),
      el('div',{text:'Click an event to check it. Append exact text to a sent or received step to check the message.'})
    ]));
  }
  const editor=el('textarea',{className:'text-input',attrs:{'aria-label':'Preview test steps',maxlength:12000,
    rows:Math.min(7,Math.max(3,info.steps.split('\n').length)),spellcheck:'false',placeholder:'click Add\nexpect Total 1'}});
  editor.defaultValue=info.steps;
  const add=el('div',{className:'preview-actions'});
  for (const item of info.controls) {
    const op=item.state?(item.state==='true' && item.type!=='radio'?'uncheck':'check'):
      item.type==='select-one'?'select':/^(?:text|textarea|search|email|url|tel|number|date)$/.test(item.type)?'fill':'click';
    const action=(name,suffix='')=>button('add-preview-step',{label:name+' '+item.name,className:'preview-text',
      disabled:item.disabled&&!name.startsWith('expect-'),dataset:{step:name+' '+item.name+suffix},title:'Add this step to the test'});
    add.append(action(op,['fill','select'].includes(op)?' = ':''));
    if(item.state)add.append(action(op==='uncheck'?'expect-unchecked':'expect-checked'));
    else if(op==='select')add.append(action('expect-selected',' = '));
    else if(op==='fill')add.append(action('expect-value',' = '));
  }
  add.append(button('add-preview-step',{label:'Expect text',className:'preview-text',dataset:{step:'expect '}}));
  card.append(results,el('div',{className:'preview-editor'},[
    el('strong',{text:'Test steps'}),add,editor,
    el('div',{text:info.app?'Each run restarts the app. Try “response POST /api/items 201” or “socket received /live pong”. Use test data.':'One step per line. Use test data. Each run starts with a fresh page.'}),
    el('div',{className:'preview-actions'},['desktop','mobile'].map(view=>button('preview-project',{
      label:view==='desktop'?'Run on desktop':'Run on phone',className:'secondary-button small-button',dataset:{view}
    })))
  ]));
  if (canRepair && info.failed) {
    card.querySelector('.preview-editor').append(el('div',{className:'preview-actions'},[
      button('preview-project',{label:'Fix and retest',className:'secondary-button small-button',
        dataset:{repair:info.id||info.image.slice(0,-4)}}),
      el('span',{text:info.app?'The local model can edit this project and rerun its server command using your current permissions.':'The local model can edit project files using your current permissions.'})
    ]));
  }
  return card;
}

function conditionControls(message,{kind,days,fahrenheit,options,needsCity,location,city:suggestion}){
  const panel=el('div',{className:'source-options weather-options'});
  const add=(label,mode=kind,period=days,imperial=fahrenheit,index='')=>{
    const control=button('check-conditions',{className:'secondary-button small-button',label,
      dataset:{id:message.id,mode,period,scale:imperial?'F':'C',index}});
    panel.append(control);
    return control;
  };
  if(needsCity){
    const city=el('input',{className:'text-input',attrs:{'aria-label':'City or postal code',placeholder:'City or postal code',maxlength:80}});
    if(suggestion)city.value=suggestion;
    panel.append(city);
    const lookup=add('Look up');
    city.addEventListener('keydown',event=>{
      if(event.key==='Enter' && !event.isComposing){event.preventDefault();lookup.click();}
    });
  }else if(options){
    options.forEach(({label},index)=>add(label,kind,days,fahrenheit,index));
  }else if(location){
    add('Refresh');
    if(kind==='weather'){
      if(days!=='today')add('Today',kind,'today');
      if(days!=='tomorrow')add('Tomorrow',kind,'tomorrow');
      if(days!=='week')add('7 days',kind,'week');
      add(fahrenheit?'Show °C':'Show °F',kind,days,!fahrenheit);
      add('Air quality','aqi','today');
    }else add('Weather','weather','today');
  }
  return panel;
}

function symbolControls(message,refs){
  const select=el('select',{className:'text-input',attrs:{'aria-label':'Code symbol'}},
    refs.symbols.map(name=>el('option',{text:name,attrs:{value:name}})));
  if(refs.focus)select.value=refs.focus;
  return el('div',{className:'source-options symbol-controls'},[
    select,...['definition','calls'].map(mode=>button('navigate-code',{
      className:'secondary-button small-button',dataset:{id:message.id,mode},
      label:mode==='calls'?'Find callers':'Find definition',
      title:'Search current JavaScript and TypeScript in '+(refs.directory||'the original folder')
    })),
    refs.next && button('navigate-code',{className:'secondary-button small-button',
      label:'More matches for '+refs.focus,dataset:{id:message.id,mode:refs.next.mode,more:refs.focus}})
  ]);
}

function sourceQuestion(message,links) {
  const panel=el('details',{className:'source-question'},[el('summary',{text:'Ask about sources'})]);
  const question=el('textarea',{className:'text-input',attrs:{rows:2,maxlength:500,
    'aria-label':'Question about selected sources',placeholder:'What do these sources say about…'}});
  const choices=el('div',{className:'source-picks'});
  const items=[];
  for(const [number] of links){
    const source=message.sources[number-1];
    const cached=!!(source.readAt && source.quotes?.length);
    const box=el('input',{type:'checkbox',attrs:{value:number,checked:true}});
    const host=new URL(source.url).hostname.replace(/^www\./,'');
    choices.append(el('label',{title:source.url},[box,
      el('span',{text:'['+number+'] '+(source.title||host)+' · '+host+(cached?' · Saved':'')})]));
    items.push({box,cached});
  }
  const mode=el('select',{className:'text-input',attrs:{'aria-label':'Source access'}},[
    el('option',{text:'Saved passages only',attrs:{value:'saved'}}),
    el('option',{text:'Read selected pages online',attrs:{value:'refresh'}})
  ]);
  mode.value=items.some(item=>item.cached)?'saved':'refresh';
  const ask=button('ask-sources',{label:'Ask local model',className:'secondary-button small-button',dataset:{id:message.id}});
  const note=el('div',{className:'source-note',attrs:{role:'status'}});
  function update(){
    const selected=items.filter(item=>item.box.checked);
    const missing=mode.value==='saved' && selected.some(item=>!item.cached);
    ask.disabled=!question.value.trim() || !selected.length || missing;
    note.textContent=!selected.length?'Select at least one source.':missing?'Uncheck pages without saved passages or switch to online reading.':
      mode.value==='saved'?'Uses only the quotations saved with this answer. No web requests.':
      'Opens the selected links under your web permissions. Your question stays with the local model.';
  }
  panel.append(choices,question,el('div',{className:'source-options'},[mode,ask]),note);
  panel.addEventListener('input',update);
  panel.addEventListener('toggle',()=>{if(panel.open)question.focus()});
  update();
  return panel;
}

function webSources(message,content) {
  const sources=el('div',{className:'web-sources',text:'Web sources'});
  const details=el('details',{className:'source-passages'},[el('summary',{text:'Supporting passages'})]);
  const links=new Map();
  for (const [index,source] of message.sources.entries()) {
    if (!URL.canParse(source.url)) continue;
    const url=new URL(source.url);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) continue;
    const number=index+1,site=url.hostname.replace(/^www\./,'');
    const link=text=>el('a',{text,title:source.title,attrs:{href:url.href,target:'_blank',rel:'noopener noreferrer'}});
    sources.append(link('['+number+'] '+site));
    links.set(number,link);
    if (Array.isArray(source.quotes) && source.readAt) {
      const when=new Date(source.readAt).toLocaleString();
      details.append(el('section',{},[
        link('['+number+'] '+(source.title||site)),
        el('div',{className:'source-time',text:site+' · Read '+when}),
        ...source.quotes.map(text=>el('blockquote',{text})),
        !source.quotes.length && el('span',{text:'No finding cites this page.'})
      ]));
    }
  }
  // Link only printed citation numbers to the server's actual result URLs.
  // Avoid parsing untrusted page text or altering existing links and code.
  if (details.childElementCount>1) {
    const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT),nodes=[];
    for(let node=walker.nextNode();node;node=walker.nextNode()) {
      if (!node.parentElement.closest('a,code,pre') && /\[\d+\]/.test(node.data)) nodes.push(node);
    }
    for (const node of nodes) {
      const parts=node.data.split(/(\[\d+\])/g);
      node.replaceWith(...parts.map((value,i)=>i%2?links.get(Number(value.slice(1,-1)))?.(value)||value:value));
    }
    sources.append(details);
    if(message.id && message.lookup && !message.stopped && !message.streaming &&
      message.sources.every(s=>s.readAt && Array.isArray(s.quotes))){
      sources.append(el('span',{className:'research-downloads'},[
        'Download report',
        ...['pdf','docx'].map(format=>button('download-research',{
          label:format==='pdf'?'PDF':'Word',className:'preview-text',dataset:{id:message.id,format},
          title:'Include the answer, source links and saved passages. No new web requests.'
        }))
      ]));
    }
  }
  if (message.lookup && message.id && !message.stopped && links.size) {
    sources.append(button('read-sources',{
      label:details.childElementCount>1?'Refresh sources':'Read sources',className:'preview-text',dataset:{id:message.id},
      title:'Open these public pages and check the answer with the original model'
    }),sourceQuestion(message,links));
  }
  return sources;
}

function usageDetails(message,latest) {
  const {contextSize,contextUsed,outputTokens,limited,shortened,canContinue,draftName}=message.localUsage;
  const summary=message.work?'Last task pass':'Context';
  const details=el('details',{},[
    el('summary',{text:summary+' · '+contextUsed.toLocaleString()+' / '+contextSize.toLocaleString()}),
    el('p',{text:(contextSize-contextUsed).toLocaleString()+' tokens free at the end of this model call · '+
      outputTokens.toLocaleString()+' output tokens. Jarvis rebuilds the context for each reply.'})
  ]);
  const row=el('div',{className:'reply-usage'},[details]);
  if (shortened || contextUsed>=contextSize*.9) row.append(el('span',{className:'limit-note',
    text:shortened?'Some conversation text was shortened to fit. Your saved chat is intact.':'Context nearly full'}));
  if (limited) row.append(el('span',{className:'limit-note',text:'Reply length limit reached'}));
  if (draftName) row.append(el('span',{className:'limit-note',text:limited?'Unfinished draft · No file created':
    'Draft only. To save it, type “Save last answer as '+draftName+'”.'}));
  if (latest && canContinue && !message.stopped) row.append(button('continue-reply',{
    label:'Continue reply',className:'preview-text',dataset:{id:message.id},
    title:'Extend this answer using the original local model with tools turned off'
  }));
  return row;
}

const openActivity=new WeakSet();
function activityShell(message,label,extra=''){
  const details=el('details',{className:'activity-bar '+extra,attrs:{open:openActivity.has(message)}},[
    el('summary',{},[el('span',{className:'activity-title',text:label}),elapsed(message),
      el('span',{className:'activity-count'})])
  ]);
  details.addEventListener('toggle',()=>{
    if(!details.isConnected)return;
    if(details.open)openActivity.add(message);
    else openActivity.delete(message);
  });
  return details;
}

// The disclosure contains only public progress events and action receipts.
function updateActivity(bar,message){
  const steps=message.streaming && message.liveSteps?.size ? Array.from(message.liveSteps.values()):message.steps||[];
  const failed=steps.filter(step=>step.status==='failed').length;
  const active=message.streaming && (!message.answerStarted || steps.some(step=>step.status==='running'));
  bar.classList.toggle('thinking',!!active);
  bar.hidden=!active && !steps.length;
  const count=steps.length+' step'+(steps.length===1?'':'s');
  const apps=[...new Set(steps.filter(s=>s.name==='call_app_action' && s.status==='done' && s.summary)
    .map(s=>s.summary.split(' · ')[0]))];
  const title=message.stopped?'Stopped':active?stepTitle(message,steps):count;
  bar.querySelector('.activity-title').textContent=title;
  bar.querySelector('.activity-count').textContent=[
    title!==count && steps.length?count:'',failed?failed+' failed':'',apps.length?'Used '+apps.join(', '):''
  ].filter(Boolean).join(' · ');
  const list=bar.querySelector('.tool-receipt');
  const rows=steps.map(step=>{
    const text=step.summary || step.name.replaceAll('_',' ');
    return el('li',{dataset:{status:step.status}},[el('span',{className:'sr-only',text:step.status+' · '}),text]);
  });
  if(active && message.progress)rows.push(el('li',{text:message.progress}));
  if(active && !rows.length)rows.push(el('li',{text:'Waiting for a response…'}));
  syncSteps(list,rows);
}

function workCard(message,latest) {
  const {work,steps=[],streaming,content}=message;
  const active=streaming && work.state==='running';
  const title=active?'Working':work.state==='review'?'Ready for review':work.state==='input'?'Your input needed':'Paused';
  const compact=active || work.state==='review';
  const card=compact?activityShell(message,active?stepTitle(message,steps):title,active?'work-card thinking':'work-card')
    :el('section',{className:'work-card'});
  card.dataset.status=work.state;
  if(compact)card.querySelector('.activity-count').textContent=[steps.length?steps.length+' step'+(steps.length===1?'':'s'):'',active && spentText(message.spent)].filter(Boolean).join(' · ');
  card.append(
    el('div',{className:'work-head',attrs:{hidden:compact && !active}},[
      el('strong',{text:title}),
      active && button('pause-work',{label:'Pause',className:'secondary-button small-button'})
    ]),
    el('div',{className:'work-objective',text:work.objective,title:work.objective}),
    ...((active || work.note!==content)?[el('p',{className:'work-note',text:work.note})]:[]),
    !active && spentLine(message.spent)
  );
  const tests=work.testRuns||[];
  const outstanding=tests.filter(t=>t.status!=='passed').length;
  card.append(el('div',{className:'work-tests',attrs:{hidden:!tests.length}},[
    el('strong',{text:tests.length===1?(outstanding?'Check needs attention':'Check passed'):
      outstanding?outstanding+' of '+tests.length+' checks need attention':'All '+tests.length+' checks passed'}),
    el('ul',{},tests.map(test=>el('li',{dataset:{status:test.status},
      text:({passed:'Passed',failed:'Failed',stale:'Rerun after edit'}[test.status]||'Pending')+' · '+test.label})))
  ]));
  const log=el('details',{},[
    el('summary',{text:work.rounds.length+' passes · '+steps.length+' tool actions'}),
    !!work.outputs?.length && el('strong',{text:'Task downloads'}),
    !!work.outputs?.length && el('ul',{className:'work-files'},work.outputs.map(file=>{
      const label=({verified:'Verified',changed:'Changed',unavailable:'Unavailable',omitted:'Omitted by request'})[file.status]||'Awaiting verification';
      return el('li',{dataset:{status:file.status}},[label+' · ',
        file.status==='verified'?downloadLink(file,file.name,'preview-text'):file.name]);
    })),
    !!work.editedFiles?.length && el('strong',{text:'Edited files'}),
    !!work.editedFiles?.length && el('ul',{className:'work-files'},work.editedFiles.map(file=>{
      const verified=file.status==='verified';
      const label=verified?'Verified':file.status==='changed'?'Changed or unavailable':
        file.status==='accepted'?'Left as found':'Awaiting verification';
      return el('li',{dataset:{status:file.status},text:label+' · '+file.path});
    })),
    !!work.actionChecks?.length && el('strong',{text:'Requested actions'}),
    !!work.actionChecks?.length && el('ul',{className:'work-actions'},work.actionChecks.map(item=>{
      const row=el('li',{dataset:{status:item.done?'passed':'pending'},text:(item.done?'Confirmed':'Pending')+' · '+item.label});
      if(item.search?.sources?.length)row.append(el('div',{text:'Searched for “'+item.search.query+'”'}),webSources(item.search,row));
      if(item.page)row.append(webSources({sources:[item.page]},row),el('details',{className:'source-passages'},[
        el('summary',{text:'Page excerpts · '+new Date(item.page.readAt).toLocaleString()}),
        ...item.page.passages.map(text=>el('blockquote',{text}))
      ]));
      return row;
    })),
    !!work.guidance?.length && el('strong',{text:'Your updates'}),
    !!work.guidance?.length && el('ul',{},work.guidance.map(text=>el('li',{text}))),
    el('ol',{},work.rounds.map(round=>el('li',{text:round.summary}))),
    el('ul',{},steps.map(step=>el('li',{dataset:{status:step.status},text:step.status+' · '+(step.summary||step.name)})))
  ]);
  card.append(log);
  if(active) {
    card.append(el('div',{className:'work-controls'},[
      el('textarea',{className:'text-input',attrs:{rows:1,maxlength:12000,required:true,
        'aria-label':'Update the running task',placeholder:'Add a correction while working'}}),
      button('update-work',{label:'Send update',className:'secondary-button small-button',dataset:{id:work.id}})
    ]),el('p',{className:'work-hint',text:'An action already underway can finish. Use Pause to interrupt it.'}));
  }
  if (latest && !streaming && work.state!=='review') {
    const input=work.state==='input';
    card.append(el('div',{className:'work-controls'},[
      el('textarea',{className:'text-input',attrs:{rows:1,maxlength:12000,required:input,
        'aria-label':'Guidance for the task',placeholder:input?'Your answer':'Add guidance (optional)'}}),
      button('resume-work',{label:'Resume',className:'primary-button small-button',dataset:{id:work.id}})
    ]));
  }
  return card;
}

function terminalCard(terminal) {
  const status=el('span',{className:'terminal-status'});
  const code=el('code');
  const pre=el('pre',{attrs:{tabindex:0,'aria-label':'Command output'}},[code]);
  const find=el('input',{type:'search',attrs:{placeholder:'Find in output','aria-label':'Find in command output',maxlength:200}});
  const count=el('span',{attrs:{role:'status'}});
  const previous=button('terminal-match',{label:'↑',ariaLabel:'Previous output match',dataset:{direction:-1}});
  const nextMatch=button('terminal-match',{label:'↓',ariaLabel:'Next output match',dataset:{direction:1}});
  const search=el('div',{className:'terminal-search'},[find,count,previous,nextMatch]);
  const element=el('details',{className:'project-terminal code-block'},[
    el('summary',{},[el('span',{text:terminal.command}),status]),
    el('div',{className:'code-head'},[search,
      button('copy-code',{className:'code-copy',label:'Copy',ariaLabel:'Copy command output'})]),
    pre
  ]);
  let hits=[],current=0;
  function select(delta){
    const text=card.data.output;
    previous.disabled=nextMatch.disabled=hits.length<2;
    if(!hits.length){
      code.textContent=text;
      count.textContent=find.value?'No matches':'';
      return;
    }
    current=(current+delta+hits.length)%hits.length;
    count.textContent=(current+1)+' / '+hits.length;
    const {index,0:part}=hits[current];
    const mark=el('mark',{text:part});
    code.replaceChildren(text.slice(0,index),mark,text.slice(index+part.length));
    pre.scrollTop+=mark.getBoundingClientRect().top-pre.getBoundingClientRect().top-pre.clientHeight/2;
  }
  function searchOutput(){
    const term=find.value.replace(/[.*+?^$()|{}[\]\\]/g,'\\$&');
    hits=term?[...card.data.output.matchAll(new RegExp(term,'giu'))]:[];
    current=0;
    select(0);
  }
  find.addEventListener('input',searchOutput);
  find.addEventListener('keydown',event=>{
    if(event.key==='Enter' && !event.isComposing){
      event.preventDefault();
      event.stopPropagation();
      select(event.shiftKey?-1:1);
    }
  });
  search.addEventListener('terminal-match',event=>select(event.detail));
  const card={element,update(next) {
    card.data=next;
    const follow=pre.scrollHeight-pre.clientHeight-pre.scrollTop<40;
    const running=next.status==='Running';
    status.textContent=next.status+(running?'':' · '+(next.elapsedMs/1000).toFixed(1)+'s');
    status.dataset.state=running?'running':(next.exitCode===0 || next.status==='Server stopped') && !next.failed?'done':'failed';
    code.textContent=next.output;
    search.hidden=running || !next.output;
    if(!search.hidden)searchOutput();
    if (follow && !find.value) pre.scrollTop=pre.scrollHeight;
  }};
  card.update(terminal);
  return card;
}

function readAttachments(files) {
  return Promise.all(files.map(file => new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name:file.name, base64: reader.result.split(',')[1] });
    reader.onerror = () => reject(new Error('Could not read ' + file.name));
    reader.readAsDataURL(file);
  })));
}

// Each stream owns its chat object. Switching screens never redirects a reply.
export async function readStream(url, body, museKey, signal, accept) {
  const headers = { 'Content-Type': 'application/json' };
  if (museKey) headers['X-Jarvis-Muse'] = museKey;
  const response = await fetch(url, {
    method: 'POST', signal, headers, redirect: 'error',
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Could not start the reply.');
  }
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5));
      accept(event);
      if (['done', 'stopped', 'error'].includes(event.type)) return;
    }
  }
  throw new Error('The reply ended unexpectedly.');
}

export function createChat(ui) {
  const { state, els, api, applyScreen, updateTopbar, renderChats, activeProjectId,
    closeChatMenu, openDialog, closeDialog, setStatus, showToast, assistantInfo, starIcon } = ui;

  async function sendCorrection(control,text) {
    await api('/api/work/'+control.id+'/guidance',{method:'POST',workKey:control.key,body:{text}});
    showToast('Task updated');
  }

  function toggleChatSearch() {
    const open = els.chatSearchWrap.hidden;
    els.chatSearchWrap.hidden = !open;
    els.searchChatsButton.setAttribute('aria-expanded', String(open));
    if (open) els.chatSearch.focus();
    else {
      els.chatSearch.value = state.chatQuery = '';
      renderChats();
    }
  }

  function toggleChatMenu(anchor, id) {
    const wasOpen = state.chatMenuId === id;
    closeChatMenu();
    if (wasOpen) return;
    state.chatMenuId = id;
    state.chatMenuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', 'chat-menu');
    const menu = els.chatMenu;
    const options = { role: 'menuitem', dataset: { id } };
    const assistant = anchor.dataset.assistant === 'true';
    const more = { ...options, className: 'menu-item', dataset: { id, assistant } };
    const pinned = state[listKey(assistant)].find(chat => chat.id === id)?.pinned;
    menu.replaceChildren(
      button('pin-chat', { ...more, label: pinned ? 'Unpin' : 'Pin to top' }),
      button('export-chat', { ...more, label: 'Export as Markdown' }),
      // The assistant header has its own buttons for these.
      ...(assistant ? [] : [button('rename-chat', { ...options, label: 'Rename', className: 'menu-item' }),
        button('delete-chat', { ...options, label: 'Delete', className: 'menu-item danger' })])
    );
    menu.hidden = false;
    const rect = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, rect.right - menu.offsetWidth) + 'px';
    menu.style.top = Math.min(rect.bottom, innerHeight - menu.offsetHeight - 8) + 'px';
    menu.firstElementChild.focus();
  }

  function closeComposerMenu() {
    for (const trigger of document.querySelectorAll('.composer-plus')) {
      document.getElementById(trigger.getAttribute('aria-controls')).hidden=true;
      trigger.setAttribute('aria-expanded','false');
    }
  }

  function toggleComposerMenu(trigger) {
    const menu=document.getElementById(trigger.getAttribute('aria-controls'));
    const opening=menu.hidden;
    closeComposerMenu();
    if(!opening)return;
    menu.hidden=false;
    trigger.setAttribute('aria-expanded','true');
    const rect=trigger.getBoundingClientRect();
    menu.style.left=Math.max(8, Math.min(rect.left,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.bottom=(innerHeight-rect.top+6)+'px';
    menu.style.maxHeight=Math.max(110,rect.top-16)+'px';
    menu.firstElementChild.focus();
  }

  const drafts=[false,true].map(assistant=>createDrafts(assistant?els.assistantPrompt:els.prompt,()=>{
    autoGrowPrompt(assistant?els.assistantPrompt:els.prompt);
    renderAttachments(assistant);
  }));
  const draftsFor=assistant=>drafts[Number(assistant)];
  const filesFor=assistant=>draftsFor(assistant).files();
  const mentions=createMentions(ui,{draftsFor});
  function syncDraft(assistant,created=false) {
    const chat=assistant?state.currentAssistantChat:state.currentChat;
    const owner=assistant?assistantInfo().id:chat?.projectId??activeProjectId();
    draftsFor(assistant).select(chat?.id,owner,created);
  }
  function pruneDrafts(assistant) {
    syncDraft(assistant);
    queue.prune(assistant,new Set(state[listKey(assistant)].map(c=>c.id)));
    draftsFor(assistant).prune(new Set(state[listKey(assistant)].map(c=>c.id)),
      assistant?new Set(state.assistants.map(a=>a.id)):undefined);
  }
  function renderAttachments(assistant = false) {
    const list = assistant ? document.getElementById('assistant-attachments') : els.attachmentList;
    const files = filesFor(assistant);
    mentions.render(assistant);
    list.hidden = !files.length;
    list.replaceChildren(...files.map((file, index) =>
      el('span', { className: 'attachment-chip' }, [
        el('span', { className: 'attachment-name', text: file.name }),
        button('remove-attachment', { dataset: { index }, className: 'chip-remove', label: '×', ariaLabel: 'Remove ' + file.name })
      ])
    ));
    const data = files.some(tableFile);
    const pdf=files.length>0 && files.every(file=>/\.pdf$/i.test(file.name));
    if(pdf){
      const rows=files.map((file,index)=>el('div',{className:'pdf-selection',dataset:{source:index+1}},[
        el('span',{className:'pdf-source',text:file.name,title:file.name}),
        el('label',{text:'Pages'},[el('input',{attrs:{name:'pages',value:'all',maxlength:1000,autocomplete:'off','aria-label':'Pages from '+file.name}})]),
        el('label',{text:'Clockwise'},[el('select',{attrs:{'aria-label':'Rotate '+file.name}},[0,90,180,270].map(deg=>
          el('option',{text:deg+'°',attrs:{value:deg}})))]),
        files.length>1 && button('move-pdf',{className:'preview-text',label:'↑',ariaLabel:'Move '+file.name+' earlier',dataset:{direction:'up'}}),
        files.length>1 && button('move-pdf',{className:'preview-text',label:'↓',ariaLabel:'Move '+file.name+' later',dataset:{direction:'down'}})
      ]));
      list.append(el('details',{className:'office-copy'},[
        el('summary',{text:'Arrange PDF pages'}),
        el('div',{className:'office-fields'},[
          el('div',{className:'pdf-selections'},rows),
          el('div',{className:'attachment-note',text:'Use all, 1-3,5 or 3-1. Output follows the order above. Link targets are removed. Use flat, unsigned PDFs.'}),
          el('label',{text:'Save as'},[el('input',{attrs:{name:'output',value:files.length>1?'Combined.pdf':'Selected.pdf',maxlength:110}})]),
          button('edit-attachment',{className:'secondary-button',label:'Save PDF locally'})
        ])
      ]));
    }
    const office=files.length===1 && /\.(docx|pptx|xlsx)$/i.test(files[0].name);
    if(office){
      const ext=files[0].name.slice(-5).toLowerCase();
      const workbook=ext==='.xlsx';
      const field=(name,label,value='')=>el('label',{text:label},[
        el('input',{attrs:{name,value,autocomplete:'off',maxlength:name==='output'?110:4000}})
      ]);
      list.append(el('details',{className:'office-copy'},[
        el('summary',{text:workbook?'Edit cells':'Edit a copy'}),
        el('div',{className:'office-fields'},[
          workbook?el('label',{className:'office-changes',text:'Cell changes · one per line'},[
            el('textarea',{attrs:{name:'changes',rows:3,maxlength:80000,spellcheck:'false',placeholder:'Sales!B2 = 42\nSales!C2 = "Paid"'}})
          ]):[field('find','Find exact text'),field('replacement','Replace with')],
          field('output','Save as','Revised'+ext),
          button('edit-attachment',{className:'secondary-button',label:'Save copy locally'})
        ]),
        el('div',{className:'attachment-note',text:workbook?
          'Use B2 for one sheet or Sales!B2 for multiple sheets. Use "" to clear. Formulas stay intact. Recalculate totals in Excel.':
          'Use a unique phrase in one paragraph. Leave the replacement blank to remove it. The original stays unchanged.'})
      ]));
    }
    if (data) list.append(button('analyze-attachment', {
      className:'preview-text',label:'Analyze locally',
      title:'Summarize columns here without calling a model. Use /analyze sum Sales by Region for groups.'
    }));
    if(files.filter(tableFile).length>1 || files.some(file=>/\.xlsx$/i.test(file.name)))
      list.append(button('join-tables',{className:'preview-text',label:'Join tables',
        title:'Match columns across two files or worksheets locally'}));
    if (files.length) list.append(
      button('preview-text', { className: 'preview-text', label: 'Read text locally', title: 'Preview text without sending it to a model' }),
      el('span', {className:'attachment-note', text:office || pdf
        ? 'File edits run locally. Sending a normal message shares attachments with the selected model.'
        : data
        ? 'Analyze locally saves the table in this chat. A normal message shares attachments with the selected model.'
        : 'Sending shares attachments with the selected model. Extracted text stays in chat history.'})
    );
    updateSendButton();
  }

  function onFilesChosen() {
    const assistant = state.screen === 'assistants';
    const files = [...els.fileInput.files];
    els.fileInput.value = '';
    addFiles(assistant, files);
  }

  function addFiles(assistant, files) {
    const selected = filesFor(assistant);
    if (files.length + selected.length > 8 || [...files,...selected].reduce((s,f)=>s+f.size,0) > 8388608) {
      return showToast('Attach up to eight files totaling 8 MiB.', 'error');
    }
    selected.push(...files);
    renderAttachments(assistant);
  }

  for (const assistant of [false, true]) {
    const prompt = assistant ? els.assistantPrompt : els.prompt;
    const box = prompt.closest('.composer, .wa-composer');
    prompt.addEventListener('paste', event => {
      const files = [...(event.clipboardData?.files || [])];
      if (!files.length || event.clipboardData.getData('text/plain')) return;
      event.preventDefault();
      addFiles(assistant, files);
    });
    box.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      box.classList.add('drop-ready');
    });
    box.addEventListener('dragleave', event => {
      if (!box.contains(event.relatedTarget)) box.classList.remove('drop-ready');
    });
    box.addEventListener('drop', event => {
      box.classList.remove('drop-ready');
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      addFiles(assistant, [...event.dataTransfer.files]);
    });
  }

  async function previewText() {
    const chosen = [...filesFor(state.screen === 'assistants')];
    if (!chosen.length) return showToast('Attach a screenshot or document first.', 'error');
    const dialog = document.getElementById('result-dialog');
    const controller = new AbortController();
    dialog.addEventListener('close', () => {
      controller.abort();
      els.resultBody.replaceChildren();
    }, { once: true });
    els.resultTitle.textContent = 'Local text preview';
    setPlainText(els.resultBody, 'Reading on this PC…');
    openDialog('result-dialog');
    try {
      const files = await readAttachments(chosen);
      if (controller.signal.aborted) return;
      const { documents } = await api('/api/attachments/text', {
        method: 'POST', body: { files }, signal: controller.signal
      });
      if (controller.signal.aborted || !dialog.open) return;
      els.resultBody.replaceChildren(el('p', { className: 'dialog-note', text:
        'This preview stays on this PC. Check names and numbers before using recognized text.' }));
      for (const doc of documents) {
        els.resultBody.append(el('section', { className: 'text-preview' }, [
          el('div', { className: 'text-preview-head' }, [
            el('strong', { text: doc.name + (doc.ocr ? ' · OCR' : '') }),
            button('copy-preview', { className: 'secondary-button', label: 'Copy text', ariaLabel: 'Copy text from ' + doc.name })
          ]),
          el('pre', { text: doc.text })
        ]));
      }
    } catch (error) {
      if (!controller.signal.aborted && dialog.open) setPlainText(els.resultBody, error.message);
    }
  }

  async function copyPreview(target) {
    const text = target.closest('.text-preview').querySelector('pre').textContent;
    try {
      if (window.jarvisDesktop?.copyText) await window.jarvisDesktop.copyText(text);
      else await navigator.clipboard.writeText(text);
      flash(target.closest('.text-preview'));
      showToast('Text copied');
    } catch { showToast('Could not copy text.', 'error'); }
  }

  function removeAttachment(index) {
    const assistant = state.screen === 'assistants';
    filesFor(assistant).splice(index, 1);
    renderAttachments(assistant);
  }

  function openConfirm({ title, message, confirmLabel = 'Delete', onConfirm }) {
    state.pendingConfirm = onConfirm;
    els.confirmTitle.textContent = title;
    els.confirmMessage.textContent = message;
    els.confirmButton.textContent = confirmLabel;
    openDialog('confirm-dialog');
  }

  async function confirmAction() {
    const run = state.pendingConfirm;
    if (!run || els.confirmButton.disabled) return;
    els.confirmButton.disabled = true;
    try {
      await run();
      closeDialog('confirm-dialog');
    } catch (error) {
      els.confirmMessage.textContent = error.message;
    } finally {
      els.confirmButton.disabled = false;
    }
  }

  const listKey = assistant => assistant ? 'assistantChats' : 'chats';
  const currentKey = assistant => assistant ? 'currentAssistantChat' : 'currentChat';
  const streamKey = assistant => assistant ? 'assistantStreaming' : 'streaming';
  const endpoint = assistant => assistant ? '/api/assistant-chats' : '/api/chats';

  function refreshList(assistant) {
    if (assistant) {
      ui.renderAssistants();
      if (state.chatQuery) renderChats();
    }
    else {
      renderChats();
      updateTopbar();
    }
  }

  function remember(chat, assistant) {
    const { messages, ...summary } = chat;
    const key = listKey(assistant);
    state[key] = [summary, ...state[key].filter(item => item.id !== chat.id)];
    refreshList(assistant);
  }

  let navigation = 0;
  // Until the chosen chat is open, the previous one is still the current one.
  // Nothing written or sent in between may end up there.
  const opening = [null, null];
  async function selectChat(assistant, id, searchSignal) {
    if (searchSignal) return showChat(assistant, id, searchSignal);
    const prompt = assistant ? els.assistantPrompt : els.prompt, slot = Number(assistant);
    const wait = opening[slot] = { before: opening[slot]?.before ?? prompt.value, files: filesFor(assistant).length, send: false };
    try {
      return await (wait.done = showChat(assistant, id, undefined, wait));
    } finally {
      if (opening[slot] === wait) {
        opening[slot] = null;
        if (wait.send && wait.typed && wait.shown) void send(assistant);
      }
    }
  }
  async function showChat(assistant, id, searchSignal, wait) {
    const request = ++navigation;
    if (assistant && !state.assistants.length) await ui.loadAssistants();
    if (searchSignal?.aborted) return;
    const body = assistant ? { assistantId: assistantInfo().id } : { projectId: activeProjectId() };
    const stream = state[streamKey(assistant)];
    let chat = id && stream?.chat?.id === id ? stream.chat : await api(
      endpoint(assistant) + (id ? '/' + id : ''), id ? {} : { method: 'POST', body }
    );
    // A queued message may have started in this chat while it was loading.
    const live = state[streamKey(assistant)]?.chat;
    if (id && live?.id === id) chat = live;
    if (!id) remember(chat, assistant);
    if (request !== navigation || searchSignal?.aborted) return chat;
    const prompt = assistant ? els.assistantPrompt : els.prompt;
    const typed = wait && prompt.value !== wait.before ? prompt.value : '';
    if (typed) prompt.value = wait.before;
    state[currentKey(assistant)] = chat;
    state.screen = assistant ? 'assistants' : 'chat';
    syncDraft(assistant,!id);
    if (typed) {
      // Send by itself only what stands alone, never an older draft or files.
      wait.typed = !prompt.value.trim() && !filesFor(assistant).length;
      prompt.value = [prompt.value.trimEnd(), typed].filter(Boolean).join('\n');
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (wait) wait.shown = true;
    if (!assistant) {
      if (!searchSignal && !els.chatSearchWrap.hidden && ((!id && state.chatQuery) || els.app.hasAttribute('data-phone'))) toggleChatSearch();
    }
    applyScreen();
    if (!searchSignal) refreshList(assistant);
    else if (assistant) ui.renderAssistants();
    renderCurrentChat(assistant);
    prompt.focus();
    return chat;
  }

  function openRenameDialog(id, assistant = false) {
    const item = state[listKey(assistant)].find(chat => chat.id === id);
    if (!item) return;
    state.renaming = { id, assistant };
    els.renameInput.value = item.title;
    setStatus(els.renameStatus, '');
    openDialog('rename-dialog');
    els.renameInput.select();
  }

  async function renameChat(id, title, assistant) {
    const chat = await api(endpoint(assistant) + '/' + id, { method: 'PATCH', body: { title } });
    for (const item of [state[currentKey(assistant)], state[streamKey(assistant)]?.chat]) {
      if (item?.id === id) item.title = chat.title;
    }
    remember(chat, assistant);
  }

  async function pinChat(id, assistant = false) {
    const item = state[listKey(assistant)].find(chat => chat.id === id);
    if (!item) return;
    const { pinned } = await api(endpoint(assistant) + '/' + id, { method: 'PATCH', body: { pinned: !item.pinned } });
    for (const chat of [...state[listKey(assistant)], state[currentKey(assistant)], state[streamKey(assistant)]?.chat]) if (chat?.id === id) chat.pinned = pinned;
    refreshList(assistant);
    showToast(pinned ? 'Chat pinned to the top' : 'Chat unpinned');
  }

  async function exportChat(id, assistant = false) {
    const chat = await api(endpoint(assistant) + '/' + id);
    if (!chat.messages.length) return showToast('This chat has no messages yet.', 'error');
    const owner = assistant && state.assistants.find(item => item.id === chat.assistantId)?.name;
    downloadText(chatFileName(chat.title), chatMarkdown(chat, owner || 'Jarvis'));
    showToast('Chat exported. Check it for private data before you share it.');
  }

  async function submitRename() {
    const title = els.renameInput.value.trim();
    if (!title) return setStatus(els.renameStatus, 'Enter a chat title.', 'error');
    const { id, assistant } = state.renaming;
    try {
      await renameChat(id, title, assistant);
      closeDialog('rename-dialog');
    } catch (error) {
      setStatus(els.renameStatus, error.message, 'error');
    }
  }

  function forget(id, assistant) {
    const key = listKey(assistant);
    const current = currentKey(assistant);
    const stream = state[streamKey(assistant)];
    if (stream?.chat?.id === id) {
      stream.deleted = true;
      stream.controller.abort();
    }
    state[key] = state[key].filter(item => item.id !== id);
    if (state[current]?.id === id) state[current] = null;
    pruneDrafts(assistant);
    refreshList(assistant);
    renderCurrentChat(assistant);
  }

  function requestDeleteChat(id, assistant = false) {
    const item = state[listKey(assistant)].find(chat => chat.id === id);
    if (!item) return;
    openConfirm({
      title: 'Delete chat?', message: 'Permanently delete "' + item.title + '"?',
      onConfirm: async () => {
        await api(endpoint(assistant) + '/' + id, { method: 'DELETE' });
        forget(id, assistant);
        showToast('Chat deleted');
      }
    });
  }

  function confirmDeleteAllChats() {
    openConfirm({
      title: 'Delete all chats?', message: 'Permanently delete all standard chats? Assistant chats are separate.',
      onConfirm: async () => {
        const result = await api('/api/chats', { method: 'DELETE' });
        const remaining = result.failed ? (await api('/api/chats')).chats : [];
        state.chats = remaining;
        const stream = state.streaming;
        if (stream?.chat && !remaining.some(c => c.id === stream.chat.id)) {
          stream.deleted = true;
          stream.controller.abort();
        }
        if (!remaining.some(c => c.id === state.currentChat?.id)) state.currentChat = null;
        pruneDrafts(false);
        refreshList(false);
        renderCurrentChat();
        if (result.failed) throw new Error(result.failed + ' chats could not be deleted. Please retry.');
        showToast('Deleted ' + result.deleted + (result.deleted === 1 ? ' chat' : ' chats'));
      }
    });
  }

  function modelLabel(model) {
    if (!model || model === 'command') return null;
    const text = /\.gguf$/i.test(model) ? model.slice(0, -5).replace(/[-_]+/g, ' ') : model;
    return el('span', { className: 'message-model', text, title: 'Model used for this reply: ' + model });
  }

  let branching=false;
  async function branchChat(target) {
    const assistant=state.screen==='assistants';
    const key=currentKey(assistant);
    const source=state[key];
    const message=source?.messages.find(m=>m.id===target.dataset.id);
    if (!message || branching) return;
    const prompt=assistant?els.assistantPrompt:els.prompt;
    const busy=()=>state[streamKey(assistant)];
    if (busy()) return showToast('Finish the reply before branching.','error');
    const request=++navigation;
    const screen=state.screen;
    branching=true;
    target.disabled=true;
    try {
      const chat=await api(endpoint(assistant)+'/'+source.id+'/branch',{
        method:'POST',body:{messageId:message.id}
      });
      if (request!==navigation || screen!==state.screen || source!==state[key] || busy()) {
        remember(chat,assistant);
        return showToast('Branch saved in history. Your current draft is unchanged.');
      }
      if (state.chatQuery) toggleChatSearch();
      state[key]=chat;
      syncDraft(assistant);
      remember(chat,assistant);
      renderCurrentChat(assistant);
      const editing=message.role==='user';
      const attached=editing && (message.documents?.length || message.content.includes('\n\n[Attached files:'));
      if (editing) prompt.value=message.content.split('\n\n[Attached files:')[0];
      autoGrowPrompt(prompt);
      updateSendButton();
      prompt.focus();
      showToast(attached?'Reattach files before sending the edited question.':editing?
        'Edit your question and press Send. The original chat is unchanged.':'New branch created. The original chat is unchanged.');
    } finally {
      branching=false;
      target.disabled=false;
    }
  }

  function messageNode(message, assistant,latestWork,latest) {
    const user = message.role === 'user';
    // Never put a protected tool input into a draft that can switch providers.
    const editable=!message.privateTo || /^\/(?:ask|calc)\s/i.test(message.content);
    const branch=message.id && !message.streaming && !message.error && (!user || editable) &&
      button('branch-chat',{className:'preview-text branch-chat',dataset:{id:message.id},
        label:user?'Edit in new chat':'Branch here',
        title:user?'Copy earlier messages and edit this question before sending. Reattach any files.':
          'Start a new chat with the transcript through this reply. No actions will run.'});
    const status = message.error ? 'is-error' : message.streaming ? 'is-streaming' : 'is-done';
    const row = el('article', { className: 'message ' + (user ? 'user' : 'assistant ') + (user ? '' : status) });
    if (user) {
      const bubble = el('div', { className: 'user-bubble' });
      setPlainText(bubble, message.content);
      row.append(bubble);
      if(message.id && (message.documents?.length || message.docRefs?.length)){
        row.append(button('open-chat-documents',{className:'preview-text',label:'Search chat documents',dataset:{id:message.id}}));
      }
      if (branch) row.append(branch);
      return row;
    }
    const meta = el('div', { className: 'message-meta' }, [
      el('span', { className: 'assistant-name', text: assistant ? assistantInfo().name : 'Jarvis' }),
      modelLabel(message.model)
    ]);
    if (message.stopped) meta.append(el('span', { className: 'stopped-badge', text: 'Stopped' }));
    const content = el('div', { className: 'message-content markdown' });
    if (message.error) content.append(el('div', { className: 'message-error' }, [
      el('span', { text: '!' }), el('span', { text: message.error })
    ]));
    else setMarkdown(content, message.content);
    if(!message.error && !message.streaming && !message.stopped){
      for(const code of content.querySelectorAll('pre > code.language-diff, pre > code.language-patch')){
        if(code.childElementCount || !/^(?:diff --git |--- )/.test(code.textContent))continue;
        const head=code.closest('.code-block')?.querySelector('.code-head');
        head?.lastElementChild?.before(button('review-patch',{
          className:'code-copy review-patch',label:'Review patch',
          title:'Check this diff against the selected folder and ask before writing files'
        }));
      }
    }
    const body = el('div', { className: 'message-body' }, [meta, content]);
    if (message.work) body.insertBefore(workCard(message,latestWork),content);
    if (!message.work && (message.streaming || message.steps?.length)) {
      const bar=activityShell(message,'Thinking');
      bar.append(el('ol',{className:'tool-receipt'}));
      updateActivity(bar,message);
      body.insertBefore(bar,content);
    }
    if (message.streaming && message.terminals) {
      for (const card of message.terminals.values()) body.append(card.element);
    }
    for (const file of message.artifacts || []) {
      if(file.scheduleRefs?.length && message.privateTo==='local-command' && !message.stopped){
        const refs=file.scheduleRefs;
        const hint=refs.length>1?'Try “Pause schedule 2”':refs[0].complete?'Completed':refs[0].paused?'Try “Resume it”':'Try “Move it to 4 pm”';
        const choice=el('select',{className:'text-input',attrs:{'aria-label':'Select a scheduled task',hidden:refs.length===1}});
        refs.forEach(({id,version,kind},i)=>choice.append(el('option',{
          text:(i+1)+'. '+({reminder:'Reminder',search:'Search',prompt:'Prompt'}[kind]||'Task'),
          attrs:{value:id},dataset:{version}
        })));
        body.append(el('div',{className:'task-controls schedule-receipt'},[choice,
          button('schedule-receipt',{label:'Edit schedule',className:'secondary-button',dataset:{operation:'edit'}}),
          button('schedule-receipt',{label:'Results',className:'secondary-button',dataset:{operation:'history'}}),
          el('span',{text:hint})
        ]));
      }
      if(file.conditions && message.privateTo==='local-command' && !message.stopped && message.id)
        body.append(conditionControls(message,file.conditions));
      if(file.clock?.fixed && file.clock.at>Date.now() && message.privateTo==='local-command' && !message.stopped)
        body.append(button('clock-reminder',{label:'Set reminder',className:'secondary-button small-button',
          dataset:{at:file.clock.at,zone:file.clock.zone},title:'Review a reminder for this time'}));
      if(file.codeRefs?.symbols?.length && message.privateTo==='local-command' && !message.stopped && message.id)
        body.append(symbolControls(message,file.codeRefs));
      if (file.terminal) body.append(terminalCard(file.terminal).element);
      if (file.folderChanges) body.append(changesCard(file.folderChanges));
      if(file.failedTest && file.terminal?.failed && message.privateTo==='local-command' && !message.stopped)
        body.append(button('preview-project',{label:'Fix and retest',className:'secondary-button small-button',
          title:'Use the selected model to inspect the failure, edit the project and rerun this test with your current permissions.',
          dataset:{testId:file.failedTest.id,scope:file.failedTest.scope}}));
      if (file.preview) body.append(projectCard(file.preview,message.privateTo==='local-command'));
      if (/^[ls]-[a-f0-9-]{36}$/.test(file.sourcePage)) body.append(button('more-project-results',{
        label:'More results',className:'secondary-button',dataset:{cursor:file.sourcePage},
        title:'Continue scanning the connected code folder with the same search settings'
      }));
      if (file.analysis) body.append(analysisCard(file.analysis));
      const item={name:file.name||file.image,image:!!file.image,bytes:file.bytes,version:file.version};
      if(file.image)body.append(el('img',{className:'shot-result generated-image',
        attrs:{src:savedFileUrl(item),alt:'Generated image',loading:'lazy'}}));
      if(item.name)body.append(downloadLink(item,file.image?'Download image':'Download '+file.name));
      if(file.name || /\.(png|jpg)$/i.test(file.image||''))body.append(button('reuse-file',{
        className:'preview-text reuse-file',label:'Add to draft',title:'Attach '+(file.name||file.image)+' to this draft',
        dataset:item
      }));
      if (/^shot-\d+-[a-f0-9]{8}\.png$/.test(file.screenshot)) body.append(el('img', {
        className:'shot-result', attrs:{src:'/api/computer/screenshots/'+file.screenshot,alt:'Captured screen'}
      }));
    }
    if (message.sources?.length) body.append(webSources(message,content));
    if (message.spent && !message.work) body.append(spentLine(message.spent));
    if (message.localUsage && !message.streaming) body.append(usageDetails(message,latest));
    if (message.summarized && !message.streaming) body.append(el('p',{className:'reply-usage',text:message.summarized+' earlier messages were summarised for this reply. Your saved chat is unchanged.'}));
    if (latest && planOf(state[currentKey(assistant)]?.messages || [], message)) body.append(button('start-plan', { label: 'Start this plan', className: 'secondary-button small-button' }));
    if (branch) body.append(branch);
    const aloud = branch && message.content && ui.readAloudButton?.(message.id);
    if (aloud) body.append(aloud);
    row.append(el('span', { className: 'assistant-avatar', html: starIcon }),
      body);
    return row;
  }

  const previews=new Map();
  function renderCurrentChat(assistant = false) {
    const messages = state[currentKey(assistant)]?.messages || [];
    const list = assistant ? els.assistantMessages : els.messages;
    const empty = assistant ? els.assistantEmpty : els.emptyState;
    const scroll = assistant ? els.assistantScroll : els.chatScroll;
    list.hidden = !messages.length;
    empty.hidden = !!messages.length;
    const latestWork=messages.findLast(m=>m.work);
    list.replaceChildren(...messages.map(m => messageNode(m, assistant,m===latestWork,m===messages.at(-1))));
    enterNew(list,state[currentKey(assistant)]);
    previews.get(assistant)?.abort();
    previews.delete(assistant);
    if (!state[streamKey(assistant)]) {
      const at=messages.findLastIndex(m=>m.artifacts?.some(file=>file.browser));
      if (at>=0) {
        const preview=new AbortController();
        previews.set(assistant,preview);
        const {browser}=messages[at].artifacts.find(file=>file.browser);
        const parent=list.children[at].querySelector('.message-body');
        if (parent) void showBrowser(parent,browser,api,preview.signal,scroll);
      }
    }
    scroll.scrollTop = scroll.scrollHeight;
    updateSendButton();
  }

  function updateSendButton() {
    for (const assistant of [false, true]) {
      const control = assistant ? els.assistantSendButton : els.sendButton;
      const prompt = assistant ? els.assistantPrompt : els.prompt;
      const busy = !!state[streamKey(assistant)];
      if (assistant && busy) control.dataset.action = 'stop-assistant-message';
      else if (assistant) control.dataset.action = 'send-assistant-message';
      else if (busy) control.dataset.action = 'stop-message';
      else control.dataset.action = 'send-message';
      control.disabled = !busy && !prompt.value.trim() && !filesFor(assistant).length;
      control.classList.toggle('is-stop', busy);
      control.title = busy ? 'Stop generating' : 'Send message';
      control.setAttribute('aria-label', control.title);
      (assistant ? els.assistantStopIcon : els.stopIcon).toggleAttribute('hidden', !busy);
      (assistant ? els.assistantSendIcon : els.sendIcon).toggleAttribute('hidden', busy);
      queue.refresh(assistant);
    }
  }

  function autoGrowPrompt(prompt = els.prompt) {
    prompt.style.height = 'auto';
    prompt.style.height = Math.min(180, prompt.scrollHeight) + 'px';
  }

  function editAttachment(target){
    const assistant=state.screen==='assistants';
    const row=target.closest('.office-fields');
    const files=filesFor(assistant);
    if(!row || !files.length || !row.closest(assistant?'#assistant-attachments':'#attachment-list'))return;
    const output=row.querySelector('[name=output]').value;
    const pdf=row.querySelector('.pdf-selections');
    const ext=pdf?'.pdf':files[0].name.slice(-5).toLowerCase();
    if(!output.toLowerCase().endsWith(ext) || files.some(file=>output.toLowerCase()===file.name.toLowerCase()) ||
        !/^[\p{L}\p{N}_][\p{L}\p{N}_ .()\-]+$/u.test(output))
      return showToast('Choose a different filename ending in '+ext+'.','error');
    if(pdf){
      const order=[];
      for(const entry of pdf.children){
        const ranges=entry.querySelector('[name=pages]').value.trim();
        if(!/^(?:all|\d+(?:\s*-\s*\d+)?)(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*$/i.test(ranges))
          return showToast('Choose pages like 1-3,5 or all.','error');
        const turn=entry.querySelector('select').value;
        order.push(entry.dataset.source+': '+ranges+(turn==='0'?'':' @'+turn));
      }
      return send(assistant,'Arrange attached PDFs as '+output+':\n'+order.join('\n'),{officeOnly:true});
    }
    if(ext==='.xlsx'){
      const changes=row.querySelector('[name=changes]').value.trim();
      if(!changes)return showToast('Enter a change such as B2 = 42.','error');
      return send(assistant,'Set cells in the attached workbook and save as '+output+':\n'+changes,{officeOnly:true});
    }
    const [find,replacement]=Array.from(row.querySelectorAll('input'),input=>input.value);
    if(!find.trim() || find===replacement || /["\x00-\x1f]/.test(find+replacement))
      return showToast('Choose distinct text without double quotes or line breaks.','error');
    return send(assistant,'Replace "'+find+'" with "'+replacement+'" in the attached file and save as '+output,{officeOnly:true});
  }

  const docDialog=document.getElementById('chat-documents');
  const docFilter=document.getElementById('chat-documents-filter');
  const docList=document.getElementById('chat-documents-list');
  const docQuery=document.getElementById('chat-documents-query');
  const docStatus=document.getElementById('chat-documents-status');
  let selection;
  function updateDocuments(){
    if(!selection)return;
    const chosen=selection.rows.filter(item=>item.check.checked);
    const size=chosen.reduce((sum,item)=>sum+item.length,0);
    const invalid=!chosen.length || chosen.length>8 || size>1000000 || !docQuery.value.trim();
    const local=!taskProblem(state.settings.activeModel,'/doc');
    docStatus.textContent=chosen.length>8?'Choose up to eight files.':size>1000000?'Choose up to 1,000,000 characters.':
      chosen.length+' selected · '+size.toLocaleString()+' characters'+(local?'':' · Choose a local GGUF or a cloud model to ask questions.');
    docDialog.querySelector('[data-mode=find]').disabled=invalid;
    docDialog.querySelector('[data-mode=doc]').disabled=invalid || !local;
  }
  docList.addEventListener('change',updateDocuments);
  docQuery.addEventListener('input',updateDocuments);
  docFilter.addEventListener('input',()=>{
    const filter=docFilter.value.trim().toLowerCase();
    for(const item of selection?.rows||[])item.row.hidden=!item.search.includes(filter);
  });
  docDialog.addEventListener('close',()=>{
    if(!docDialog.open){selection=null;docList.replaceChildren()}
  });
  function openChatDocuments(target){
    const assistant=state.screen==='assistants';
    const chat=state[currentKey(assistant)];
    const message=chat?.messages.find(item=>item.id===target.dataset.id);
    if(!message)return;
    const selected=message.docRefs || message.documents.map((_,index)=>({id:message.id,index}));
    const rows=[];
    for(const entry of [...chat.messages].reverse()){
      if(entry.role!=='user' || !entry.id || !entry.documents?.length)continue;
      const context=entry.content.split('\n\n[Attached files:')[0].slice(0,110);
      entry.documents.forEach((doc,index)=>{
        const checked=selected.some(ref=>ref.id===entry.id && ref.index===index);
        const check=el('input',{attrs:{type:'checkbox',checked,'aria-label':'Select '+doc.name}});
        const row=el('div',{className:'saved-row'},[el('label',{},[
          check,el('span',{className:'saved-caption'},[
            el('strong',{text:doc.name}),
            el('small',{text:new Date(entry.createdAt).toLocaleString()+' · '+doc.text.length.toLocaleString()+' characters'}),
            el('small',{text:context})
          ])
        ])]);
        rows.push({row,check,ref:{id:entry.id,index},length:doc.text.length,search:(doc.name+' '+context).toLowerCase()});
      });
    }
    selection={assistant,chat,rows};
    docQuery.value=docFilter.value='';
    docList.replaceChildren(...rows.map(item=>item.row));
    updateDocuments();
    openDialog(docDialog.id);
    docList.scrollTop=0;
    docQuery.focus();
  }
  function searchChatDocuments(target){
    if(!selection)return;
    const {assistant,chat,rows}=selection;
    const docRefs=rows.filter(item=>item.check.checked).map(item=>item.ref);
    const query=docQuery.value.trim();
    if(!query || !docRefs.length || docRefs.length>8)return;
    closeDialog(docDialog.id);
    if(assistant!==(state.screen==='assistants') || chat!==state[currentKey(assistant)])
      return showToast('The chat changed. Choose the documents again.','error');
    return send(assistant,(target.dataset.mode==='doc'?'/doc ':'/find ')+query,{docRefs});
  }

  const questions = createTaskQuestions(ui);
  const queue = createQueue(ui, {
    send, sendCorrection, selectChat, filesFor, refreshList,
    current: assistant => state[currentKey(assistant)], stream: assistant => state[streamKey(assistant)],
    fetchChat: (assistant, id) => api(endpoint(assistant) + '/' + id)
  });

  // A queued message brings its own chat, text and files. It never touches
  // the message box, and it may start while another chat is open.
  async function send(assistant, command, {queued,pageId,editId,resumeId,sourceMessageId,sourceQuery,previewId,testId,continueId,officeOnly,docRefs,codeRef,weatherRef,externalTask=false}={}) {
    if (!state.approvalsReady) return showToast('Restart Jarvis to enable step approvals.', 'error');
    const next = !queued && opening[Number(assistant)];
    if (next && !command) { next.send = true; return; }
    if (next) await next.done.catch(() => {});
    const key = streamKey(assistant);
    const prompt = assistant ? els.assistantPrompt : els.prompt;
    const patch=/^\s*\/patch(?:\s|$)/i.test(command||(queued||{text:prompt.value}).text);
    let text = command || queued?.text || (queued?'':patch?prompt.value.trimStart():prompt.value.trim());
    const draft=queued||draftsFor(assistant).capture();
    if(!queued)ui.hideCommands();
    const waiting=!!state[key] && !command;
    const latest=(queued?.chat||state[currentKey(assistant)])?.messages.at(-1);
    // Files chosen with @ go only with a request that can use them.
    const picked=command || !takesFiles(text)?[]:queued?queued.files.filter(file=>file.mention):[...draftsFor(assistant).mentions()];
    const navigation=!command && !waiting && !picked.length && codeFollowup(text,latest);
    if(navigation?.error)return showToast(navigation.error,'error');
    if(navigation){
      codeRef=navigation.codeRef;
      text=navigation.message;
    }
    const followup=!command && !waiting && !picked.length && sourceFollowup(text,latest);
    if(followup?.error)return showToast(followup.error,'error');
    if(followup){
      ({sourceMessageId,sourceQuery}=followup);
      text='/research';
    }
    if (text!=='/continue' && /^\/\w/.test(text) && !/^\/(?:image|analyze|browse|run|shell|jobs|gpu|work|resume|research|preview|apptest)\b/i.test(text) && !/^\/(?:ask|calc|time|doc|find|code|calls|definition|weather|aqi|patch)(?:\s|$)/i.test(text) && !await ui.turnCommand(text)) {
      if (queued) return showToast('Type this command in the message box.', 'error');
      // A command from a button or the palette leaves the draft alone.
      if (!command) prompt.value = '';
      updateSendButton();
      autoGrowPrompt(prompt);
      try {
        await ui.runCommand(text, assistant);
      } catch (error) {
        if (!command && draft.current() && !prompt.value) prompt.value = text;
        updateSendButton();
        showToast(error.message, 'error');
      }
      return;
    }
    if (state[key] && (command || text==='/continue')) return showToast('Wait for the current reply to finish or press Stop.','error');
    // Capture the visible destination before reading attachments or creating a chat.
    const { activeModel, baseUrl, model } = state.settings;
    const continuing=text==='/continue';
    const previous=continuing && latest;
    if (continuing) {
      if (!previous?.localUsage?.canContinue || previous.stopped || (continueId && continueId!==previous.id)) {
        return showToast('Only the last cut-off text reply can be continued.','error');
      }
      if (activeModel.type!=='gguf' || previous.localUsage.modelId!==activeModel.id) {
        return showToast('Select the original local model to continue.','error');
      }
      continueId=previous.id;
    }
    const task=/^\/(?:work|resume)(?:\s|$)/i.test(text);
    const research=/^\/research(?:\s|$)/i.test(text);
    if (/^\/ask(?:\s|$)/i.test(text)) {
      if (activeModel.type!=='gguf') return showToast('Select a local GGUF model for /ask.','error');
      if (!text.slice(4).trim()) return showToast('Type a question after /ask.','error');
    }
    const taskName=/^\/(?:doc|research|work|resume|code)(?=\s|$)/i.exec(text)?.[0].toLowerCase(), problem=taskName && taskProblem(activeModel,taskName);
    if (problem) return showToast(problem,'error');
    // Review patch is a request to inspect a proposed change, including
    // during a Muse auto-approval session. Do not pass its approval key.
    const museKey = externalTask || (patch && command) ? undefined : ui.museKey();
    const expectedModel = { ...activeModel, ...(activeModel.type === 'local' && {baseUrl, model}) };
    const folderId = state.codeFolder?.id;
    const code=/^\/code(?:\s|$)/i.test(text);
    const locate=/^\/(?:calls|definition)(?:\s|$)/i.test(text);
    if ((patch || code || locate) && !folderId) return ui.openFolder();
    if (code && !text.slice(5).trim()) return showToast('Type a question after /code.','error');
    const attached = externalTask ? [] : queued ? queued.files.filter(file=>!file.mention) : filesFor(assistant);
    const analyzing = /^\/analyze(?:\s|$)/i.test(text);
    const keepAttachments = patch || code || locate || docRefs || continuing || editId || research || (task && command) || command?.startsWith('More project results ') || /^\/(?:calc|time|browse|run|shell|jobs|gpu|preview|apptest|weather|aqi)\b/i.test(text);
    const chosen = keepAttachments ? [] : analyzing ? attached.filter(tableFile) : [...attached];
    if (analyzing && attached.length && !chosen.length) return showToast('Attach a CSV, TSV or XLSX file to analyze.', 'error');
    const names = chosen.map(file => file.name);
    const message = [text, names.length ? '[Attached files: ' + names.join(', ') + ']' : ''].filter(Boolean).join('\n\n');
    if (!message) return;
    if (message.length > 100000) return showToast('Message is too long.', 'error');
    if (state[key]) return queue.add(assistant, text, [...chosen,...picked], draft);
    const stream = { controller: new AbortController(), chat: state[currentKey(assistant)] };
    const startedAt = performance.now();
    state[key] = stream;
    const partial = { role: 'assistant', content: continuing?previous.content:'', streaming: true };
    if (queued) stream.chat = queued.chat;
    const refreshActivity=()=>{
      if(partial.work || stream.chat!==state[currentKey(assistant)])return;
      const bar=(assistant?els.assistantMessages:els.messages).querySelector('.is-streaming .activity-bar');
      if(bar)updateActivity(bar,partial);
    };
    let accepted = false;
    let committed = false;
    let frame = 0;
    updateSendButton();
    try {
      const files = await readAttachments(chosen);
      if (!stream.chat) {
        if (!draft.current()) throw new Error('Chat changed. Return to your draft to send it.');
        stream.chat = await selectChat(assistant);
        if (!draft.current() || stream.chat!==state[currentKey(assistant)]) throw new Error('Chat changed. Return to your draft to send it.');
      }
      const chat = stream.chat;
      const url = (assistant ? '/api/assistant-chats/' : '/api/chat/') + chat.id + '/stream';
      await readStream(url, {message,files,expectedModel,folderId,pageId,editId,resumeId,sourceMessageId,sourceQuery,previewId,testId,continueId,officeOnly,docRefs,codeRef,weatherRef,...(picked.length && {mentions:chosenPaths(picked)})}, museKey, stream.controller.signal, event => {
        if (stream.deleted) return;
        if (event.type === 'meta') {
          if (continuing && (event.continueId!==continueId || chat.messages.at(-1)!==previous)) {
            throw new Error('The conversation changed. Reopen the chat before continuing.');
          }
          accepted = true;
          if(!officeOnly && (!command || chosen.length))draft.accepted([...chosen,...picked],!command);
          chat.title = event.title;
          if (continuing) chat.messages[chat.messages.length-1]=partial;
          else chat.messages.push(event.userMessage, partial);
          remember(chat, assistant);
          if (chat === state[currentKey(assistant)]) {
            renderCurrentChat(assistant);
          }
        } else if (event.type === 'model') {
          partial.model = event.model;
          if (chat === state[currentKey(assistant)]) {
            const list = assistant ? els.assistantMessages : els.messages;
            const label = modelLabel(partial.model);
            if (label) list.querySelector('.is-streaming .message-meta')?.append(label);
          }
        } else if (event.type === 'delta') {
          partial.content += event.content;
          if(!partial.answerStarted && event.content){partial.answerStarted=true;refreshActivity()}
          if (!frame) frame = requestAnimationFrame(function draw() {
            frame = 0;
            if (chat !== state[currentKey(assistant)]) return;
            const list = assistant ? els.assistantMessages : els.messages;
            const scroll = assistant ? els.assistantScroll : els.chatScroll;
            const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
            const content = list.querySelector('.is-streaming .message-content');
            if (content && !streamMarkdown(content, partial.content)) frame = requestAnimationFrame(draw);
            if (follow) scroll.scrollTop = scroll.scrollHeight;
          });
        } else if (event.type === 'work-control') {
          stream.workControl={id:event.id,key:event.key};
          queue.refresh(assistant);
        } else if (event.type === 'work') {
          partial.work=event.work;
          partial.steps=event.steps;
          if (chat===state[currentKey(assistant)]) {
            const list=assistant?els.assistantMessages:els.messages;
            const body=list.querySelector('.is-streaming .message-body');
            if (body) {
              body.querySelector('.activity-bar:not(.work-card)')?.remove();
              body.querySelector(':scope > .work-spent')?.remove();
              const old=body.querySelector('.work-card');
              const card=workCard(partial,true);
              if (old) {
                card.querySelector('details').open=old.querySelector('details').open;
                if(old.dataset.status==='running' && event.work.state==='running') {
                  // Do not detach a focused textarea or reset an in-flight button.
                  for (const selector of ['.activity-count','.work-note','.work-tests','details']) {
                    swapPart(old.querySelector(selector),card.querySelector(selector));
                  }
                } else old.replaceWith(card);
              } else body.insertBefore(card,body.querySelector('.message-content'));
            }
          }
        } else if (event.type === 'command-trust') {
          if (museKey && museKey===ui.museKey()) ui.setCommandTrust(event.folderId,true);
        } else if (event.type === 'terminal') {
          const cards=partial.terminals ??= new Map();
          const scroll=assistant?els.assistantScroll:els.chatScroll;
          const visible=chat===state[currentKey(assistant)];
          const follow=visible && scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<90;
          const card=cards.get(event.callId);
          if (card) card.update(event.terminal);
          else {
            const next=terminalCard(event.terminal);
            cards.set(event.callId,next);
            const list=assistant?els.assistantMessages:els.messages;
            if (visible) list.querySelector('.is-streaming .message-body')?.append(next.element);
          }
          if (follow) scroll.scrollTop=scroll.scrollHeight;
        } else if (event.type === 'progress') {
          partial.progress = event.text;
          partial.answerStarted=false;
          if (chat === state[currentKey(assistant)]) {
            if (partial.work) {
              const list=assistant?els.assistantMessages:els.messages;
              const note=list.querySelector('.is-streaming .work-note');
              if (note) note.textContent=event.text;
              const title=list.querySelector('.is-streaming .thinking .activity-title');
              if (title) title.textContent=stepTitle(partial,[]);
            } else refreshActivity();
          }
        } else if (event.type==='question') {
          questions.ask(event.question,{id:chat.id,assistant},stream.controller.signal);
        } else if (event.type==='withdraw-question') {
          questions.withdraw(event.id);
        } else if (event.type==='spent') {
          partial.spent=event.spent;
          const body=chat===state[currentKey(assistant)] && (assistant?els.assistantMessages:els.messages).querySelector('.is-streaming .message-body');
          if (body && partial.work) body.querySelector('.work-card .activity-count')?.replaceWith(workCard(partial,true).querySelector('.activity-count')||'');
          else if (body) {body.querySelector('.work-spent')?.remove();body.append(spentLine(event.spent))}
        } else if (event.type==='withdraw-approval') {
          stream.approvals?.get(event.callId)?.abort();
        } else if (event.type === 'approval') {
          event.approval.target={id:chat.id,assistant};
          const pending=stream.approvals??=new Map();
          const cancel=new AbortController();
          pending.set(event.callId,cancel);
          const control=stream.workControl;
          const correct=control && (text=>sendCorrection(control,text));
          ui.reviewStep(event.approval, AbortSignal.any([stream.controller.signal,cancel.signal]),correct).catch(error => {
            showToast(error.message, 'error');
            stream.controller.abort();
          }).finally(()=>pending.delete(event.callId));
        } else if (event.type === 'tool') {
          if(!partial.work){
            const steps=partial.liveSteps??=new Map();
            steps.set(event.callId??event.name,{name:event.name,status:event.status,summary:event.summary});
            partial.progress='';
            partial.answerStarted=false;
            refreshActivity();
          }
        } else if (event.type === 'error') {
          if (!accepted || continuing) throw new Error(event.error);
          if (event.partial) Object.assign(partial, event.partial);
          chat.messages.push({ role: 'assistant', error: event.error });
        } else if (event.message) {
          Object.assign(partial, event.message);
          committed=event.type==='done';
          if(committed && partial.steps?.some(step=>step.name==='spawn_subagent'))ui.watchAgentTasks?.();
          if(officeOnly && committed && partial.artifacts?.length)draft.accepted(chosen,false);
        }
      });
    } catch (error) {
      if (accepted && !continuing) {
        partial.stopped = true;
        if (!stream.controller.signal.aborted) stream.chat.messages.push({ role: 'assistant', error: error.message });
      } else if (!stream.controller.signal.aborted) showToast(error.message, 'error');
    } finally {
      cancelAnimationFrame(frame);
      state[key] = null;
      if (continuing && accepted && !committed) {
        const index=stream.chat.messages.indexOf(partial);
        if (index>=0) stream.chat.messages[index]=previous;
      }
      partial.streaming = false;
      if(!partial.steps && partial.liveSteps?.size)partial.steps=Array.from(partial.liveSteps.values(),
        step=>step.status==='running'?{...step,status:'interrupted'}:step);
      delete partial.liveSteps;
      delete partial.progress;
      delete partial.answerStarted;
      if (partial.stopped && partial.work && partial.work.state==='running') {
        partial.work.state='paused';
        partial.work.note='Paused. Completed actions stay in effect.';
        partial.content ||= partial.work.note;
      }
      if (partial.stopped && partial.terminals && !partial.artifacts) {
        partial.artifacts=Array.from(partial.terminals.values(),({data})=>({
          terminal:data.status==='Running'?{...data,status:'Stopped',failed:true}:data
        }));
        partial.content ||= 'The reply stopped after the following actions.';
      }
      delete partial.terminals;
      if (accepted && !partial.content) stream.chat.messages = stream.chat.messages.filter(m => m !== partial);
      if (accepted && state.chatQuery) renderChats();
      if (stream.chat && stream.chat === state[currentKey(assistant)]) keepPlace(assistant ? els.assistantScroll : els.chatScroll, () => renderCurrentChat(assistant));
      updateSendButton();
      // The desktop decides whether anybody needs to be told. It gets no text.
      if (stream.chat && !stream.deleted && !stream.controller.signal.aborted) window.jarvisDesktop?.background?.('finished',
        {id:stream.chat.id,assistant,ms:performance.now()-startedAt,failed:!committed}).catch(()=>{});
      if (committed && stream.chat === state[currentKey(assistant)]) ui.voiceReply?.(partial.content);
    }
    queue.settled(assistant, stream, committed && partial, accepted);
    return accepted;
  }

  return {
    ...createHistory(ui,selectChat),
    ...createJoin(ui,draftsFor,readAttachments,send,tableFile),
    ...createExcerpts(ui,draftsFor,addFiles,closeComposerMenu),
    addFiles,
    capturePageDraft:assistant=>{
      const draft=draftsFor(assistant).capture(),files=filesFor(assistant);
      return {files,current:()=>draft.current() && files===filesFor(assistant)};
    },
    pickMention:mentions.pickMention,removeMention:mentions.removeMention,
    ...createSavedFiles(ui,draftsFor,addFiles,closeComposerMenu),
    openChatDocuments,searchChatDocuments,
    syncDraft,pruneDrafts,hasDraft:(assistant,id)=>draftsFor(assistant).has(id),
    hasQueue: queue.has, queueAction: queue.act,
    pinChat, exportChat, sendCommand: text => send(state.screen === 'assistants', text),
    // The last question for the up arrow, '' when it must not leave its model.
    lastMessage: assistant => {
      const last = state[currentKey(assistant)]?.messages.findLast(message => message.role === 'user');
      if (!last) return null;
      return last.privateTo && !/^\/(?:ask|calc)\s/i.test(last.content) ? '' : last.content.split('\n\n[Attached files:')[0];
    },
    branchChat,
    toggleChatSearch, toggleChatMenu, closeComposerMenu, toggleComposerMenu, onFilesChosen,
    attachFiles: () => els.fileInput.click(), removeAttachment, previewText, copyPreview, openConfirm, confirmAction,
    newChat: () => selectChat(false), openChat: id => selectChat(false, id),
    async runReviewedTask(goal) {
      if(state.streaming)throw Error('Wait for the current reply to finish.');
      const chat=await selectChat(false);
      if(!chat || state.currentChat!==chat || state.streaming)throw Error('The active chat changed. Review the task again.');
      // Magma uses the local chat endpoint. It can invoke tools directly,
      // while the multi-step /work runner requires GGUF or a cloud provider.
      const prefix=state.settings.activeModel.type==='local'?'Complete this reviewed assignment. Do not send messages on my behalf.\n':'/work ';
      return send(false,prefix+goal,{externalTask:true});
    },
    newAssistantChat: () => selectChat(true), openAssistantChat: id => selectChat(true, id),
    openRenameDialog, submitRename, renameChat, requestDeleteChat, confirmDeleteAllChats,
    openAssistantRenameDialog: () => openRenameDialog(state.currentAssistantChat?.id, true),
    requestDeleteAssistantChat: id => requestDeleteChat(id || state.currentAssistantChat?.id, true),
    renderCurrentChat, updateSendButton, autoGrowPrompt,
    clearBrowserPreviews: () => {
      for (const signal of previews.values()) signal.abort();
      previews.clear();
    },
    analyzeAttachment: () => send(state.screen === 'assistants','/analyze'),
    editAttachment,
    startWork: () => {
      const goal=state.goal.active?.text;
      if (goal) return send(state.screen==='assistants','/work '+goal);
    },
    answerTask: target => questions.answer(target),
    pauseWork: () => state[streamKey(state.screen==='assistants')]?.controller.abort(),
    downloadResearch:async target=>{
      if(target.disabled)return;
      const assistant=state.screen==='assistants',chat=state[currentKey(assistant)];
      const {id,format}=target.dataset;
      if(!chat?.messages.some(m=>m.id===id) || !['pdf','docx'].includes(format))return;
      const base=assistant?'/api/assistant-chats/':'/api/chats/';
      target.disabled=true;
      try {
        const response=await fetch(base+encodeURIComponent(chat.id)+'/research/'+encodeURIComponent(id)+'/'+format,
          {cache:'no-store',redirect:'error'});
        if(!response.ok)throw new Error('This report is unavailable. Reopen the saved research answer.');
        const file=await response.blob();
        if(!target.isConnected || chat!==state[currentKey(assistant)] || (state.screen==='assistants')!==assistant)return;
        const href=URL.createObjectURL(file);
        el('a',{attrs:{href,download:'Jarvis-research.'+format}}).click();
        setTimeout(()=>URL.revokeObjectURL(href),30000);
      }finally{target.disabled=false}
    },
    readSources: target=>{
      const panel=target.closest('.source-question');
      const sourceQuery=panel?{
        question:panel.querySelector('textarea').value.trim(),
        mode:panel.querySelector('select').value,
        numbers:Array.from(panel.querySelectorAll('input:checked'),input=>Number(input.value))
      }:undefined;
      return send(state.screen==='assistants','/research',{sourceMessageId:target.dataset.id,sourceQuery});
    },
    startPlan: () => {
      const assistant=state.screen==='assistants', messages=state[currentKey(assistant)]?.messages || [], request=planOf(messages,messages.at(-1));
      if (request) return send(assistant,planMessage(request,runsTasks(state.settings.activeModel)));
    },
    continueReply: target=>send(state.screen==='assistants','/continue',{continueId:target.dataset.id}),
    addPreviewStep: target=>{
      const field=target.closest('.project-preview').querySelector('textarea');
      const value=field.value.trimEnd();
      const next=(value?value+'\n':'')+target.dataset.step;
      if (next.length>field.maxLength) return showToast('Shorten the test steps first.','error');
      field.value=next;
      field.focus();
      field.setSelectionRange(next.length,next.length);
    },
    importPatch:async target=>{
      const assistant=state.screen==='assistants',folder=state.codeFolder,chat=state[currentKey(assistant)];
      const input=document.getElementById('patch-file');
      const file=input.files[0];
      if(!folder || target.disabled)return;
      input.setCustomValidity(state[streamKey(assistant)]?'Wait for the current reply to finish.':
        file && (!/\.(patch|diff)$/i.test(file.name) || file.size>320000)?'Choose a .patch or .diff file of up to 80,000 characters.':'');
      if(!input.reportValidity())return;
      target.disabled=true;
      let diff;
      try { diff=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()) }
      catch { diff='' }
      finally {target.disabled=false}
      if(input.files[0]!==file || !target.closest('dialog').open || state.codeFolder!==folder ||
        (state.screen==='assistants')!==assistant || state[currentKey(assistant)]!==chat)return;
      input.setCustomValidity(diff.length>80000?'The patch exceeds 80,000 characters.':
        !/^(?:diff --git |--- )/.test(diff)?'Choose a UTF-8 unified diff starting with diff --git or ---.' : '');
      if(!input.reportValidity())return;
      closeDialog('folder-dialog');
      return send(assistant,'/patch\n'+diff);
    },
    sendPatch:diff=>send(false,'/patch\n'+diff),
    reviewPatch:target=>{
      const diff=target.closest('.code-block')?.querySelector('pre > code')?.textContent;
      if(!diff)return;
      return send(state.screen==='assistants','/patch\n'+diff);
    },
    checkConditions:target=>{
      const {id,mode,period,scale,index}=target.dataset;
      const input=target.closest('.weather-options').querySelector('input');
      if(input && !input.value.trim())return input.focus();
      const weatherRef=input?undefined:index===''?{id}:{id,index:Number(index)};
      const command=[mode==='aqi'?'/aqi':'/weather',input?.value.trim(),
        period==='tomorrow'?'tomorrow':period==='week'?'7 days':'',scale==='F'?'in fahrenheit':''].filter(Boolean).join(' ');
      return send(state.screen==='assistants',command,{weatherRef});
    },
    navigateCode: target=>{
      const {mode,id,more}=target.dataset;
      const name=more?'--next '+more:target.closest('.symbol-controls').querySelector('select').value;
      return send(state.screen==='assistants','/'+mode+' '+name,{codeRef:id});
    },
    askCode: ()=>{
      const assistant=state.screen==='assistants';
      const input=document.getElementById('code-question');
      if(!state.codeFolder)return;
      input.setCustomValidity(state[streamKey(assistant)]?'Wait for the current reply to finish.':
        taskProblem(state.settings.activeModel,'/code') ||
        (!input.value.trim()?'Enter a code question.':''));
      if(!input.reportValidity())return;
      const query=input.value.trim();
      closeDialog('folder-dialog');
      return send(assistant,'/code '+query);
    },
    previewProject: target=>{
      const assistant=state.screen==='assistants';
      if (state[streamKey(assistant)]) return showToast('Wait for the current reply to finish.','error');
      const card=target.closest('.project-preview');
      if (!state.codeFolder || (card && card.dataset.scope!==state.codeFolder.previewScope) ||
          (target.dataset.testId && target.dataset.scope!==state.codeFolder.previewScope)) {
        return showToast('Choose the original code folder before running this test.','error');
      }
      if(target.dataset.testId)return send(assistant,'/work Fix and retest this failed test.',{testId:target.dataset.testId});
      if (target.dataset.repair) {
        const editor=card.querySelector('textarea');
        if (editor.value.trim()!==editor.defaultValue.trim()) return showToast('Run the edited steps first so the repair uses the right test.','error');
        return send(assistant,'/work Fix and retest this failed preview.',{previewId:target.dataset.repair});
      }
      const steps=card?.querySelector('textarea').value.trim()||'';
      if (target.dataset.app || card?.dataset.command) {
        const command=card?.dataset.command||document.getElementById('app-command').value.trim();
        const path=card?.dataset.file||document.getElementById('app-path').value.trim()||'/';
        if (!command || /[\r\n]/.test(command)) return showToast('Enter a startup command such as node server.js.','error');
        if (!/^\/(?!\/)[^\\\s]*$/.test(path)) return showToast('Enter an app path such as /cart.','error');
        if (!card) closeDialog('folder-dialog');
        return send(assistant,'/apptest '+target.dataset.view+' '+path+' '+command+(steps?'\n'+steps:''));
      }
      const file=card?.dataset.file||document.getElementById('preview-path').value.trim()||'index.html';
      if (!/\.html?$/i.test(file) || /[\r\n]/.test(file)) return showToast('Enter a relative HTML path.','error');
      if (!card) closeDialog('folder-dialog');
      return send(assistant,'/preview '+target.dataset.view+' '+file+(steps?'\n'+steps:''));
    },
    updateWork: async target => {
      const assistant=state.screen==='assistants';
      const stream=state[streamKey(assistant)];
      const control=stream?.workControl;
      if (!control || control.id!==target.dataset.id || stream.chat!==state[currentKey(assistant)]) {
        throw Error('This task is no longer running. Use /resume to continue.');
      }
      const input=target.closest('.work-card').querySelector('textarea');
      const text=input.value.trim();
      if (!text) {input.focus();return}
      target.disabled=true;
      try {
        await sendCorrection(control,text);
        if (input.value.trim()===text) input.value='';
      } finally {target.disabled=false}
    },
    resumeWork: target => {
      const input=target.closest('.work-card').querySelector('textarea');
      const guidance=input.value.trim();
      if (!guidance && input.required) return input.reportValidity();
      return send(state.screen==='assistants','/resume '+guidance,{resumeId:target.dataset.id});
    },
    browseStep: target => {
      const command=browseCommand(target);
      if (command) return send(state.screen === 'assistants',command.text,{pageId:command.pageId});
    },
    moreProjectResults: target=>{
      if (!state.codeFolder) return showToast('Reconnect the folder and start the search again.','error');
      return send(state.screen==='assistants','More project results '+target.dataset.cursor);
    },
    undoProjectEdit: target => {
      const assistant=state.screen==='assistants';
      const editId=target.dataset.editId;
      if (!editId || !state.codeFolder) return;
      if (state[streamKey(assistant)]) return showToast('Wait for the current reply to finish.','error');
      closeDialog('folder-dialog');
      return send(assistant,target.dataset.command||'Undo last project edit',{editId});
    },
    sendMessage: () => send(false), stopMessage: () => state.streaming?.controller.abort(),
    sendAssistantMessage: () => send(true), stopAssistantMessage: () => state.assistantStreaming?.controller.abort()
  };
}
