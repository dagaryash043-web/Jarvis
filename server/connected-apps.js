import { isDeepStrictEqual } from 'node:util';
import { HttpError } from './store.js';
import { runAgent } from './codex-agent.js';

const invalid=message=>new HttpError(400,message);
const slug=name=>String(name||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').replace(/^apollo-io$/,'apollo');
const actionName=t=>t.name.split('.').at(-1);
const mode=t=>t.annotations?.destructiveHint?'May delete or change data'
  : t.annotations?.readOnlyHint===true?'Reported as read-only':'May change data, contact others or use credits';

export function appTools(links=[]) {
  if (!links.length) return [];
  const app={type:'string',enum:links.map(link=>link.id)};
  return [
    {type:'function',function:{name:'find_app_actions',
      description:'Find supported operations in a linked app before calling it. Search by one keyword, such as search, list, create, or draft. Results include argument names and required fields.',
      parameters:{type:'object',properties:{app,keyword:{type:'string'},page:{type:'integer',minimum:1}},required:['app','keyword']}}},
    {type:'function',function:{name:'call_app_action',
      description:'Run one approved connected action. Use an exact action from find_app_actions and a JSON object string with its parameters. Never submit credentials. Never repeat a declined or failed write.',
      parameters:{type:'object',properties:{app,action:{type:'string'},arguments_json:{type:'string',description:'JSON object, e.g. {"query":"from:team","max_results":5}'}},required:['app','action','arguments_json']}}}
  ];
}

export function appRequest(message) {
  const match=message.trim().match(/^(?:please )?search (?:my )?(gmail|google drive|google contacts) for (.+)$/i);
  if (!match) return null;
  const app=slug(match[1]), query=match[2].trim();
  const action={gmail:'search_emails','google-drive':'search','google-contacts':'search_contacts'}[app];
  const args=app==='google-drive'?{query,topn:5}:{query,max_results:5};
  return {name:'call_app_action',args:{app,action,arguments_json:JSON.stringify(args)}};
}

function actionInputs(tool,raw) {
  let args;
  try { args=typeof raw==='string'?JSON.parse(raw):raw; }
  catch { throw invalid('Provide action inputs as a JSON object.'); }
  if (!args || typeof args!=='object' || Array.isArray(args) || JSON.stringify(args).length>50000) {
    throw invalid('Use an object with at most 50,000 characters of action inputs.');
  }
  const schema=tool.inputSchema||{};
  for (const key of schema.required||[]) {
    if (!Object.hasOwn(args,key)) throw invalid('This action requires '+key+'.');
  }
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties||{},key) || /^(?:__proto__|constructor|prototype|password|api_key|access_token|refresh_token)$/i.test(key)) {
      throw invalid('Unsupported input field. Check the action details.');
    }
  }
  return args;
}

// Metadata discovery never starts a model turn. Every actual call rechecks
// the broker's app binding and schema plus Jarvis's per-plugin permission.
export class ConnectedApps {
  constructor(store,run=runAgent) {
    this.store=store;
    this.run=run;
    this.cache=[];
    this.updated=0;
    this.loading=null;
  }

  async load(refresh=false) {
    if (!refresh && Date.now()-this.updated<5*60000) return this.cache;
    if (this.loading) return this.loading;
    this.loading=this.run({connector:{},signal:AbortSignal.timeout(55000)}).then(({apps,tools})=>{
      const results=[];
      for (const app of apps) {
        if (!app.id || !app.runtimeName || !app.enabled || !app.callable) continue;
        const id=slug(app.runtimeName);
        const actions=tools.filter(t=>t._meta?.connector_id===app.id && typeof t.name==='string' && t.inputSchema?.properties)
          .sort((a,b)=>a.name.localeCompare(b.name));
        if (!id || !actions.length || results.some(r=>r.id===id)) continue;
        results.push({id,name:app.runtimeName,appId:app.id,actions});
      }
      this.cache=results.sort((a,b)=>a.name.localeCompare(b.name));
      this.updated=Date.now();
      return this.cache;
    }).finally(()=>{this.loading=null;});
    return this.loading;
  }

  async directory(refresh=false) {
    const links=await this.store.linkedApps();
    const available=refresh?await this.load(true):this.cache;
    const apps=available.map(({id,name,actions,appId})=>({id,name,count:actions.length,
      linked:links.some(link=>link.appId===appId && link.id===id)}));
    for (const link of links) {
      if (!apps.some(app=>app.id===link.id)) apps.push({id:link.id,name:link.name,linked:true,count:0,unavailable:refresh});
    }
    return apps;
  }

  async connect(id,linked) {
    if (typeof linked!=='boolean') throw invalid('Choose whether to link this app.');
    const list=linked?await this.load():await this.store.linkedApps();
    const selected=list.find(app=>app.id===id);
    if (!selected) throw invalid('Refresh available apps and choose an installed connection.');
    await this.store.linkApp(selected,linked);
  }

  async allowed(id,appId) {
    const [settings,enabled]=await Promise.all([this.store.getRawSettings(),this.store.getEnabledToolMap()]);
    const link=enabled.appLinks?.find(a=>a.id===id && (!appId || a.appId===appId));
    if (!link || settings.toolPolicy!=='ask') throw new HttpError(403,'Link and enable this app under Plugins and select Ask each step.');
    return link;
  }

  async details(id) {
    const link=await this.allowed(id);
    const app=(await this.load()).find(entry=>entry.id===id && entry.appId===link.appId);
    if (!app) throw invalid('This app is no longer available. Check its connection.');
    return app;
  }

  describe(tool) {
    return {action:actionName(tool),description:String(tool.description||tool.title||'').slice(0,700),
      scope:mode(tool),required:tool.inputSchema.required||[],properties:tool.inputSchema.properties||{}};
  }

  async plan(name,raw) {
    const app=await this.details(slug(raw?.app));
    if (name==='find_app_actions') {
      const keyword=String(raw.keyword||'').trim().toLowerCase().slice(0,80);
      const page=Math.max(1,Math.min(100,Number.parseInt(raw.page,10)||1));
      const matches=app.actions.filter(t=>(actionName(t)+' '+t.description).toLowerCase().includes(keyword))
        .sort((a,b)=>Number(actionName(b).includes(keyword))-Number(actionName(a).includes(keyword)));
      const start=(page-1)*6;
      const actions=matches.slice(start,start+6).map(t=>{
        const {action,description,scope,required,properties}=this.describe(t);
        const inputs=Object.fromEntries(Object.entries(properties).map(([k,v])=>[k,v.enum||v.type||'value']));
        return {action,description:description.slice(0,250),scope,required,inputs};
      });
      return {app,display:{app:app.name,keyword,page},result:{
        text:JSON.stringify({total:matches.length,page,actions}),summary:'Found '+matches.length+' actions in '+app.name
      }};
    }
    if (name!=='call_app_action') throw invalid('Unknown plugin command.');
    const candidates=app.actions.filter(t=>t.name===raw.action || actionName(t)===raw.action);
    if (candidates.length!==1) throw invalid('Find an exact action name in this connected app first.');
    const tool=candidates[0];
    const args=actionInputs(tool,raw.arguments_json);
    return {app,tool,args,display:{app:app.name,action:actionName(tool),access:mode(tool),inputs:args}};
  }

  async execute(plan,signal) {
    const {app,tool,args}=plan;
    await this.allowed(app.id,app.appId);
    if (plan.result) return plan.result;
    signal?.throwIfAborted();
    const confirm=async current=>{
      if (current.name!==tool.name || current._meta?.connector_id!==app.appId ||
        !isDeepStrictEqual(current._meta?.link_id,tool._meta?.link_id) ||
        !isDeepStrictEqual(current.inputSchema,tool.inputSchema) || mode(current)!==mode(tool)) {
        throw invalid('The app action changed. Refresh the list and review again.');
      }
      await this.allowed(app.id,app.appId);
    };
    const timeout=AbortSignal.timeout(120000);
    const response=await this.run({connector:{call:{appId:app.appId,tool:tool.name,args,confirm}},
      signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if (response.isError) throw invalid('The app reported an error. Check its sign-in and inputs before retrying.');
    const text=response.content?.filter(c=>c?.type==='text').map(c=>c.text).join('\n')
      || JSON.stringify(response.structuredContent||{status:'Action returned no text'});
    return {text:text.slice(0,80000),summary:app.name+' · '+actionName(tool)};
  }
}
