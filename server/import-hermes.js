import {parseSkill,validateSkill} from './skills.js';
import {looksLikeSecret} from './memory.js';
import {HttpError} from './store.js';

// Only markdown content and explicit scalar preferences cross the local API.
// No host paths, source commands, executable skill assets or provider tokens.
export function hermesItems(files){
  if(!Array.isArray(files)||files.length>120)throw new HttpError(400,'Choose up to 120 supported files per import.');
  const items=[],skipped=[];
  for(const file of files){
    const {name,body,folder}=file||{};
    if(typeof body!=='string'||body.length>24000||!body.trim()||
      !['SKILL.md','MEMORY.md','USER.md','config.yaml'].includes(name)){skipped.push('Empty or unsupported file');continue}
    if(name==='config.yaml'){
      for(const line of body.split('\n')){
        const m=/^\s*(temperature|max_tokens|reasoning_effort):\s*([\w.]+)\s*$/.exec(line);
        if(!m)continue;
        const key={temperature:'temperature',max_tokens:'maxTokens',reasoning_effort:'thinking'}[m[1]];
        const value=key==='thinking'?m[2]:Number(m[2]);
        if(key==='thinking'?['auto','low','medium','high'].includes(value):
          key==='temperature'?value>=0&&value<=2:Number.isInteger(value)&&value>=1&&value<=32768)
          items.push({kind:'setting',key,value});
      }
      continue;
    }
    const sensitive=text=>/(?:sk-[\w-]{16,}|gh[pousr]_[\w]{16,}|-----BEGIN .*PRIVATE KEY|(?:password|token|api[_-]?key|secret)\s*[:=]\s*\S+)/i.test(text);
    if(name==='SKILL.md'){
      const parsed=parseSkill(body,'imported');
      const slug=('hermes-'+String(folder||parsed.name).toLowerCase().replace(/[^a-z0-9]+/g,'-')).slice(0,48).replace(/-+$/,'');
      if(sensitive(body)||body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').trim().length>12000){skipped.push('Sensitive or oversized skill');continue}
      try{
        const skill=validateSkill({...parsed,description:parsed.description||'Imported Hermes instructions'},slug);
        items.push({kind:'skill',skill});
      }catch{skipped.push('Invalid skill')}
    }else for(const raw of body.split(/^\s*§\s*$/m)){
      const text=raw.trim();
      if(!text)continue;
      if(text.length>2000||looksLikeSecret(text)||sensitive(text)){skipped.push('Sensitive or oversized memory');continue}
      items.push({kind:name==='USER.md'?'preference':'fact',text});
    }
  }
  if(items.length>300)throw new HttpError(400,'Choose fewer files. Import up to 300 items at once.');
  return {items,skipped};
}

export function importer({store,skills,memory}){
  let snapshot;
  return {
    preview(files){
      const result=hermesItems(files);
      snapshot={...result,id:crypto.randomUUID(),until:Date.now()+600000};
      return snapshot;
    },
    async apply(id,indices){
      if(!snapshot||id!==snapshot.id||snapshot.until<Date.now())throw new HttpError(409,'Review the files again.');
      if(!Array.isArray(indices)||!indices.length||indices.some(i=>!Number.isSafeInteger(i)||!snapshot.items[i]))throw new HttpError(400,'Choose at least one item.');
      const current=snapshot;snapshot=null;
      let added=0;
      const issues=[];
      for(const i of new Set(indices)){
        const item=current.items[i];
        try{
          if(item.kind==='skill')await skills.save(item.skill,{createOnly:true});
          else if(item.kind==='setting')await store.updateSettings({[item.key]:item.value});
          else if(!memory.propose({type:item.kind,text:item.text,tags:['hermes']})){issues.push('Memory already present');continue}
          added++;
        }catch{issues.push(item.kind==='skill'?'Duplicate or unavailable skill':'Could not import '+item.kind)}
      }
      await skills.refreshPromptContext();
      return {added,issues};
    }
  };
}
