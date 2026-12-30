// Stands in for the model engine, so loading can be tested without a model.
// Weights take a quarter of a gigabyte per layer, 131,072 tokens take 8 GB.
const GB=2**30;
export function fakeEngine(local,{layers=40,trained=131072,total=24}={}) {
  const calls=[], room=contextSize=>contextSize/131072*8*GB, engine={calls,hold:null,fail:null,room:total*GB};
  const insights={trainContextSize:trained,totalLayers:layers,flashAttentionSupported:true,
    estimateModelResourceRequirementsV2:async({gpuLayers})=>({gpuVram:gpuLayers*GB/4,cpuRam:(layers-gpuLayers)*GB/4}),
    estimateContextResourceRequirementsV2:async({contextSize,kvCacheKeyType})=>({gpuVram:room(contextSize)/(kvCacheKeyType===8?2:1),cpuRam:0}),
    configurationResolver:{resolveModelGpuLayersV2:async({fitContext},{getVramState})=>({gpuLayers:Math.max(0,Math.min(layers,Math.floor(((await getVramState()).free-room(fitContext.contextSize))/(GB/4))))})}};
  const llama={gpu:'vulkan',cpuMathCores:8,getGpuDeviceNames:async()=>['Test GPU'],getVramState:async()=>({total:total*GB,used:0,free:total*GB}),dispose:async()=>{},
    async loadModel(options){
      calls.push(['model',options]);
      await engine.hold;
      if(engine.fail)throw engine.fail;
      const gpuLayers=typeof options.gpuLayers==='number'?options.gpuLayers:layers;
      return {gpuLayers,trainContextSize:trained,fileInsights:insights,size:layers*GB/4,memoryUsage:{vram:gpuLayers*GB/4,ram:0},tokenize:text=>Array.from(text,(_,i)=>i),
        fileInfo:{metadata:{general:{architecture:'muse-glimmer'},tokenizer:{chat_template:'atem:function_calls'}}},
        async createContext(options){
          calls.push(['context',options]);
          if(room(options.contextSize)+gpuLayers*GB/4>engine.room)throw Error('Insufficient memory');
          return {contextSize:options.contextSize,memoryUsage:{vram:room(options.contextSize),ram:0},disposed:false,async dispose(){this.disposed=true}};
        },async dispose(){calls.push(['free'])}};
    }};
  local.getLlama=async()=>local.runtime=llama;
  local.inspect=async()=>{await local.getLlama();return insights};
  local.monitor.sample=()=>null;
  engine.restore=async()=>{
    await local.unload();
    for(const key of ['getLlama','inspect'])delete local[key];
    delete local.monitor.sample;
    local.runtime=null;
  };
  return engine;
}
