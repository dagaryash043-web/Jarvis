// Say which rules file the model gets for the connected folder. An answer
// for a folder that is no longer selected is dropped.
export async function showProjectRules({state,api}) {
  const note=document.getElementById('folder-rules'), folder=state.codeFolder;
  note.hidden=true;
  // While the folder tools are off, no text from the folder is used.
  if (!folder || document.getElementById('folder-status').textContent) return;
  const rules=await api('/api/project-rules?folderId='+encodeURIComponent(folder.id)).catch(()=>null);
  if (!rules?.name || state.codeFolder!==folder) return;
  note.textContent=rules.problem?rules.name+' is not used. '+rules.problem:
    'Using '+rules.name+'. The selected model gets these rules with every message.'+
    (rules.shortened?' Only the first 12,000 characters are sent.':'');
  note.hidden=false;
}
