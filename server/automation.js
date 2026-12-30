import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError, isProviderModel } from './store.js';
import {validateDraft} from './task-output.js';

// Candidates are resolved from saved settings. The queue never stores credentials
// or accepts an endpoint URL from a task or a model.
export function taskRoutes(settings) {
  const routes = [];
  const add = (active, label, model, endpoint = '') => {
    const id = active.type + ':' + (active.id || active.provider || '');
    if (!routes.some(r => r.id === id)) routes.push({ id, active, label, model, endpoint });
  };
  const current = settings.activeModel;
  const clouds = settings.cloudModels || [];
  const cloud = clouds.find(c => current.type === 'cloud' && c.id === current.id);
  if (current.type === 'gguf') add(current, 'Selected GGUF', current.id);
  if (current.type === 'account') add(current, current.provider, current.provider);
  if (isProviderModel(current.id)) add(current, current.id.slice(2), current.id);
  if (current.type === 'cloud' && cloud) add(current, cloud.name, cloud.model, cloud.baseUrl);
  if (current.type === 'local' || settings.model) {
    add({type:'local'}, settings.model || 'Local server', settings.model, settings.baseUrl);
  }
  for (const c of clouds) add({type:'cloud',id:c.id}, c.name, c.model, c.baseUrl);
  return routes;
}

export function chooseRoute(routes, settings, objective, candidates, load = new Map()) {
  if (!candidates?.length) {
    if (settings.activeModel.type === 'agent') throw new HttpError(409, 'Select a task model or switch from Codex agent.');
    candidates = [settings.activeModel.type + ':' + (settings.activeModel.id || settings.activeModel.provider || '')];
  }
  if (!Array.isArray(candidates) || candidates.some(id => !routes.some(r => r.id === id))) {
    throw new HttpError(409, 'The selected task model is unavailable. Refresh the task panel.');
  }
  const coding = /\b(code|debug|test|tests|javascript|python|function|bug|refactor|sql|api)\b/i.test(objective);
  const analysis = /\b(solve|reason|compare|analy[sz]e|math|research|prove|plan|calculate)\b/i.test(objective);
  const kind = coding ? 'coding' : analysis ? 'analysis' : 'general';
  const preference = coding ? /coder|code|devstral|programming/i :
    analysis ? /reason|think|math|r1\b|o[134]\b|research/i : /fast|mini|flash|small|lite/i;
  const ranked = routes.filter(r => candidates.includes(r.id)).map(route => ({
    route, score: (preference.test(route.label + ' ' + route.model) ? 4 : 0) - (load.get(route.id) || 0)
  })).sort((a,b) => b.score - a.score);
  const selected = ranked[0].route;
  load.set(selected.id,(load.get(selected.id)||0)+1);
  return { ...selected, reason: candidates.length > 1 ? 'Automatic · '+kind : 'Selected model' };
}

export function resolveRoute(settings, route) {
  if (!route) throw new HttpError(409,'This task has no saved model. Start a new task.');
  // A saved GGUF is a file on this PC. It stays usable after the chat model
  // changes, and loading it reports a missing file.
  // A model of a provider is checked when it is used.
  if (route.active?.type === 'gguf' || (route.active?.type === 'cloud' && isProviderModel(route.active.id))) return { ...settings, activeModel:route.active };
  const found = taskRoutes(settings).find(r => r.id === route.id);
  if (!found || found.endpoint !== route.endpoint || found.model !== route.model) {
    throw new HttpError(409,'Task model changed or was removed. Restore the original model to resume.');
  }
  return { ...settings, activeModel:found.active };
}

function retryable(error) {
  const status = Number(error?.message?.match(/HTTP (\d{3})/)?.[1] || error?.status);
  return [408,429,500,502,503,504].includes(status) ||
    ['ECONNRESET','ETIMEDOUT','EAI_AGAIN'].includes(error?.code);
}

// Planning has no tools and can only propose text steps, never privileges.
async function decompose(job,runStep) {
  const {plan}=job;
  const reserve=2+(plan.outputName?1:0);
  // A compact file transformation needs one evidence pass plus independent
  // validation and delivery. Avoid sending the same input through four turns.
  const compact=!!plan.outputName && job.objective.length<=640 && !job.objective.includes('\n');
  const count=Math.min(compact?1:3,job.maxTurns?job.maxTurns-plan.turns-reserve:3);
  if(count<1)throw new HttpError(409,'Automatic planning needs at least three remaining turns.');
  const objective=job.objective;
  let proposal;
  for(let attempt=0;attempt<2;attempt++){
    job.signal.throwIfAborted();
    try{
      proposal=await runStep({...job,tools:[],planning:true,maxTurns:1,
        correction:'Plan this task without doing it. Return only a JSON array of 1 to '+count+' short strings describing distinct intermediate steps. Combine related operations into a single step for simple tasks. A separate final stage will check constraints and produce the requested result. Do not include final delivery, tool permissions, or requests for new access.',
        objective,onTurn:n=>job.onTurn(plan.turns+n)});
      break;
    }catch(error){
      if(attempt || !retryable(error))throw error;
      job.onEvent('retry',{stage:'planning',strategy:'backoff'});
      await sleep(600,undefined,{signal:job.signal});
    }
  }
  job.signal.throwIfAborted();
  plan.turns++;
  let steps;
  try{steps=JSON.parse(proposal.text.match(/\[[\s\S]*\]/)?.[0])}catch{}
  const valid=Array.isArray(steps)&&steps.length>0&&steps.every(s=>typeof s==='string'&&s.trim()&&s.length<=700);
  if(valid){
    steps=[...new Set(steps.map(s=>s.trim()))];
    if(steps.length>count)steps=[...steps.slice(0,count-1),steps.slice(count-1).join(' ').slice(0,1800)];
  }
  else steps=['Inspect the inputs and compute a candidate solution. Record the constraints, supporting evidence and any uncertainty.'];
  plan.stages=[...steps,'Check the proposed result against every original requirement, correct mistakes and deliver the final result.'];
  plan.followups=plan.stages.slice(1);
  job.checkpoint(plan);
  job.onEvent('plan',{steps:plan.stages,fallback:!valid});
}

// Replace just the failing instruction, keeping completed work, the original
// objective, the authorized tools and the destination under host control.
async function replan(job,runStep,i,correction,reserve){
  const {plan}=job;
  const current=plan.stages[i];
  let replacement='';
  if(!job.maxTurns || job.maxTurns-plan.turns>reserve){
    const proposal=await runStep({...job,tools:[],planning:true,maxTurns:1,
      objective:job.objective+'\nStage needing repair: '+current.slice(-700),
      correction:correction+'\nReturn one short replacement stage instruction using a different strategy. No tools or new privileges. Preserve the requested result. Do not perform this stage yet.',
      onTurn:n=>job.onTurn(plan.turns+n)});
    job.signal.throwIfAborted();
    plan.turns++;
    replacement=proposal.text.trim().slice(0,700);
  }
  plan.stages[i]=replacement||current.slice(-700)+' '+correction;
  plan.followups=plan.stages.slice(1);
  job.checkpoint(plan);
  job.onEvent('replan',{stage:i+1,step:plan.stages[i]});
}

// No side effects in a retry. The successful final draft is published once
// outside this loop, using the user-supplied destination and fresh policy.
export async function runWorkflow(job, runStep, publish) {
  const plan = job.plan;
  if(plan.autoPlan&&!plan.stages)await decompose(job,runStep);
  const stages = plan.stages || [job.objective,...plan.followups];
  const completed = plan.completed;
  for (let i = completed.length; i < stages.length; i++) {
    const last=i===stages.length-1;
    const outputName=last?plan.outputName:'';
    let correction = '';
    for (let attempt = 0; ; attempt++) {
      job.signal.throwIfAborted();
      const stage=plan.stages ? 'Original objective:\n'+job.objective+'\n\nCurrent stage '+(i+1)+' of '+stages.length+': '+stages[i]+
        (last?'':'\nDo only this stage. Return concise facts and results for the following stages. Do not write a file yet.') : stages[i];
      // Reserve a final model response for each remaining stage.
      const reserve=stages.length-i+(plan.outputName?1:0);
      const future=stages.length-i-1+(!last&&plan.outputName?1:0);
      const remaining = job.maxTurns ? job.maxTurns - plan.turns - future : 0;
      if (job.maxTurns && job.maxTurns-plan.turns<reserve) throw new HttpError(409,'The requested turn budget has been used.');
      const offset = plan.turns;
      job.onEvent('stage',{number:i+1,total:stages.length,attempt:attempt+1,model:plan.route.label});
      const used = n => {
        plan.turns = Math.max(plan.turns,offset+n);
        job.onTurn(plan.turns);
      };
      try {
        const result = await runStep({...job, objective:stage, maxTurns:remaining, outputName,
          context:plan.stages?completed.map(c=>c.text).join('\n\n').slice(-20000):completed.at(-1)?.text || '', correction, onTurn:used });
        job.signal.throwIfAborted();
        used(result.turns || 1);
        if (!result.text && !result.draft) throw new HttpError(502,'The model returned an empty result.');
        if(outputName&&!result.draft)throw new HttpError(422,'No file was created. Call create_file with the requested name and complete contents.');
        if (result.failedTool && !result.recovered) {
          throw new HttpError(502,'A read-only tool failed. Its output could not be verified.');
        }
        if(outputName)plan.pending={name:outputName,content:validateDraft(outputName,result.draft,plan.fields)};
        completed.push({text:(result.text||'Prepared '+outputName).slice(0,20000),model:result.model});
        job.checkpoint(plan);
        job.onEvent('checkpoint',{completed:completed.length,total:stages.length});
        break;
      } catch (error) {
        job.signal.throwIfAborted();
        const invalid=outputName && error.status===422;
        if (attempt || !(invalid || retryable(error)) || (job.maxTurns && job.maxTurns-plan.turns<reserve)) throw error;
        const failedTool = error.message.includes('read-only tool');
        correction = invalid ? 'The prior attempt failed verification. Revise your approach and correct this problem: '+error.message :
          failedTool ? 'The previous tool failed. Use a different read-only approach and verify the evidence. Do not repeat the failing call.' :
          'Retry the unfinished stage. Give a concise answer and check it against the objective.';
        if(plan.stages && (invalid||failedTool)){
          await replan(job,runStep,i,correction,reserve);
        }
        if(invalid){job.onEvent('retry',{stage:i+1,strategy:'correct file'});continue}
        job.onEvent('retry',{stage:i+1,strategy:failedTool?'change tool':'shorter response after backoff'});
        await sleep(600,undefined,{signal:job.signal});
      }
    }
  }
  if(plan.outputName && !plan.artifact)await publish(job);
  return {...completed.at(-1), turns:plan.turns};
}
