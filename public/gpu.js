const gib = bytes => (bytes / (1024 ** 3)).toFixed(1);

export function watchGpu({ state, els, api, museKey, updateMuse, modelLabel }) {
  const panel = document.getElementById('gpu-panel');
  const label = document.getElementById('gpu-label');
  const metrics = document.getElementById('gpu-memory');
  const bar = document.getElementById('gpu-bar');
  const context = document.getElementById('gpu-context');
  const notice=document.getElementById('model-notice');
  const noticeText=document.getElementById('model-notice-text');
  function notify(text='',detail='',busy=false,calm=false) {
    notice.hidden=!text;
    notice.classList.toggle('loading',busy);
    notice.classList.toggle('calm',calm);
    notice.title=detail;
    if(noticeText.textContent!==text)noticeText.textContent=text;
  }
  // Query only the configured local server's model list. Never generate a
  // prompt or contact a remote account in the background for this notice.
  let lastEndpoint='',nextCheck=0;
  function checkEndpoint(){
    const {baseUrl,model,activeModel}=state.settings;
    const id=JSON.stringify([baseUrl,model]);
    if(lastEndpoint===id && Date.now()<nextCheck)return;
    if(lastEndpoint!==id)notify();
    lastEndpoint=id;
    nextCheck=Date.now()+30000;
    if(!baseUrl || !['localhost','127.0.0.1','[::1]'].includes(new URL(baseUrl).hostname))return;
    api('/api/models?baseUrl='+encodeURIComponent(baseUrl),{signal:AbortSignal.timeout(6000)})
      .catch(()=>({error:'Could not reach the local model server.'}))
      .then(({models,error})=>{
        if(lastEndpoint!==id || state.settings.activeModel.type!==activeModel.type ||
          state.settings.baseUrl!==baseUrl || state.settings.model!==model)return;
        // A new Jarvis has no model yet. That is a first step, not a fault.
        if(!model && (error || !models?.length))notify('Choose a model to get started','Pick a model on this PC or connect a provider.',false,true);
        else if(error)notify('Local model server unavailable',error);
        else if(!models?.length)notify('No local model loaded');
        else if(model && !models.some(item => (item?.id || item) === model))notify('Model unavailable · '+model);
        else notify();
      });
  }

  async function refresh() {
    try {
      const active = state.settings?.activeModel;
      if (active?.type !== 'gguf') {
        panel.hidden = true;
        els.localRuntimeInfo.textContent = 'Select a GGUF file to load it.';
        if(active?.type==='local')checkEndpoint();
        else {lastEndpoint='';notify()}
        return;
      }
      lastEndpoint='';
      const key = museKey();
      const info = await api('/api/gpu', { museKey: key,signal:AbortSignal.timeout(6000) });
      if (active.id !== state.settings?.activeModel?.id || state.settings.activeModel.type !== 'gguf') return;
      if (key === museKey()) updateMuse(info);
      panel.hidden = false;
      const selected=info.id===active.id;
      const loading = selected && info.phase === 'loading';
      const unloaded = !selected || info.phase==='idle';
      const error = unloaded || (!loading && info.phase !== 'ready');
      const hasGpu = info.gpuLayers > 0;
      const percent = info.utilization;
      const mem = info.vram;
      const device = (info.devices || []).join(', ');
      label.textContent = unloaded?'Not loaded':info.preparing ? 'Preparing context' : loading ? 'Loading ' + Math.round((info.progress || 0) * 100) + '%'
        : error ? 'Load failed' : !hasGpu ? 'CPU' : percent == null ? 'GPU' : 'GPU ' + percent + '%';
      if(error)notify('Model not loaded · '+modelLabel(),selected && info.error || 'Select the model again to load it.');
      else if(loading)notify(label.textContent+' · '+modelLabel(),'',true);
      else notify();
      metrics.textContent = mem?.total ? gib(mem.used) + ' / ' + gib(mem.total) + ' GiB'
        : error ? 'See Local models' : loading ? 'Starting runtime' : 'CPU inference';
      bar.hidden = !mem?.total && !loading;
      bar.value = loading ? info.progress || 0 : mem?.total ? mem.used / mem.total : 0;
      panel.classList.toggle('gpu-error', error);
      const backend = info.backend === 'vulkan' ? 'Vulkan' : info.backend?.toUpperCase();
      const stats = !loading && !error && info.generation;
      const used=stats?.contextUsed;
      const measured=Number.isSafeInteger(used) && used>=0 && used<=info.contextSize;
      const contextLabel=stats?.reviewing?'Review context':stats?.running?'Context':'Last context';
      const usage=measured?contextLabel+' · '+used.toLocaleString()+' / '+info.contextSize.toLocaleString():'';
      context.hidden=!measured;
      context.textContent=usage;
      context.classList.toggle('near-limit',measured && (stats.shortened || used>=info.contextSize*.9));
      const speed = stats?.tokensPerSecond ? stats.tokensPerSecond.toFixed(1) + ' tokens/s' : '';
      if (stats?.reviewing) label.textContent += ' · Checking task';
      else if (stats?.waitingForTool) label.textContent += ' · Tool step';
      else if (speed && stats.running) label.textContent += ' · ' + speed;
      const details = [device, backend, hasGpu ? info.gpuLayers + ' GPU layers' : '',
        info.contextSize ? info.contextSize.toLocaleString() + ' token context' : '',
        stats?.waitingForTool ? 'Waiting for a tool or approval' : speed && (stats.running ? 'Generating at ' : 'Last reply ') + speed,
        stats?.firstTokenMs != null ? (stats.firstTokenMs / 1000).toFixed(1) + ' s model time to first token' : '',
        stats?.toolMs ? (stats.toolMs / 1000).toFixed(1) + ' s on tools and approvals' : '',
        stats?.wallFirstTokenMs > stats?.firstTokenMs ? (stats.wallFirstTokenMs / 1000).toFixed(1) + ' s to first token including waits' : '',
        stats?.outputTokens ? stats.outputTokens + ' output tokens' : '',
        measured ? usage+' tokens · '+(info.contextSize-used).toLocaleString()+' free'+(stats.running?'':' at the end of the call') : '',
        stats?.shortened ? 'Conversation shortened to fit' : '',
        stats?.limited ? 'Reply length limit reached' : '',
        percent != null ? 'Jarvis GPU ' + percent + '%' : '', mem?.total ? 'VRAM ' + metrics.textContent : ''];
      const status = error ? notice.title : details.filter(Boolean).join(' · ') || label.textContent;
      panel.title = status + (mem?.total ? '\nGPU shows Jarvis’s busiest engine. VRAM is reported by the model runtime.' : '');
      panel.setAttribute('aria-label', status);
      els.localRuntimeInfo.textContent = status;
    } catch {
      if(state.settings?.activeModel?.type==='gguf')notify('Model status unavailable');
      label.textContent = 'GPU';
      metrics.textContent = 'Status unavailable';
      context.hidden = bar.hidden = true;
      els.localRuntimeInfo.textContent = panel.title = 'Status unavailable';
      panel.setAttribute('aria-label',panel.title);
    } finally {
      setTimeout(refresh, document.hidden ? 4000 : 1000);
    }
  }
  refresh();
}
