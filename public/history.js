import {button,el} from './ui.js';
import {wordMatcher} from './word-match.js';

function clearMatch() {
  document.querySelector('.history-match')?.classList.remove('history-match');
  CSS.highlights?.delete('history-text');
}

// The saved message may contain Markdown or a code block. Highlight rendered
// text without rewriting it or disturbing copy buttons, links and controls.
function reveal(row,matcher,scroll) {
  clearMatch();
  row.classList.add('history-match');
  row.scrollIntoView({block:'center'});
  const content=row.querySelector('.user-bubble,.message-content');
  if (!content || !CSS.highlights) return;
  const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);
  const nodes=[];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  // The exact phrase once, or else every place where one of the words is.
  const mark=exact=>nodes.flatMap(node=>matcher.ranges(node.data,exact).filter(([,end])=>end<=node.length).map(([start,end])=>{
    const range=new Range();
    range.setStart(node,start);
    range.setEnd(node,end);
    return range;
  }));
  const [phrase]=mark(true), ranges=phrase?[phrase]:mark(false).slice(0,300);
  if (!ranges.length) return;
  CSS.highlights.set('history-text',new Highlight(...ranges));
  const box=ranges[0].getBoundingClientRect();
  if (box.height) scroll.scrollTop+=box.top-scroll.getBoundingClientRect().top-scroll.clientHeight/2;
}

export function createHistory(ui,selectChat) {
  const {state,els,api,activeProjectId}=ui;
  const status=document.getElementById('history-status');
  let timer,request,openFirst=false;

  function openFirstHit() {
    const first=els.chatsList.querySelector('.history-item .chat-open');
    if (first) first.click();
    else openFirst=true;
  }

  function result(hit) {
    const dataset={id:hit.id,assistant:String(hit.assistant)};
    const label=hit.assistant?'Assistant chat':'Chat';
    const count=hit.count===1?'1 message':hit.count+' messages';
    const children=[
      el('span',{className:'history-label',text:label+' · '+(hit.count?count:'Title')}),
      el('span',{className:'chat-item-title',text:hit.title})
    ];
    if (hit.excerpt) children.push(el('span',{className:'history-excerpt',
      text:(hit.role==='user'?'You · ':'Reply · ')+hit.excerpt}));
    const open=button('history-hit',{className:'chat-open',dataset,children,title:hit.title});
    const item=el('div',{className:'chat-item history-item',attrs:{role:'listitem'}},[open]);
    const nav=el('div',{className:'history-nav',attrs:{hidden:true}},[
      button('history-hit',{className:'preview-text',dataset:{...dataset,step:-1},label:'Previous',ariaLabel:'Previous matching message'}),
      el('span',{attrs:{role:'status'}}),
      button('history-hit',{className:'preview-text',dataset:{...dataset,step:1},label:'Next',ariaLabel:'Next matching message'})
    ]);
    item.append(nav);
    return item;
  }

  function searchHistory() {
    openFirst=false;
    clearTimeout(timer);
    request?.abort();
    clearMatch();
    const query=state.chatQuery.trim(),projectId=activeProjectId();
    status.textContent='';
    if (!query) return false;
    request=new AbortController();
    const {signal}=request;
    els.chatsEmpty.hidden=true;
    status.textContent='Searching…';
    timer=setTimeout(async()=>{
      try {
        const {chats}=await api('/api/history/search',{method:'POST',body:{query,projectId},signal});
        if (signal.aborted) return;
        els.chatsList.replaceChildren(...chats.map(result));
        els.chatsList.scrollTop=0;
        status.textContent=chats.length+(chats.length===1?' chat':' chats')+(projectId?' in this project':' · Both chat modes');
        els.chatsEmpty.hidden=!!chats.length;
        if (!chats.length) els.chatsEmpty.textContent='No matching chats';
        if (openFirst && chats.length && document.activeElement===els.chatSearch) openFirstHit();
      } catch(error) {
        if (!signal.aborted) status.textContent=error.message;
      }
    },180);
    return true;
  }

  async function historyHit(target) {
    const {id,step}=target.dataset;
    const assistant=target.dataset.assistant==='true';
    const current=()=>assistant?state.currentAssistantChat:state.currentChat;
    const {signal}=request;
    const item=target.closest('.history-item');
    let chat=current();
    if (chat?.id!==id || state.screen!==(assistant?'assistants':'chat')) {
      chat=await selectChat(assistant,id,signal);
    }
    if (signal.aborted || current()!==chat || !item.isConnected) return;
    for (const other of els.chatsList.querySelectorAll('.history-item.is-active')) {
      other.classList.remove('is-active');
      other.querySelector('.history-nav').hidden=true;
    }
    item.classList.add('is-active');
    clearMatch();
    const matcher=wordMatcher(state.chatQuery);
    const matches=[];
    chat.messages.forEach((message,i)=>{
      if (message.content && matcher.find(message.content)?.all) matches.push(i);
    });
    if (!matches.length) return;
    const index=step?(Number(item.dataset.index)+Number(step)+matches.length)%matches.length:matches.length-1;
    item.dataset.index=index;
    const nav=item.querySelector('.history-nav');
    nav.hidden=matches.length<2;
    nav.querySelector('span').textContent=(index+1)+' / '+matches.length;
    const list=assistant?els.assistantMessages:els.messages;
    const row=list.children[matches[index]];
    if (row) reveal(row,matcher,assistant?els.assistantScroll:els.chatScroll);
  }
  return {searchHistory,historyHit,openFirstHit};
}
