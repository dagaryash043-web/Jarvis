import {HttpError,isUuid} from './store.js';

// If either half used protected input, neither half can be turned into a
// portable draft. In particular a reply can quote a private document.
function* eligible(chat,assistant){
  let turn=[],position=0;
  function* visible(){
    // A request is saved before its reply has a chance to mark the exchange private.
    if(turn[0]?.role!=='user' || !turn.some(m=>m.role==='assistant' && m.content.trim()) ||
      turn.some(m=>m.privateTo || m.stopped || m.work || m.recipient ||
      m.documents?.length || m.docRefs?.length || m.steps?.length || m.artifacts?.length ||
      m.content.includes('\n\n[Attached files:')))return;
    for(const {id,role,content,createdAt} of turn){
      if(content.trim())yield {chat:chat.id,assistant,id,role,content,createdAt,position:position++};
    }
  }
  for(const message of chat.messages){
    if(message.role==='user'){yield* visible();turn=[]}
    turn.push(message);
  }
  yield* visible();
}

export async function excerpts(store,{query='',projectId=null,offset=0,selection},signal){
  if(projectId!==null && !isUuid(projectId))throw new HttpError(400,'Choose a valid project.');
  if(selection!==undefined){
    if(!Array.isArray(selection)||!selection.length||selection.length>100)throw new HttpError(400,'Choose 1 to 100 messages.');
    const chats=new Map(),seen=new Set(),rows=[];
    let size=0;
    for(const ref of selection){
      signal.throwIfAborted();
      if(!isUuid(ref?.chat)||!isUuid(ref.id)||typeof ref.assistant!=='boolean')throw new HttpError(400,'Choose a saved message.');
      const key=ref.assistant+':'+ref.chat;
      if(!chats.has(key)){
        const chat=ref.assistant?await store.getAssistantChat(ref.chat):await store.getChat(ref.chat);
        if(projectId && (ref.assistant||chat.projectId!==projectId))throw new HttpError(409,'The project changed. Select the messages again.');
        chats.set(key,new Map(Array.from(eligible(chat,ref.assistant),row=>[row.id,row])));
      }
      const row=chats.get(key).get(ref.id);
      if(!row||seen.has(row))throw new HttpError(409,'A selected message is no longer available. Reopen Chat excerpts.');
      seen.add(row);
      size+=(rows.length?2:0)+(row.role==='user'?4:7)+row.content.length;
      if(size>80000)throw new HttpError(400,'Select fewer messages to fit 80,000 characters.');
      rows.push(row);
    }
    return {rows};
  }
  if(typeof query!=='string'||query.length>160||!Number.isSafeInteger(offset)||offset<0)
    throw new HttpError(400,'Enter a shorter search or reload the list.');
  const term=query.trim().toLowerCase(),pageSize=20;
  const rows=[];
  const order=(a,b)=>b.createdAt.localeCompare(a.createdAt)||a.chat.localeCompare(b.chat)||b.position-a.position;
  let total=0;
  for(const assistant of projectId?[false]:[false,true]){
    for await(const chat of store.savedChats(assistant,signal)){
      if(projectId && chat.projectId!==projectId)continue;
      const titleMatch=chat.title.toLowerCase().includes(term);
      for(const item of eligible(chat,assistant)){
        if(!titleMatch && !item.content.toLowerCase().includes(term))continue;
        total++;
        rows.push({...item,title:chat.title});
      }
      // Keep only candidates up to the page being displayed.
      if(rows.length>offset+pageSize){rows.sort(order);rows.length=offset+pageSize}
    }
  }
  return {total,rows:rows.sort(order).slice(offset,offset+pageSize)};
}
