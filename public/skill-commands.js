// Saved skills appear as commands next to the built-in ones, which always
// win when both have the same name.
export function createSkillCommands({state,api,showToast},commands,aliases) {
  let skills=[], loading=null, loadedAt=0;
  const builtIn=name=>commands.some(command=>command.name===name) || Object.hasOwn(aliases,name);

  function loadSkillCommands() {
    if (Date.now()-loadedAt<5000) return Promise.resolve();
    return loading??=api('/api/agent/skills').then(data=>{
      skills=data.skills.filter(skill=>!builtIn(skill.slug)).map(skill=>({name:skill.slug,description:skill.description||skill.name}));
      loadedAt=Date.now();
    }).catch(()=>{}).finally(()=>{loading=null});
  }

  // Is this text a message for the model rather than an action of the page?
  async function turnCommand(text) {
    const name=/^\/([a-z0-9][a-z0-9-]*)(?:\s|$)/i.exec(text)?.[1].toLowerCase();
    if (name==='plan') return true;
    if (!name || builtIn(name)) return false;
    await loadSkillCommands();
    return skills.some(skill=>skill.name===name);
  }

  async function compactChat(chat,assistant) {
    if (!chat?.messages.length) throw new Error('Open a conversation first.');
    showToast('Condensing earlier messages…');
    const result=await api((assistant?'/api/assistant-chats/':'/api/chats/')+chat.id+'/compact',{method:'POST',body:{}});
    const size=tokens=>Math.round(tokens).toLocaleString()+' tokens';
    showToast(result.after<result.before?'Condensed '+result.summarized+' messages: about '+size(result.before)+' before, '+size(result.after)+' now. The saved chat is unchanged.':
      'This chat is already short, about '+size(result.before)+'.');
  }

  return {loadSkillCommands,turnCommand,compactChat,skillItems:()=>skills};
}

// The last answer to /plan can be carried out. Models with tools run it as a
// task, which checks its own work. Others get it as the next message.
export function planOf(messages,message) {
  const at=messages.indexOf(message), request=/^\/plan\s+([\s\S]+)$/i.exec(messages[at-1]?.content||'')?.[1];
  return at>0 && at===messages.length-1 && request && message.role==='assistant' && message.content && !message.streaming && !message.stopped && !message.error?
    request.split('\n\n[Attached files:')[0].trim():null;
}
export const planMessage=(request,task)=>(task?'/work '+request.slice(0,11000)+'\n\n':'')+'Carry out the numbered plan from your last answer, step by step.';
