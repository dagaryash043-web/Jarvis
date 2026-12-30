// Session only. Keep File handles in the renderer until Send, removal or close.
export function createDrafts(prompt,refresh) {
  const parked=new Map();
  const empty=key=>({key,text:'',files:[],mentions:[],revision:0});
  let active=empty('new:');
  prompt.addEventListener('input',()=>{ active.revision++; });

  function select(id,owner='',created=false) {
    const blank='new:'+(owner||'');
    const key=id||blank;
    if (active.key===key) return;
    if (created && active.key===blank) {
      active.key=key;
      return;
    }
    active.text=prompt.value;
    if (active.text || active.files.length || active.mentions.length) parked.set(active.key,active);
    const from=created?blank:key;
    active=parked.get(from)||empty(key);
    parked.delete(from);
    active.key=key;
    prompt.value=active.text;
    refresh();
  }

  // Capture the actual draft, even when the server acknowledges Send after
  // navigation. A newer edit may have exactly the same text as the old one.
  function capture() {
    const draft=active;
    const revision=draft.revision;
    const value=prompt.value;
    return {
      current:()=>active===draft,
      accepted(files,clear) {
        const visible=active===draft;
        if (clear && draft.revision===revision) {
          if (visible && prompt.value===value) prompt.value='';
          if (draft.text===value) draft.text='';
        }
        draft.files=draft.files.filter(file=>!files.includes(file));
        draft.mentions=draft.mentions.filter(file=>!files.includes(file));
        if (visible) refresh();
        else if (!draft.text && !draft.files.length && !draft.mentions.length && parked.get(draft.key)===draft) parked.delete(draft.key);
      }
    };
  }

  function prune(ids,owners) {
    for (const key of parked.keys()) {
      if (key.startsWith('new:') ? owners && !owners.has(key.slice(4)) : !ids.has(key)) parked.delete(key);
    }
  }
  return {select,capture,prune,files:()=>active.files,mentions:()=>active.mentions,has:id=>parked.has(id)};
}
