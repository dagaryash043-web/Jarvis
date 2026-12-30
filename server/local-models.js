import { GpuMonitor } from './gpu-monitor.js';
import { inspectMagma } from './magma.js';
import {LOCAL_RESULT,modelToolText,resultLimit,toolError} from './tool-result.js';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { runtimeMissing, RUNTIME_HELP } from './runtime-files.js';
import { ModelSettings, changedLoad, contextOnly, checkLoad, CORES } from './model-settings.js';

const GGUF_MAGIC = Buffer.from('GGUF', 'ascii');
const CHAT_CONTEXT_SIZE = 262_144;
const DEFAULT_MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024 * 1024;
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '$recycle.bin',
  'system volume information',
  'appdata',
  'windows',
  'program files',
  'program files (x86)',
  'programdata'
]);

// The engine fits a context up to this size unless the owner chose another one.
const contextFor = (load, trained) => Math.min(load.contextSize ?? CHAT_CONTEXT_SIZE, trained || load.contextSize || CHAT_CONTEXT_SIZE);
const squeezed = load => load.cacheType === 'q8' ? 'Q8_0' : undefined;
// Only the owner's replies follow these. Checks, summaries and answers in a
// fixed format keep the settings they were built with.
function sampling({ topK, topP, minP, seed, stop, repeatPenalty, presencePenalty, frequencyPenalty }) {
  const given = options => Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
  const penalties = given({ penalty: repeatPenalty, presencePenalty, frequencyPenalty });
  return given({ topK, topP, minP, seed, customStopTriggers: stop, repeatPenalty: Object.keys(penalties).length ? penalties : undefined });
}
const noRoom = error => error?.constructor?.name === 'InsufficientMemoryError' || /insufficient|not enough|too large for the available/i.test(error?.message || '');

export class LocalModelError extends Error {
  constructor(message, { status = 400 } = {}) {
    super(message);
    this.name = 'LocalModelError';
    this.status = status;
    this.expose = true;
  }
}

// llama.cpp's JSON grammar emits every property, including optional ones.
// Give unused inputs an explicit null choice. Keep the original tool schema
// for other providers and remove only these placeholders before approval.
function localParameters({properties={},required=[]}) {
  return {type:'object',properties:Object.fromEntries(Object.entries(properties).map(([key,schema])=>[
    key, required.includes(key) ? schema : {
      oneOf:[{type:'null'},schema],description:'Use null when unused. '+(schema.description||'')
    }
  ]))};
}

// Expose only the server-filtered definitions to the built-in GGUF runtime.
// The handler goes through the same approval gate as cloud model calls.
export function localFunctions(tools, executeTool, onToolEnd) {
  if (!tools?.length || !executeTool) return undefined;
  let nextCallId = 1;
  return Object.fromEntries(tools.map(({ function: { name, description, parameters } }) => [
    name, {
      description,
      params: localParameters(parameters),
      async handler(args = {}) {
        const callId = 'local-' + nextCallId++;
        try {
          const inputs=Object.fromEntries(Object.entries(args).filter(([key,value])=>
            value!==null || parameters.required?.includes(key)));
          const result = await executeTool(name, inputs, callId);
          const text = modelToolText(result.text,resultLimit(name,LOCAL_RESULT));
          onToolEnd?.(name, callId, result.summary, text);
          return text;
        } catch (error) {
          const reason=toolError(error);
          onToolEnd?.(name, callId, 'Step failed', '', reason.split('\n')[0]);
          return 'Tool unavailable: ' + reason;
        }
      }
    }
  ]));
}

// Keep overlapping tool waits out of generation speed. The approval dialog
// can stay open for minutes without the model doing any work.
export function generationMeter(stats,clock=()=>performance.now()) {
  const started=clock();
  let waits=0,waitStart=0,toolMs=0,firstBatch=0,firstTime=0;
  return {
    async duringTool(run) {
      if(waits++===0){waitStart=clock();stats.waitingForTool=true}
      try {return await run()}
      finally {
        if(--waits===0){
          toolMs+=clock()-waitStart;
          stats.toolMs=Math.round(toolMs);
          stats.waitingForTool=false;
        }
      }
    },
    onToken(tokens) {
      if(!tokens.length)return;
      const now=clock();
      const active=(waits?waitStart:now)-started-toolMs;
      if(!stats.outputTokens){
        firstBatch=tokens.length;
        firstTime=active;
        stats.firstTokenMs=Math.round(active);
        stats.wallFirstTokenMs=Math.round(now-started);
      }
      stats.outputTokens+=tokens.length;
      const elapsed=active-firstTime;
      if(elapsed>=100)stats.tokensPerSecond=Math.round(10000*(stats.outputTokens-firstBatch)/elapsed)/10;
    }
  };
}

// nextTokenIndex measures occupied positions in this evaluation. Counting all
// decoded tokens would also count positions reused after a context shift.
function contextUsed(record) {
  const used=record.sequence?.nextTokenIndex;
  return Number.isSafeInteger(used) && used>=0 && used<=record.contextSize ? used : undefined;
}

// Check for actual omissions in the evaluated history, including a shortened
// attachment. Never store a copy of the model's context in a usage record.
export function shortenedHistory(window,prior,prompt) {
  if (!window) return false;
  const turns=window.filter(item=>item.type!=='system');
  if (turns.length<prior.length+2) return true;
  return prior.some((item,i)=>item.type!==turns[i].type || (item.type==='user'
    ? item.text!==turns[i].text
    : item.response.join('')!==turns[i].response.filter(part=>typeof part==='string').join(''))) ||
    turns[prior.length]?.text!==prompt;
}

// llama.cpp emits the supplied response prefix as its first text and token
// callbacks. It is old text, so exclude it from the stream and speed meter.
export function replyStream(prefix,meter,onDelta) {
  let skipTokens=!!prefix,skipText=!!prefix,full='';
  const emit=chunk=>{
    if (typeof chunk!=='string' || !chunk) return;
    full+=chunk;
    onDelta?.(chunk);
  };
  return {
    onToken(tokens) {
      if (skipTokens) {skipTokens=false;return}
      meter.onToken(tokens);
    },
    onTextChunk(chunk) {
      if (skipText) {skipText=false;if(chunk===prefix)return}
      emit(chunk);
    },
    finish(text) {
      if (!full && text) emit(prefix && text.startsWith(prefix)?text.slice(prefix.length):text);
      return full;
    }
  };
}

// The native Muse template supports tool calls. Bypass expensive template
// matching only for confirmed Muse metadata, never just a filename match.
function isMuse(model) {
  const info=model.fileInfo?.metadata;
  return info?.general?.architecture==='muse-glimmer' && typeof info.tokenizer?.chat_template==='string'
    && info.tokenizer.chat_template.includes('atem:function_calls');
}

export function chatFormat(model,{MuseChatWrapper,resolveChatWrapper}) {
  if(isMuse(model))return new MuseChatWrapper();
  return resolveChatWrapper(model);
}


// Never shift or splice nonconsecutive tokens. On partial rollback some
// architectures drop the entire prefix. Zero retained tokens is a valid result.
async function keepSetup(sequence,tokens) {
  if(!tokens?.length || !sequence.nextTokenIndex)return 0;
  await sequence.adaptStateToTokens(tokens,false);
  const size=sequence.nextTokenIndex;
  if(!Number.isSafeInteger(size) || size<0 || size>tokens.length ||
    sequence.compareContextTokens(tokens).firstDifferentIndex!==size)throw Error('Unexpected prompt prefix');
  return size;
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MB';
  return (value / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function modelId(file) {
  return crypto.createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 16);
}

function displayName(file) {
  const base = path.basename(file).replace(/\.gguf$/i, '');
  return base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || base;
}

/**
 * Scans for .gguf files in the user's model folders and runs them directly
 * in-process through node-llama-cpp. No external model server or LM Studio needed.
 */
export class LocalModels {
  constructor({ dataDir, downloadsDir } = {}) {
    this.dataDir = path.resolve(dataDir || path.join(process.cwd(), 'data'));
    this.managedDir = path.join(this.dataDir, 'models');
    this.downloadsDir = downloadsDir ? path.resolve(downloadsDir) : path.join(os.homedir(), 'Downloads');
    this.cache = null;
    this.cacheAt = 0;
    this.llamaPromise = null;
    this.loaded = new Map();
    this.monitor = new GpuMonitor();
    this.loadState = { phase: 'idle' };
    this.runtime = null;
    this.busy = Promise.resolve();
    this.waiting = 0;
    this.lastUsed = Date.now();
    this.onUse = null;
    this.downloads = new Map();
    this.settings = new ModelSettings(this.dataDir);
    this.header = null;
    this.estimates = Promise.resolve();
  }

  scanDirs() {
    const envDirs = String(process.env.JARVIS_MODELS_DIRS || '')
      .split(path.delimiter)
      .map((entry) => entry.trim())
      .filter(Boolean);
    const dirs = [];
    const push = (dir) => {
      if (!dir) return;
      const resolved = path.resolve(dir);
      if (!dirs.includes(resolved)) dirs.push(resolved);
    };
    if (envDirs.length) {
      for (const dir of envDirs) push(dir);
      push(this.managedDir);
      return dirs;
    }
    push(this.managedDir);
    push(this.downloadsDir);
    const home = os.homedir();
    push(path.join(home, 'Downloads'));
    push(path.join(home, 'Models'));
    push(path.join(home, '.lmstudio', 'models'));
    push(path.join(home, '.cache', 'lm-studio', 'models'));
    if(process.env.HF_HOME)push(path.join(process.env.HF_HOME,'hub'));
    if(process.env.HF_HUB_CACHE)push(process.env.HF_HUB_CACHE);
    push(path.join(home, '.cache', 'huggingface', 'hub'));
    push(path.join(home, '.cache', 'llama.cpp'));
    return dirs;
  }

  async walk(dir) {
    const results = [];
    const queue = [{ dir, depth: 0 }];
    let visited = 0;
    while (queue.length && results.length < 200 && visited < 6000) {
      const current = queue.shift();
      let entries;
      try {
        entries = await fs.readdir(current.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        visited++;
        if (results.length >= 200) break;
        const full = path.join(current.dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (current.depth >= 5) continue;
          if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
          if (entry.name.startsWith('.') && entry.name !== '.cache') continue;
          queue.push({ dir: full, depth: current.depth + 1 });
        } else if (entry.isFile() && /\.gguf$/i.test(entry.name)) {
          results.push(full);
        }
      }
    }
    return results;
  }

  async describe(file, dir) {
    let stat;
    try {
      stat = await fs.stat(file);
    } catch {
      return null;
    }
    if (!stat.isFile() || stat.size <= 0) return null;
    const resolved = path.resolve(file);
    return {
      id: modelId(resolved),
      name: path.basename(file),
      title: displayName(file),
      fileName: path.basename(file),
      folder: path.basename(path.dirname(file)),
      size: stat.size,
      sizeLabel: formatBytes(stat.size),
      modifiedAt: stat.mtime.toISOString(),
      managed: isInside(this.managedDir, resolved),
      source: isInside(this.managedDir, resolved) ? 'downloaded' : 'local',
      path: resolved,
      dir
    };
  }

  publicModel(entry) {
    const { path: _hidden, dir: _dir, ...rest } = entry;
    return rest;
  }

  async scan({ refresh = true } = {}) {
    const now = Date.now();
    if (!refresh && this.cache && now - this.cacheAt < 3000) return this.cache;
    const dirs = this.scanDirs();
    const seen = new Map();
    const ignored = [];
    for (const dir of dirs) {
      if (!fsSync.existsSync(dir)) continue;
      const files = await this.walk(dir);
      for (const file of files) {
        const resolved = path.resolve(file);
        if (seen.has(resolved)) continue;
        // mmproj files are vision projectors, not chat models.
        if (/mmproj/i.test(path.basename(resolved))) {
          ignored.push(path.basename(resolved));
          continue;
        }
        const entry = await this.describe(resolved, dir);
        if (entry) seen.set(resolved, entry);
      }
    }
    const models = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    this.cache = {
      models,
      dirs,
      ignoredProjectors: ignored.length,
      scannedAt: new Date().toISOString()
    };
    this.cacheAt = now;
    return this.cache;
  }

  async resolve(id,{refresh=false}={}) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id)) {
      throw new LocalModelError('That local model id is not valid.', { status: 400 });
    }
    const loaded=this.loaded.get(id);
    if (!refresh && loaded?.entry) return loaded.entry;
    const { models } = await this.scan({ refresh: true });
    const found = models.find((model) => model.id === id);
    if (!found) {
      throw new LocalModelError('That local model file could not be found. Rescan local models in Settings and try again.', {
        status: 404
      });
    }
    return found;
  }

  async getLlama() {
    if (!this.llamaPromise) {
      this.llamaPromise = (async () => {
        const { getLlama } = await import('node-llama-cpp');
        const useGpu = !['0', 'false', 'off'].includes((process.env.JARVIS_LLAMA_GPU || '').toLowerCase());
        const llama = await getLlama({
          gpu: useGpu ? 'auto' : false,
          build: 'never',
          skipDownload: true,
          logLevel: 'error',
          logger: () => {}
        });
        this.runtime = llama;
        return llama;
      })().catch((error) => {
        this.llamaPromise = null;
        if (runtimeMissing()) throw new LocalModelError('Windows is missing a component that local models need. ' + RUNTIME_HELP);
        throw new LocalModelError(
          'The built-in local model runtime could not start: ' + (error?.message || 'unknown error').slice(0, 240)
        );
      });
    }
    return this.llamaPromise;
  }

  async runtimeInfo() {
    try {
      const llama = await this.getLlama();
      return { available: true, backend: 'node-llama-cpp', gpu: llama.gpu !== false, loaded: [...this.loaded.keys()] };
    } catch (error) {
      return { available: false, backend: 'node-llama-cpp', error: error.message, loaded: [] };
    }
  }

  // A reload of the same filename is a different instance for permissions.
  museSession(id) {
    const record = this.loaded.get(id);
    if (!record || this.loadState.id !== id || this.loadState.phase !== 'ready' || !isMuse(record.model)) return null;
    return record.museSession ??= crypto.randomUUID();
  }

  // Polling is passive. No model scans or native runtime initialization on a UI tick.
  async gpuStatus() {
    const status = { ...this.loadState, backend: null, devices: [], gpuLayers: 0, utilization: null, vram: null };
    if (!this.runtime) return status;
    const llama = this.runtime;
    status.backend = llama.gpu || 'cpu';
    const record = this.loaded.get(status.id);
    if (record) {
      status.museReady = Boolean(this.museSession(status.id));
      status.gpuLayers = record.model.gpuLayers;
      status.modelBytes = record.model.size;
      status.contextSize = record.contextSize;
      if(record.chatWrapper)status.chatFormat=record.chatWrapper.wrapperName;
      if (record.generation) {
        status.generation = { ...record.generation };
        if (record.generation.running) status.generation.contextUsed=contextUsed(record);
      }
    }
    if (llama.gpu) {
      status.devices = await llama.getGpuDeviceNames().catch(() => []);
      status.vram = await llama.getVramState().catch(() => null);
      status.utilization = this.monitor.sample();
    }
    return status;
  }

  // With apply, a model in memory takes over settings changed since it loaded.
  preload(id, { apply = false } = {}) {
    return this.enqueue(async () => {
      if (apply) await this.settings.retry(id);
      const present = this.loaded.get(id);
      if (present && !(apply && await this.changedLoad(present))) {
        this.loadState = { id, phase: 'ready', progress: 1 };
        return;
      }
      this.loadState = { id, phase: 'loading', progress: 0 };
      try {
        if (present) await this.reload(present);
        const record=await this.ensureLoaded(await this.resolve(id));
        if(record.model.fileInfo){
          this.loadState={id,phase:'loading',progress:1,preparing:true};
          record.chatWrapper??=chatFormat(record.model,await import('node-llama-cpp'));
          await this.createChatContext(record);
          this.loadState={id,phase:'ready',progress:1};
        }
      } catch (error) {
        this.loadState = { id, phase: 'error', error: error.message };
      }
    });
  }

  // Which kind of reload the changed settings need, or nothing.
  async changedLoad(record) {
    const now = record.load || {}, next = await this.settings.forLoading(record.entry.id), keys = changedLoad(now, next);
    if (!keys.length) return null;
    // With automatic layers, more context may push layers out of the GPU and
    // less may let more in. Only a model that is fully on the GPU keeps its place.
    const placed = next.gpuLayers !== undefined || this.runtime?.gpu === false || record.model.gpuLayers >= record.model.fileInsights?.totalLayers;
    return contextOnly(keys) && placed ? 'context' : 'model';
  }

  // Free what the changed settings replace. The weights stay when possible,
  // because reading them again can take minutes.
  async reload(record) {
    if (await this.changedLoad(record) === 'context') {
      await record.context?.dispose().catch(() => {});
      record.context = record.sequence = record.kept = null;
      record.load = await this.settings.forLoading(record.entry.id);
      record.contextSize = contextFor(record.load, record.model.trainContextSize);
      this.loadState = { id: record.entry.id, phase: 'loading', progress: 1, preparing: true };
      try { await this.createChatContext(record); return; }
      catch (error) { if (record.load.gpuLayers !== undefined) throw error; }
    }
    await this.disposeRecord(record);
  }

  // Limits of the model from the start of its file. Reads no weights.
  async inspect(entry) {
    // A model in memory already has them.
    const live = this.loaded.get(entry.id)?.model.fileInsights;
    if (live) return live;
    const key = [entry.path, entry.size, entry.modifiedAt].join('|');
    if (this.header?.key !== key) {
      const found = (async () => {
        const { readGgufFileInfo, GgufInsights } = await import('node-llama-cpp');
        return GgufInsights.from(await readGgufFileInfo(entry.path, { logWarnings: false }), await this.getLlama());
      })();
      this.header = { key, found };
      found.catch(() => { if (this.header?.found === found) this.header = null; });
    }
    // Its word list takes over 100 MB, so it goes soon after the last use.
    clearTimeout(this.headerTimer);
    this.headerTimer = setTimeout(() => { this.header = null; }, 60_000).unref();
    return this.header.found;
  }

  async modelSettings(id) {
    const entry = await this.resolve(id), own = await this.settings.get(id), record = this.loaded.get(id);
    let limits = {}, problem;
    try {
      const insights = await this.inspect(entry);
      limits = { contextSize: insights.trainContextSize, gpuLayers: insights.totalLayers, flashAttention: insights.flashAttentionSupported };
    } catch (error) {
      problem = error instanceof LocalModelError ? error.message : 'Jarvis could not read the limits of this file. It may be damaged or of an unsupported kind.';
    }
    return {
      ...this.publicModel(entry), ...own, problem,
      limits: { ...limits, threads: CORES, gpu: Boolean(this.runtime?.gpu), memoryLock: entry.size < os.totalmem() * 0.6 },
      automatic: { contextSize: contextFor({}, limits.contextSize), batchSize: 512, threads: this.runtime?.cpuMathCores, topK: 40, topP: 0.95, minP: 0, repeatPenalty: 1.1, presencePenalty: 0, frequencyPenalty: 0 },
      current: record && { contextSize: record.contextSize, gpuLayers: record.model.gpuLayers, changed: await this.changedLoad(record) }
    };
  }

  // What a load with these settings would need. Nothing is loaded for it.
  async estimate(id, wishes) {
    const load = checkLoad(wishes || {});
    const run = this.estimates.then(async () => {
      const entry = await this.resolve(id);
      // The engine holds its memory lock until a load is finished.
      if (this.loadState.phase === 'loading') return { busy: true };
      const insights = await this.inspect(entry), llama = await this.getLlama(), { GgmlType } = await import('node-llama-cpp');
      const kind = GgmlType[squeezed(load) || 'F16'], flashAttention = load.flashAttention ?? 'auto', contextSize = contextFor(load, insights.trainContextSize);
      let layers = 0, vram = null;
      if (llama.gpu) {
        vram = await llama.getVramState();
        // The model in memory makes room for the next one.
        for (const { model, context } of this.loaded.values()) vram.free += (model.memoryUsage?.vram || 0) + (context?.memoryUsage?.vram || 0);
        vram.free = Math.min(vram.free, vram.total);
        layers = load.gpuLayers !== undefined ? Math.min(load.gpuLayers, insights.totalLayers)
          : (await insights.configurationResolver.resolveModelGpuLayersV2({ fitContext: { contextSize } }, { getVramState: async () => ({ total: vram.total, free: vram.free }),
              defaultContextFlashAttention: flashAttention, defaultContextKvCacheKeyType: kind, defaultContextKvCacheValueType: kind })).gpuLayers;
      }
      const weights = await insights.estimateModelResourceRequirementsV2({ gpuLayers: layers });
      const context = await insights.estimateContextResourceRequirementsV2({ contextSize, modelGpuLayers: layers, batchSize: Math.min(load.batchSize ?? 512, contextSize), flashAttention, kvCacheKeyType: kind, kvCacheValueType: kind });
      const gpu = weights.gpuVram + context.gpuVram, ram = weights.cpuRam + context.cpuRam;
      return { contextSize, layers, gpu, ram, gpuFree: vram?.free ?? 0, gpuTotal: vram?.total ?? 0, ramFree: os.freemem(), ramTotal: os.totalmem(), fits: gpu <= (vram?.free ?? 0) };
    }).catch(error => { throw error instanceof LocalModelError ? error : new LocalModelError('The memory use could not be estimated for this file.'); });
    this.estimates = run.catch(() => {});
    return run;
  }

  // The general answer settings with the ones of this model on top.
  async withOwn(settings) {
    if (settings.activeModel?.type !== 'gguf') return settings;
    const { answer } = await this.settings.get(settings.activeModel.id);
    return { ...settings, temperature: answer.temperature ?? settings.temperature, maxTokens: answer.maxTokens ?? settings.maxTokens };
  }

  async ensureLoaded(entry) {
    this.onUse?.();
    this.loadState = { id: entry.id, phase: 'loading', progress: 0 };
    try {
      const record = await this.loadModel(entry);
      this.loadState = { id: entry.id, phase: 'ready', progress: 1 };
      return record;
    } catch (error) {
      this.loadState = { id: entry.id, phase: 'error', error: error.message };
      throw error;
    }
  }

  async verifyHeader(entry) {
    // Verify the file is really a GGUF file before handing it to llama.cpp.
    let handle;
    try {
      handle = await fs.open(entry.path, 'r');
      const magic = Buffer.alloc(4);
      await handle.read(magic, 0, 4, 0);
      if (!magic.equals(GGUF_MAGIC)) {
        throw new LocalModelError('"' + entry.name + '" is not a valid GGUF model file.');
      }
    } catch (error) {
      if (error instanceof LocalModelError) throw error;
      throw new LocalModelError('Could not open "' + entry.name + '". It may have been moved or deleted.', { status: 404 });
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  async loadModel(entry) {
    const existing = this.loaded.get(entry.id);
    if (existing) return existing;
    await this.verifyHeader(entry);
    // A saved GGUF selection can otherwise load another copy at startup
    // when the user has started the optional Magma service first.
    if (entry.size > 2 * 1024 ** 3 && await inspectMagma()) {
      throw new LocalModelError('Magma is using the GPU. Select Muse Glimmer · Magma 262K, or stop Magma before loading this file.');
    }
    const llama = await this.getLlama(), load = await this.settings.forLoading(entry.id);
    if (load.keepInMemory && entry.size >= os.totalmem() * 0.6) throw new LocalModelError('This model is too large to be locked in memory. Turn off "Keep in memory" for it under Settings › Models.');
    // The engine reports an unreadable file itself, in more detail.
    const limits = await this.inspect(entry).catch(() => null), contextSize = contextFor(load, limits?.trainContextSize);
    // Keep only one model in memory at a time so big files do not stack up.
    for (const loaded of [...this.loaded.values()]) await this.disposeRecord(loaded);
    let model;
    try {
      // Bypass the file cache only when the weights fit in free VRAM.
      // With partial offload the CPU may still need memory-mapped tensors.
      const allLayers=load.gpuLayers===undefined || load.gpuLayers>=limits?.totalLayers;
      const largeVulkan=process.platform==='win32' && llama.gpu==='vulkan' && entry.size>os.totalmem() && allLayers && load.mmap===undefined;
      const free=largeVulkan ? (await llama.getVramState().catch(()=>null))?.free : 0;
      model = await this.settings.guarded(entry.id, load, () => llama.loadModel({
        modelPath: entry.path,
        useDirectIo: largeVulkan && free>entry.size,
        gpuLayers: llama.gpu ? load.gpuLayers ?? { fitContext: { contextSize } } : 0,
        ...(load.mmap !== undefined && { useMmap: load.mmap }),
        ...(load.keepInMemory && { useMlock: true }),
        ...(load.flashAttention !== undefined && { defaultContextFlashAttention: load.flashAttention }),
        ...(squeezed(load) && { experimentalDefaultContextKvCacheKeyType: squeezed(load), experimentalDefaultContextKvCacheValueType: squeezed(load) }),
        onLoadProgress: value => { this.loadState.progress = value; }
      }));
    } catch (error) {
      if (noRoom(error)) throw new LocalModelError('"' + entry.name + '" does not fit in the graphics memory with these settings. Choose fewer GPU layers or a shorter context under Settings › Models.');
      const detail = String(error?.message || error || '').replace(/\s+/g, ' ').slice(0, 260);
      throw new LocalModelError(
        'Could not load "' + entry.name + '" directly. ' + (detail || 'The file may be unsupported or damaged.')
      );
    }
    const record = { model, entry, load, contextSize: contextFor(load, model.trainContextSize), loadedAt: Date.now() };
    this.loaded.set(entry.id, record);
    return record;
  }

  enqueue(task) {
    this.waiting++;
    const run = this.busy.then(task, task);
    this.busy = run.catch(() => {}).then(() => { this.waiting--; this.lastUsed = Date.now(); });
    return run;
  }

  // True when a model is loaded and nothing has used it for this long.
  idle(ms) {
    return this.loaded.size > 0 && this.waiting === 0 && Date.now() - this.lastUsed >= ms;
  }

  // Free the GPU. The next request loads the model again by itself.
  unload() {
    return this.enqueue(async () => {
      for (const loaded of [...this.loaded.values()]) await this.disposeRecord(loaded);
      this.loadState = { phase: 'idle' };
    });
  }

  async createChatContext(record) {
    if (record.context && !record.context.disposed) return record.context;
    const { batchSize, threads } = record.load || {};
    let context;
    try {
      context = await this.settings.guarded(record.entry?.id, record.load || {}, () => record.model.createContext({
        contextSize: record.contextSize, ...(batchSize && { batchSize: Math.min(batchSize, record.contextSize) }), ...(threads && { threads }),
        ...(record.load?.flashAttention !== undefined && { flashAttention: record.load.flashAttention }),
        // Given on every context, because the weights may stay when this changes.
        ...(record.load && { experimentalKvCacheKeyType: squeezed(record.load) || 'F16', experimentalKvCacheValueType: squeezed(record.load) || 'F16' })
      }));
    } catch (error) {
      if (!noRoom(error)) throw error;
      throw new LocalModelError('There is not enough memory for a context of ' + record.contextSize.toLocaleString('en-US') + ' tokens. Choose a shorter one under Settings › Models.');
    }
    // llama.cpp may round up to its internal allocation boundary.
    record.contextSize = context.contextSize;
    record.context = context;
    return context;
  }

  // Serialized by enqueue. Always erase the conversation, including native
  // function calls and replies. On any uncertain reset discard the context.
  async resetSession(record, session, setup) {
    record.kept = null;
    try {
      session?.dispose({ disposeSequence: false });
      if (!record.sequence) throw Error('Sequence unavailable');
      if(setup?.length)await keepSetup(record.sequence,setup);
      else await record.sequence.clearHistory();
    } catch {
      await record.context?.dispose().catch(() => {});
      record.context = record.sequence = null;
    }
  }

  // The last chat stays readable to its own next message, so the model does not
  // read it all again. Drop it when that chat is deleted or its text changes hands.
  forget(chat) {
    if (![...this.loaded.values()].some(record => record.kept && (!chat || record.kept.startsWith(chat + ':')))) return Promise.resolve();
    return this.enqueue(async () => {
      for (const record of this.loaded.values())
        if (record.kept && (!chat || record.kept.startsWith(chat + ':'))) await this.resetSession(record);
    });
  }

  async disposeRecord(record) {
    // First off the list: the status is read at any time, and a model that is
    // being freed can no longer be asked for its size.
    for (const [key, item] of this.loaded) if (item === record) this.loaded.delete(key);
    await record.context?.dispose().catch(() => {});
    await record.model.dispose().catch(() => {});
  }

  async testModel(id) {
    const entry = await this.resolve(id);
    return this.enqueue(async () => {
      const { LlamaChatSession } = await import('node-llama-cpp');
      const record = await this.ensureLoaded(entry);
      let session;
      try {
        if(record.sequence?.nextTokenIndex)await this.resetSession(record);
        const context = await this.createChatContext(record);
        session = new LlamaChatSession({ contextSequence: record.sequence ??= context.getSequence(),
          chatWrapper: record.chatWrapper??=chatFormat(record.model,await import('node-llama-cpp')) });
        const quick=record.model.fileInfo?.metadata?.general?.architecture==='qwen3';
        const reply = await session.prompt('Reply with one short greeting.'+(quick?' /no_think':''), {
          maxTokens: 128,
          budgets: {thoughtTokens: 0},
          temperature: 0.2,
          stopOnAbortSignal: true
        });
        if(!String(reply||'').trim())throw new LocalModelError('The model loaded but returned no visible greeting.');
        return {
          ok: true,
          id: entry.id,
          name: entry.name,
          reply: String(reply || '').trim().slice(0, 300),
          runtime: { backend: 'node-llama-cpp', gpu: (await this.getLlama()).gpu !== false, contextSize: context.contextSize }
        };
      } catch (error) {
        if (error instanceof LocalModelError) throw error;
        throw new LocalModelError('The model loaded but did not answer: ' + String(error?.message || error).slice(0, 240));
      } finally {
        await this.resetSession(record,session);
      }
    });
  }

  buildHistory(messages) {
    const history = [];
    for (const message of Array.isArray(messages) ? messages : []) {
      if (!message || typeof message.content !== 'string' || !message.content.trim()) continue;
      const text = message.content;
      const last = history[history.length - 1];
      if (message.role === 'user') {
        if (last && last.type === 'user') last.text += '\n\n' + text;
        else history.push({ type: 'user', text });
      } else if (message.role === 'assistant') {
        if (!history.length) continue;
        if (last && last.type === 'model') last.response.push(text);
        else history.push({ type: 'model', response: [text] });
      }
    }
    let lastUser = history.length - 1;
    while (lastUser >= 0 && history[lastUser].type !== 'user') lastUser--;
    if (lastUser < 0) throw new LocalModelError('Type a message first.');
    const prompt = history[lastUser].text;
    const prior = history.slice(0, lastUser);
    return { prior, prompt };
  }

  async streamChat({ id, messages, temperature, maxTokens, signal, onDelta, onUsage, responsePrefix, systemPrompt, toolClock, stockSetup, keep, tools, executeTool, onToolEnd, responseSchema, reviewing=false, thoughtTokens }) {
    const entry = await this.resolve(id);
    const { prior, prompt } = this.buildHistory(messages);
    return this.enqueue(async () => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const runtime=await import('node-llama-cpp');
      const {LlamaChatSession}=runtime;
      const record = await this.ensureLoaded(entry);
      const previousGeneration=record.generation;
      let session,setup,completed=false;
      try {
        const meter=generationMeter(record.generation={running:true,outputTokens:0,...(reviewing && {reviewing:true})});
        const measured=executeTool && ((...args)=>meter.duringTool(()=>executeTool(...args)));
        const functions=localFunctions(tools,measured,onToolEnd);
        const plain=!reviewing && !responseSchema && !responsePrefix;
        const cacheable=stockSetup && functions && plain && isMuse(record.model);
        const wrapper=record.chatWrapper??=chatFormat(record.model,runtime);
        // The time differs in every message. At the end of the newest one it
        // leaves all earlier text identical, which is then not read again.
        const asked=toolClock?prompt+'\n\n['+toolClock+']':prompt;
        const system=systemPrompt || "You are Jarvis, a helpful, concise desktop assistant running directly on the user's computer. Answer clearly and use Markdown when useful.";
        if(cacheable){
          const chatHistory=wrapper.generateInitialChatHistory({systemPrompt:system});
          const {contextText}=wrapper.generateContextState({chatHistory,availableFunctions:functions});
          setup=contextText.tokenize(record.model.tokenizer);
        }
        const same=keep && plain && record.kept===keep;
        if(record.sequence?.nextTokenIndex && !same)await this.resetSession(record,undefined,setup);
        record.kept=null;
        const context = await this.createChatContext(record);
        const sequence=record.sequence??=context.getSequence();
        const readBefore=sequence.tokenMeter?.usedInputTokens;
        if(cacheable && !same)record.generation.reusedTokens=sequence.nextTokenIndex;
        session = new LlamaChatSession({
          chatWrapper:wrapper,contextSequence:sequence,systemPrompt:system
        });
        if (prior.length) session.setChatHistory([...session.getChatHistory(), ...prior]);
        const reply=replyStream(responsePrefix,meter,onDelta);
        const own=reviewing || responseSchema ? {} : sampling((await this.settings.get(id)).answer);
        const {responseText,stopReason} = await session.promptWithMeta(asked, {
          responsePrefix,
          onToken: reply.onToken,
          ...(responseSchema && {grammar:await this.runtime.createGrammarForJsonSchema(responseSchema)}),
          functions,
          // Hidden thinking counts towards maxTokens. Simple jobs can cap it.
          ...(Number.isInteger(thoughtTokens) && {budgets:{thoughtTokens}}),
          maxTokens: Math.max(1, Math.min(Number(maxTokens) || 512, context.contextSize - 1, 32768)),
          temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.7,
          ...own,
          signal,
          stopOnAbortSignal: true,
          onTextChunk: reply.onTextChunk
        });
        const full=reply.finish(responseText);
        if(Number.isFinite(readBefore))record.generation.readTokens=sequence.tokenMeter.usedInputTokens-readBefore;
        if (!reviewing && !signal?.aborted) {
          const shortened=shortenedHistory(session.getLastEvaluationContextWindow(),prior,asked);
          if (shortened) record.generation.shortened=true;
          if (stopReason==='maxTokens') record.generation.limited=true;
          onUsage?.({contextSize:record.contextSize,contextUsed:contextUsed(record),
            outputTokens:record.generation.outputTokens,shortened,limited:stopReason==='maxTokens'});
        }
        completed=!signal?.aborted && !record.generation.shortened;
        if(completed && keep && plain){
          session.dispose({disposeSequence:false});
          session=undefined;
          record.kept=keep;
        }
        return full;
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error;
        if (error instanceof LocalModelError) throw error;
        if (/compress chat history|context (?:size )?is too small/i.test(error?.message || '')) {
          throw new LocalModelError('The context of ' + record.contextSize.toLocaleString('en-US') + ' tokens is too short for this message and the instructions of Jarvis. Choose a longer one under Settings › Models, or use /ask for a short question.');
        }
        throw new LocalModelError('The local model stopped with an error: ' + String(error?.message || error).slice(0, 260));
      } finally {
        if (record.generation?.running) {
          record.generation.contextUsed=contextUsed(record);
          record.generation.running = false;
        }
        // The short internal review is not the user's measured reply.
        if (reviewing) record.generation=previousGeneration;
        if (!record.kept) await this.resetSession(record,session,completed?setup:undefined);
      }
    });
  }

  allowedDownloadHosts() {
    const extra = String(process.env.JARVIS_MODELS_DOWNLOAD_HOSTS || '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean);
    const base = ['huggingface.co', 'www.huggingface.co', 'hf.co', 'hf-mirror.com'];
    return new Set([...base, ...extra]);
  }

  validateDownloadUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) throw new LocalModelError('Enter a Hugging Face model file URL ending in .gguf.');
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new LocalModelError('That model URL is not valid.');
    }
    if (url.username || url.password) throw new LocalModelError('Model URLs must not contain a username or password.');
    const host = url.hostname.toLowerCase();
    const allowed = this.allowedDownloadHosts();
    const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local && allowed.has(host))) {
      throw new LocalModelError('Only https Hugging Face URLs can be downloaded.');
    }
    if (!allowed.has(host)) {
      throw new LocalModelError('Only Hugging Face model URLs can be downloaded directly (got ' + host + ').');
    }
    if (url.pathname.includes('..')) throw new LocalModelError('That model URL is not valid.');
    return url;
  }

  downloadFileName(url, requested) {
    let base = typeof requested === 'string' ? requested.trim() : '';
    if (!base) {
      try {
        base = decodeURIComponent(path.posix.basename(url.pathname));
      } catch {
        base = path.posix.basename(url.pathname);
      }
    }
    base = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim().slice(0, 140);
    if (!base) base = 'model.gguf';
    if (!/\.gguf$/i.test(base)) base += '.gguf';
    return base;
  }

  async download({ url: rawUrl, name, signal, expected, onProgress } = {}) {
    const url = this.validateDownloadUrl(rawUrl);
    const fileName = this.downloadFileName(url, name);
    await fs.mkdir(this.managedDir, { recursive: true });
    let target = path.join(this.managedDir, fileName);
    for (let n = 1; fsSync.existsSync(target) && n < 100; n++) {
      target = path.join(this.managedDir, fileName.replace(/\.gguf$/i, '-' + n + '.gguf'));
    }
    const partial = path.join(this.managedDir, '.' + path.basename(target) + '.' + crypto.randomUUID().slice(0, 8) + '.part');
    const maxBytes = Number(process.env.JARVIS_MODEL_MAX_BYTES) || DEFAULT_MAX_DOWNLOAD_BYTES;
    const id = crypto.randomUUID();
    this.downloads.set(id, { fileName: path.basename(target), startedAt: Date.now(), bytes: 0 });
    const timeout = AbortSignal.timeout(45 * 60 * 1000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      let response;
      try {
        response = await fetch(url.href, {
          headers: { 'User-Agent': 'Jarvis/1.0', Accept: 'application/octet-stream, */*' },
          redirect: 'follow',
          signal: combined
        });
      } catch (error) {
        throw new LocalModelError('Could not reach the download URL. Check your connection and try again.');
      }
      if (!response.ok) {
        throw new LocalModelError('The model download failed with HTTP ' + response.status + '. Make sure the link points directly to a .gguf file.');
      }
      const declared = Number(response.headers.get('content-length') || 0);
      if (declared && declared > maxBytes) {
        throw new LocalModelError('That model file is larger than the ' + formatBytes(maxBytes) + ' download limit.');
      }
      if (!response.body) throw new LocalModelError('The download returned no data.');
      const progress = this.downloads.get(id);
      let received = 0;
      const digest = expected && crypto.createHash('sha256');
      const counter = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          digest?.update(chunk);
          onProgress?.(received);
          if (progress) progress.bytes = received;
          if (received > maxBytes || (expected && received > expected.size)) {
            callback(new LocalModelError('That model file is larger than the ' + formatBytes(maxBytes) + ' download limit.'));
            return;
          }
          callback(null, chunk);
        }
      });
      try {
        await pipeline(Readable.fromWeb(response.body), counter, fsSync.createWriteStream(partial, { mode: 0o600 }), {
          signal: combined
        });
      } catch (error) {
        if (error instanceof LocalModelError) throw error;
        throw new LocalModelError(
          combined.aborted ? 'The model download was stopped.' : 'The model download was interrupted before it finished.'
        );
      }
      if (expected && (received !== expected.size || digest.digest('hex') !== expected.sha256)) {
        throw new LocalModelError('Model verification failed. The incomplete or unexpected download was discarded.');
      }
      combined.throwIfAborted();
      // Publish atomically without replacing a file created by another download.
      await fs.link(partial,target);
      await fs.unlink(partial);
      this.cache = null;
      const entry = await this.describe(target, this.managedDir);
      return { ...this.publicModel(entry), downloaded: true, bytes: entry.size };
    } catch (error) {
      await fs.rm(partial, { force: true }).catch(() => {});
      throw error;
    } finally {
      this.downloads.delete(id);
    }
  }

  async remove(id) {
    const entry = await this.resolve(id, {refresh:true});
    if (!entry.managed) {
      throw new LocalModelError('Only models downloaded by Jarvis can be deleted here. Delete other files from their folder.', {
        status: 400
      });
    }
    const loaded = this.loaded.get(entry.id);
    if (loaded) {
      await this.disposeRecord(loaded);
    }
    if (this.loadState.id === entry.id) this.loadState = { phase: 'idle' };
    await fs.rm(entry.path, { force: true });
    await this.settings.forget(entry.id);
    this.cache = null;
    return { ok: true, id: entry.id };
  }

  async dispose() {
    this.monitor.stop();
    await Promise.all([this.busy, this.estimates]);
    this.runtime = null;
    this.header = null;
    for (const loaded of [...this.loaded.values()]) await this.disposeRecord(loaded);
    if (this.llamaPromise) {
      try {
        const llama = await this.llamaPromise.catch(() => null);
        if (llama && typeof llama.dispose === 'function') await llama.dispose();
      } catch {
        // Runtime already stopped.
      }
      this.llamaPromise = null;
    }
  }
}
