// Filter complete exchanges before building model input or resolving references
// such as "save this". Preserve positions so a hidden turn never shifts a
// follow-up to an earlier answer. The current request is always the last user.
export function recipientHistory(messages,recipient,automaticModel){
  let sensitive=false;
  const owner=entry=>entry?.privateTo || (entry?.documents?.length && entry.recipient);
  const visible=messages.map((entry,i)=>{
    const current=i===messages.length-1 && entry.role==='user';
    const pair=entry.role==='user'?messages[i+1]:messages[i-1];
    const restriction=owner(entry);
    const paired=pair?.role!==entry.role && owner(pair);
    // A server's first available model can change without a settings edit.
    // Match the actual responding model, including for historical uploads
    // that only have a recipient on the user side of the exchange.
    const reply=entry.role==='assistant'?entry:pair;
    const changed=automaticModel!==undefined && (reply?.role!=='assistant' || !automaticModel || reply.model!==automaticModel);
    if(!current && [restriction,paired].some(id=>id && (id!==recipient || changed)))
      return {role:entry.role,content:'[Private content omitted]',omitted:true,
        localOnly:restriction==='local-command' || paired==='local-command'};
    if(restriction===recipient || paired===recipient)sensitive=true;
    return entry;
  });
  return {visible,sensitive};
}
