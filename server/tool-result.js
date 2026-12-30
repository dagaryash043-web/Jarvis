// Keep each model's tool result inside its existing budget. Workspace reads
// reserve space for continuation instructions inside these same limits.
export const LOCAL_RESULT=6000, REMOTE_RESULT=24000, AGENT_RESULT=80000;

// project_read already fits its pages to the model (project-reading.js). This
// is only the upper bound for that one tool.
export const resultLimit=(name,limit)=>name==='project_read'?(limit===LOCAL_RESULT?24400:Math.max(limit,48400)):limit;

export function modelToolText(value,limit){
  const text=String(value??'');
  if(text.length<=limit)return text;
  const suffix='\n[Partial tool result. Additional content omitted.]';
  return text.slice(0,limit-suffix.length).replace(/[\uD800-\uDBFF]$/,'')+suffix;
}

export function toolError(error){
  if(!error?.expose || !error.message)return 'The tool could not run. Check the inputs and try again.';
  // Details help the model to correct a call. People see the first line.
  return error.message+(error.detail?'\n'+error.detail:'');
}
