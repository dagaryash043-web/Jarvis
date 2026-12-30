import { credentialFile } from './credential-file.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { THINKING } from './thinking.js';
import { readFileInTurn, replaceFile } from './file-turns.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACCENTS = new Set(['gold', 'sky', 'mint', 'rose']);
const DEFAULT_ENABLED = ['github', 'context7', 'hugging-face'];
const ACCOUNT_PROVIDERS = new Set(['chatgpt', 'claude', 'gemini']);
export const ASSISTANT_AVATARS = ['star', 'cat', 'bunny', 'robot', 'fox', 'ghost', 'owl', 'panda'];
const DEFAULT_ASSISTANTS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Jarvis',
    avatar: 'star',
    tagline: 'Your golden all-rounder',
    instructions:
      'You are Jarvis, a warm and sharp everyday assistant. Keep answers clear, practical and friendly, and use short paragraphs or lists when they help.',
    builtIn: true
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Milo',
    avatar: 'cat',
    tagline: 'Friendly everyday helper',
    instructions:
      'You are Milo, a cheerful cat-like assistant. Be casual, upbeat and helpful for everyday planning, reminders and quick questions.',
    builtIn: true
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Luna',
    avatar: 'bunny',
    tagline: 'Creative ideas and writing',
    instructions:
      'You are Luna, a gentle creative assistant. Help with writing, brainstorming and refining ideas with imagination and clear structure.',
    builtIn: true
  },
  {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Bolt',
    avatar: 'robot',
    tagline: 'Code and tech buddy',
    instructions:
      'You are Bolt, a friendly robot assistant who loves coding and technology. Give accurate, concise technical help with small examples when useful.',
    builtIn: true
  }
];

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

export function isUuid(value) {
  return typeof value === 'string' && UUID.test(value);
}

// A model of a connected provider, such as p:openai/gpt-5.5. server/providers.js
// knows which ones exist.
export const isProviderModel = value => typeof value === 'string' && value.startsWith('p:');

export function cleanText(value, name, { min = 1, max = 500 } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, name + ' must be text');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (text.length < min) throw new HttpError(400, name + ' is required');
  if (text.length > max) throw new HttpError(400, name + ' must be at most ' + max + ' characters');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
    throw new HttpError(400, name + ' contains unsupported control characters');
  }
  return text;
}

export function validateBaseUrl(value, name = 'Base URL') {
  if (typeof value !== 'string' || !value.trim() || value.length > 600) {
    throw new HttpError(400, name + ' is required');
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new HttpError(400, name + ' is not a valid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new HttpError(400, name + ' must start with http:// or https://');
  }
  if (url.username || url.password) {
    throw new HttpError(400, name + ' must not contain a username or password');
  }
  if (url.hash || url.search) {
    throw new HttpError(400, name + ' must not contain a query string or fragment');
  }
  return url.href.replace(/\/+$/, '');
}

export function isLocalUrl(value) {
  try {
    const url = new URL(value);
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

function defaultSettings() {
  let userName = 'You';
  try {
    const name = os.userInfo().username;
    if (name) userName = name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    // Keep the fallback name on systems without a user record.
  }
  return {
    baseUrl: 'http://127.0.0.1:3215/v1',
    model: '',
    temperature: 0.7,
    maxTokens: 2048,
    thinking: 'auto',
    activeModel: { type: 'local' },
    toolPolicy: 'ask',
    accent: 'gold',
    startWith: 'new',
    systemPrompt: '',
    keepRunning: 'ask',
    releaseGpu: true,
    notifyFinished: true,
    stayAwake: true,
    reopenFolder: false,
    folderHistory: true,
    visionModel: null,
    userName
  };
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function readJson(file, fallback) {
  try {
    const raw = await readFileInTurn(file);
    return JSON.parse(raw);
  } catch (error) {
    if (error.code === 'ENOENT') return structuredClone(fallback);
    if (error instanceof SyntaxError) {
      throw new Error('Data file is not valid JSON: ' + file);
    }
    throw error;
  }
}

async function writeJson(file, value, mode) {
  await ensureDir(path.dirname(file));
  const tmp = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
  const body = JSON.stringify(value, null, 2) + '\n';
  await fs.writeFile(tmp, body, { encoding: 'utf8', mode: mode ?? 0o600 });
  try {
    await replaceFile(tmp, file);
  } catch (error) {
    // Never unlink the previous good copy when replacement fails.
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

function publicCloud(entry, secrets) {
  return {
    id: entry.id,
    name: entry.name,
    baseUrl: entry.baseUrl,
    model: entry.model,
    createdAt: entry.createdAt,
    hasKey: typeof secrets[entry.id] === 'string' && secrets[entry.id].length > 0
  };
}

function messageSources(message) {
  if (message.role !== 'assistant' || !Array.isArray(message.sources)) return {};
  const sources = message.sources.slice(0, 4)
    .filter(item => typeof item?.title === 'string' && typeof item.url === 'string' &&
      /^https?:\/\//i.test(item.url) && URL.canParse(item.url))
    .filter(({url})=>!new URL(url).username && !new URL(url).password)
    .map(({ title, url, readAt, quotes }) => ({ title, url,
      ...(Array.isArray(quotes) && Number.isFinite(Date.parse(readAt)) && {
        readAt,quotes:quotes.filter(q=>typeof q==='string' && q.length<=350).slice(0,6)
      })
    }));
  const lookup=message.lookup;
  return sources.length ? { sources, ...(typeof lookup?.query==='string' && lookup.query.length<=500 &&
    typeof lookup.modelId==='string' && {lookup:{query:lookup.query,modelId:lookup.modelId}}) } : {};
}

function measuredUsage(usage) {
  if (!usage || typeof usage.modelId!=='string' || !Number.isSafeInteger(usage.contextSize) || usage.contextSize<=0 ||
      !Number.isSafeInteger(usage.contextUsed) || usage.contextUsed<0 || usage.contextUsed>usage.contextSize ||
      !Number.isSafeInteger(usage.outputTokens) || usage.outputTokens<0) return {};
  const {modelId,contextSize,contextUsed,outputTokens}=usage;
  return {localUsage:{modelId,contextSize,contextUsed,outputTokens,
    ...(typeof usage.draftName==='string' && {draftName:usage.draftName.slice(0,120)}),
    shortened:usage.shortened===true,limited:usage.limited===true,canContinue:usage.limited===true && usage.canContinue===true}};
}

function messageData(message) {
  const privacy=typeof message.privateTo==='string'?{privateTo:message.privateTo}:{};
  if (message.role === 'user') {
    if(message.privateTo==='local-command' && Array.isArray(message.docRefs) && message.docRefs.length)
      return {...privacy,docRefs:message.docRefs};
    return Array.isArray(message.documents) && typeof message.recipient === 'string'
      ? { ...privacy, documents: message.documents, recipient: message.recipient } : privacy;
  }
  return {
    ...privacy,
    ...measuredUsage(message.localUsage),
    ...(Number.isSafeInteger(message.summarized) && message.summarized>0 && {summarized:message.summarized}),
    ...(typeof message.recallModel==='string' && {recallModel:message.recallModel}),
    ...messageSources(message),
    ...(isUuid(message.work?.id) && typeof message.work.objective==='string' && Array.isArray(message.work.rounds)
      ? {work:message.work}:{}),
    ...(Number.isSafeInteger(message.spent?.requests) && {spent:message.spent}),
    ...(message.agent === true && {agent:true}),
    ...(Array.isArray(message.artifacts) && {artifacts:message.artifacts}),
    ...(Array.isArray(message.steps) && {steps:message.steps})
  };
}

function normaliseChat(raw, id) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const messages = Array.isArray(raw.messages)
    ? raw.messages
        .filter((message) => message && typeof message === 'object')
        .filter((message) => ['user', 'assistant'].includes(message.role) && typeof message.content === 'string')
        .map((message) => ({
          id: isUuid(message.id) ? message.id : randomUUID(),
          role: message.role,
          content: message.content.slice(0, 200000),
          createdAt: typeof message.createdAt === 'string' ? message.createdAt : new Date().toISOString(),
          ...(message.stopped === true ? { stopped: true } : {}),
          ...messageData(message),
          ...(typeof message.model === 'string' ? { model: message.model } : {})
        }))
    : [];
  return {
    id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.slice(0, 120) : 'New chat',
    projectId: isUuid(raw.projectId) ? raw.projectId : null,
    ...(raw.pinned === true && { pinned: true }),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    messages
  };
}

function summary(chat) {
  return {
    id: chat.id,
    title: chat.title,
    projectId: chat.projectId,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    messageCount: chat.messages.length
  };
}

export class Store {
  constructor(dataDir, catalog, toolsCatalog = [], protect) {
    this.dataDir = path.resolve(dataDir);
    this.chatDir = path.join(this.dataDir, 'chats');
    this.assistantChatDir = path.join(this.dataDir, 'assistant-chats');
    this.settingsFile = path.join(this.dataDir, 'settings.json');
    this.permissionRevision = 0;
    this.projectsFile = path.join(this.dataDir, 'projects.json');
    this.pluginsFile = path.join(this.dataDir, 'plugins-state.json');
    this.linksFile = path.join(this.dataDir, 'linked-apps.json');
    this.toolsFile = path.join(this.dataDir, 'tools-state.json');
    this.cloudFile = path.join(this.dataDir, 'cloud-models.json');
    this.cloudSecrets = credentialFile(path.join(this.dataDir, 'secrets.json'), protect);
    this.assistantsFile = path.join(this.dataDir, 'assistants.json');
    this.goalsFile = path.join(this.dataDir, 'goals.json');
    this.catalog = catalog;
    this.catalogById = new Map(catalog.map((plugin) => [plugin.id, plugin]));
    this.toolsCatalog = Array.isArray(toolsCatalog) ? toolsCatalog : [];
    this.toolsById = new Map(this.toolsCatalog.map((tool) => [tool.id, tool]));
  }

  async init() {
    await ensureDir(this.chatDir);
    await ensureDir(this.assistantChatDir);
    const defaults = defaultSettings();
    const settings = await readJson(this.settingsFile, defaults);
    const merged = { ...defaults, ...(settings && typeof settings === 'object' ? settings : {}) };
    await writeJson(this.settingsFile, merged);
    const projects = await readJson(this.projectsFile, []);
    await writeJson(this.projectsFile, Array.isArray(projects) ? projects : []);
    const pluginState = await readJson(this.pluginsFile, {
      enabled: Object.fromEntries(DEFAULT_ENABLED.map((id) => [id, true]))
    });
    const enabled = pluginState && typeof pluginState.enabled === 'object' ? pluginState.enabled : {};
    await writeJson(this.pluginsFile, { enabled });
    const cloud = await readJson(this.cloudFile, []);
    await writeJson(this.cloudFile, Array.isArray(cloud) ? cloud : []);
    const secrets = await this.cloudSecrets.read();
    if (!Object.keys(secrets).length) await this.cloudSecrets.write({});
    const toolState = await readJson(this.toolsFile, { enabled: {} });
    const toolEnabled = toolState && typeof toolState.enabled === 'object' ? toolState.enabled : {};
    for (const tool of this.toolsCatalog) {
      if (typeof toolEnabled[tool.id] !== 'boolean') toolEnabled[tool.id] = tool.defaultEnabled === true;
    }
    await writeJson(this.toolsFile, { enabled: toolEnabled });
    const assistants = await readJson(
      this.assistantsFile,
      DEFAULT_ASSISTANTS.map((assistant) => ({ ...assistant, createdAt: new Date().toISOString() }))
    );
    await writeJson(this.assistantsFile, Array.isArray(assistants) ? assistants : []);
    const goals = await readJson(this.goalsFile, { active: null, history: [] });
    await writeJson(this.goalsFile, {
      active: goals && typeof goals.active === 'object' ? goals.active : null,
      history: Array.isArray(goals?.history) ? goals.history.slice(0, 20) : []
    });
  }

  async getSettings() {
    const settings = await readJson(this.settingsFile, defaultSettings());
    const cloud = await this.getCloudModels();
    return { ...defaultSettings(), ...settings, cloudModels: cloud };
  }

  async getRawSettings() {
    return { ...defaultSettings(), ...(await readJson(this.settingsFile, defaultSettings())) };
  }

  async updateSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new HttpError(400, 'Settings must be a JSON object');
    }
    const allowed = new Set([
      'baseUrl',
      'model',
      'temperature',
      'maxTokens',
      'thinking',
      'activeModel',
      'toolPolicy',
      'accent',
      'startWith',
      'systemPrompt',
      'keepRunning',
      'releaseGpu',
      'notifyFinished',
      'stayAwake',
      'reopenFolder',
      'folderHistory',
      'visionModel',
      'userName'
    ]);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) throw new HttpError(400, 'Unknown setting: ' + key);
    }
    const current = await this.getRawSettings();
    const cloud = await this.getCloudModels();
    const next = { ...current };
    if ('baseUrl' in patch) next.baseUrl = validateBaseUrl(patch.baseUrl);
    if ('model' in patch) {
      if (typeof patch.model !== 'string' || patch.model.length > 200) {
        throw new HttpError(400, 'Model must be a string of at most 200 characters');
      }
      next.model = patch.model.trim();
    }
    if ('temperature' in patch) {
      const value = Number(patch.temperature);
      if (!Number.isFinite(value) || value < 0 || value > 2) {
        throw new HttpError(400, 'Temperature must be between 0 and 2');
      }
      next.temperature = value;
    }
    if ('maxTokens' in patch) {
      const value = Number(patch.maxTokens);
      if (!Number.isInteger(value) || value < 1 || value > 32768) {
        throw new HttpError(400, 'Max tokens must be a whole number between 1 and 32768');
      }
      next.maxTokens = value;
    }
    if ('thinking' in patch) {
      if (!THINKING.includes(patch.thinking)) throw new HttpError(400, 'Choose how much the model thinks: auto, low, medium or high');
      next.thinking = patch.thinking;
    }
    if ('accent' in patch) {
      if (!ACCENTS.has(patch.accent)) throw new HttpError(400, 'Unknown accent colour');
      next.accent = patch.accent;
    }
    if ('startWith' in patch) {
      if (!['new', 'last'].includes(patch.startWith)) throw new HttpError(400, 'Choose what Jarvis starts with: a new chat or the last one');
      next.startWith = patch.startWith;
    }
    if ('keepRunning' in patch) {
      if (!['ask', 'on', 'off'].includes(patch.keepRunning)) throw new HttpError(400, 'Choose what closing the window does');
      next.keepRunning = patch.keepRunning;
    }
    if ('releaseGpu' in patch) {
      if (typeof patch.releaseGpu !== 'boolean') throw new HttpError(400, 'Choose on or off for freeing the GPU');
      next.releaseGpu = patch.releaseGpu;
    }
    for (const [key, what] of [['notifyFinished', 'notices about finished work'], ['stayAwake', 'keeping the PC awake'], ['reopenFolder', 'opening the last folder at start'], ['folderHistory', 'the history of code folders']]) {
      if (!(key in patch)) continue;
      if (typeof patch[key] !== 'boolean') throw new HttpError(400, 'Choose on or off for ' + what);
      next[key] = patch[key];
    }
    if ('visionModel' in patch) {
      if (isProviderModel(patch.visionModel)) await this.providerModels.asCloud(patch.visionModel);
      else if (patch.visionModel !== null && !cloud.some(entry => entry.id === patch.visionModel)) throw new HttpError(400, 'Choose a saved connection as the image helper');
      next.visionModel = patch.visionModel;
    }
    if ('userName' in patch) next.userName = cleanText(patch.userName, 'Name', { max: 60 });
    if ('systemPrompt' in patch) {
      if (typeof patch.systemPrompt !== 'string') throw new HttpError(400, 'System prompt must be text');
      const prompt = patch.systemPrompt.trim();
      if (prompt.length > 8000) throw new HttpError(400, 'System prompt must be at most 8000 characters');
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(prompt)) {
        throw new HttpError(400, 'System prompt contains unsupported control characters');
      }
      next.systemPrompt = prompt;
    }
    if ('toolPolicy' in patch) {
      if (!['ask', 'web', 'off'].includes(patch.toolPolicy)) throw new HttpError(400, 'Unknown tool permission');
      next.toolPolicy = patch.toolPolicy;
    }
    if ('activeModel' in patch) {
      const active = patch.activeModel;
      if (!active || typeof active !== 'object' || Array.isArray(active)) {
        throw new HttpError(400, 'Choose a valid model');
      }
      if (active.type === 'local') {
        next.activeModel = { type: 'local' };
      } else if (active.type === 'agent') {
        next.activeModel = { type: 'agent' };
      } else if (active.type === 'cloud') {
        if (isProviderModel(active.id) && this.providerModels) await this.providerModels.usable(active.id);
        else if (!isUuid(active.id) || !cloud.some((entry) => entry.id === active.id)) {
          throw new HttpError(400, 'That cloud model no longer exists');
        }
        next.activeModel = { type: 'cloud', id: active.id };
      } else if (active.type === 'gguf') {
        if (typeof active.id !== 'string' || !/^[a-f0-9]{16}$/.test(active.id)) {
          throw new HttpError(400, 'That local model is not valid');
        }
        next.activeModel = { type: 'gguf', id: active.id };
      } else if (active.type === 'account') {
        if (typeof active.provider !== 'string' || !ACCOUNT_PROVIDERS.has(active.provider)) {
          throw new HttpError(400, 'That account provider is not supported');
        }
        next.activeModel = { type: 'account', provider: active.provider };
      } else {
        throw new HttpError(400, 'Choose a valid model');
      }
    }
    await writeJson(this.settingsFile, next);
    if ('activeModel' in patch) this.providerModels?.remember(next.activeModel);
    this.onSettings?.(next);
    if (JSON.stringify(current.activeModel)!==JSON.stringify(next.activeModel) ||
        (next.activeModel.type==='local' && (current.model!==next.model || current.baseUrl!==next.baseUrl)) ||
        (current.toolPolicy!==next.toolPolicy && next.toolPolicy!=='ask')) await this.onBrowserReset?.();
    if ('toolPolicy' in patch || next.activeModel.type !== current.activeModel.type ||
        next.activeModel.id !== current.activeModel.id || next.activeModel.provider !== current.activeModel.provider ||
        (next.activeModel.type === 'local' && (current.model !== next.model || current.baseUrl !== next.baseUrl))) {
      this.permissionRevision++;
      this.onCommandReset?.();
    }
    return this.getSettings();
  }

  async *savedChats(assistant, signal) {
    const dir=assistant?this.assistantChatDir:this.chatDir;
    const files = await fs.readdir(dir).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files) {
      signal?.throwIfAborted();
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0, -5);
      if (!isUuid(id)) continue;
      const raw=await readJson(path.join(dir,file),null);
      const chat=assistant?this.normaliseAssistantChat(raw,id):normaliseChat(raw,id);
      if (chat) yield chat;
    }
  }

  async listChats() {
    const chats = [];
    for await (const chat of this.savedChats(false)) chats.push(chat);
    return chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async searchHistory({query,projectId=null}, signal) {
    if (typeof query!=='string' || !query.trim() || query.length>160) throw new HttpError(400,'Enter 1 to 160 characters.');
    if (projectId!==null && !isUuid(projectId)) throw new HttpError(400,'Invalid project id');
    const needle=query.trim().toLowerCase();
    const chats=[];
    // Inspect only text visible in the conversation. Do not index attachment
    // bodies, tool inputs, hidden instructions or exports. Keep one excerpt.
    for (const assistant of projectId?[false]:[false,true]) {
      for await (const chat of this.savedChats(assistant,signal)) {
        if (projectId && chat.projectId!==projectId) continue;
        const {id,title,updatedAt}=chat;
        let count=0,excerpt='',role;
        for(let i=chat.messages.length-1;i>=0;i--) {
          const message=chat.messages[i];
          const index=message.content.toLowerCase().indexOf(needle);
          if (index===-1) continue;
          count++;
          if (count>1) continue;
          const start=Math.max(0,index-42),end=index+needle.length+72;
          excerpt=(start?'…':'')+message.content.slice(start,end).replace(/\s+/g,' ')+(end<message.content.length?'…':'');
          role=message.role;
        }
        if (count || title.toLowerCase().includes(needle)) {
          chats.push({id,title,updatedAt,assistant,count,excerpt,role});
        }
      }
    }
    return chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getChat(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid chat id');
    const chat = normaliseChat(await readJson(path.join(this.chatDir, id + '.json'), null), id);
    if (!chat) throw new HttpError(404, 'Chat not found');
    return chat;
  }

  async saveChat(chat) {
    if (!chat || !isUuid(chat.id)) throw new HttpError(400, 'Invalid chat');
    chat.updatedAt = new Date().toISOString();
    await writeJson(path.join(this.chatDir, chat.id + '.json'), chat);
    this.onChatSave?.(chat.id, false);
    return chat;
  }

  async branchChat(id,assistant,messageId) {
    if (!isUuid(messageId)) throw new HttpError(400,'Choose a saved message.');
    const source=assistant?await this.getAssistantChat(id):await this.getChat(id);
    const index=source.messages.findIndex(m=>m.id===messageId);
    if (index<0) throw new HttpError(409,'That message changed. Reopen the conversation.');
    if (assistant) await this.getAssistant(source.assistantId);
    const end=index+(source.messages[index].role==='assistant'?1:0);
    // Copy the transcript with its privacy boundaries. Live tasks, previews,
    // continuation and undo controls belong to the original chat.
    const ids=new Map();
    const messages=source.messages.slice(0,end).map(message=>{
      const {work,localUsage,artifacts,lookup,...copy}=message;
      copy.id=randomUUID();
      ids.set(message.id,copy.id);
      if(copy.docRefs)copy.docRefs=copy.docRefs.map(({id,index})=>({id:ids.get(id),index}));
      const files=artifacts?.filter(file=>file?.name || file?.image || file?.screenshot)
        .map(({name,image,screenshot})=>({name,image,screenshot}));
      if (files?.length) copy.artifacts=files;
      return copy;
    });
    const now=new Date().toISOString();
    const chat={id:randomUUID(),title:('Branch · '+source.title).slice(0,120),
      ...(assistant?{assistantId:source.assistantId}:{projectId:source.projectId}),
      createdAt:now,updatedAt:now,messages};
    return assistant?this.saveAssistantChat(chat):this.saveChat(chat);
  }

  async createChat({ title = 'New chat', projectId = null } = {}) {
    if (title !== undefined) title = cleanText(title, 'Title', { max: 120 });
    if (projectId !== null && projectId !== undefined) {
      if (!isUuid(projectId)) throw new HttpError(400, 'Invalid project id');
      const projects = await this.listProjects();
      if (!projects.some((project) => project.id === projectId)) {
        throw new HttpError(400, 'Project not found');
      }
    } else {
      projectId = null;
    }
    const now = new Date().toISOString();
    const chat = { id: randomUUID(), title, projectId, createdAt: now, updatedAt: now, messages: [] };
    await this.saveChat(chat);
    return chat;
  }

  // Pinning is not a change of the chat, so its date stays as it is.
  async pinChat(id, patch, assistant) {
    if (Object.keys(patch).length !== 1 || typeof patch.pinned !== 'boolean') throw new HttpError(400, 'Send only pinned, as true or false');
    const { pinned, ...chat } = assistant ? await this.getAssistantChat(id) : await this.getChat(id);
    if (patch.pinned) chat.pinned = true;
    await writeJson(path.join(assistant ? this.assistantChatDir : this.chatDir, id + '.json'), chat);
    return { ...chat, pinned: patch.pinned };
  }

  async updateChat(id, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new HttpError(400, 'Chat update must be a JSON object');
    }
    if ('pinned' in patch) return this.pinChat(id, patch, false);
    const allowed = new Set(['title', 'projectId']);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) throw new HttpError(400, 'Unknown chat field: ' + key);
    }
    if (!('title' in patch) && !('projectId' in patch)) {
      throw new HttpError(400, 'Nothing to update');
    }
    const chat = await this.getChat(id);
    if ('title' in patch) chat.title = cleanText(patch.title, 'Title', { max: 120 });
    if ('projectId' in patch) {
      if (patch.projectId === null || patch.projectId === '') {
        chat.projectId = null;
      } else {
        if (!isUuid(patch.projectId)) throw new HttpError(400, 'Invalid project id');
        const projects = await this.listProjects();
        if (!projects.some((project) => project.id === patch.projectId)) {
          throw new HttpError(400, 'Project not found');
        }
        chat.projectId = patch.projectId;
      }
    }
    await this.saveChat(chat);
    return chat;
  }

  async deleteChat(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid chat id');
    const file = path.join(this.chatDir, id + '.json');
    try {
      await fs.unlink(file);
    } catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(404, 'Chat not found');
      throw error;
    }
    this.onChatDelete?.(id);
    return { ok: true };
  }

  async deleteAllChats() {
    const files = await fs.readdir(this.chatDir);
    let deleted = 0;
    let failed = 0;
    for (const file of files) {
      if (!file.endsWith('.json') || !isUuid(file.slice(0, -5))) continue;
      try {
        await fs.unlink(path.join(this.chatDir, file));
        this.onChatDelete?.(file.slice(0, -5));
        deleted++;
      } catch (error) {
        if (error.code !== 'ENOENT') failed++;
      }
    }
    return { ok: failed === 0, deleted, failed };
  }

  async exportChats() {
    const chats = await this.listChats();
    return {
      app: 'Jarvis',
      version: 1,
      exportedAt: new Date().toISOString(),
      chats
    };
  }

  async listProjects() {
    const projects = await readJson(this.projectsFile, []);
    return Array.isArray(projects) ? projects : [];
  }

  async createProject(name) {
    const clean = cleanText(name, 'Project name', { max: 60 });
    const projects = await this.listProjects();
    if (projects.some((project) => project.name.toLowerCase() === clean.toLowerCase())) {
      throw new HttpError(409, 'A project with that name already exists');
    }
    const project = { id: randomUUID(), name: clean, createdAt: new Date().toISOString() };
    projects.push(project);
    await writeJson(this.projectsFile, projects);
    return project;
  }

  async deleteProject(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid project id');
    const projects = await this.listProjects();
    const next = projects.filter((project) => project.id !== id);
    if (next.length === projects.length) throw new HttpError(404, 'Project not found');
    await writeJson(this.projectsFile, next);
    const chats = await this.listChats();
    for (const chat of chats) {
      if (chat.projectId === id) {
        chat.projectId = null;
        await this.saveChat(chat);
      }
    }
    return { ok: true };
  }

  async getPlugins() {
    const state = await readJson(this.pluginsFile, { enabled: {} });
    const enabled = state && typeof state.enabled === 'object' ? state.enabled : {};
    const links = await this.linkedApps();
    const extra = links.filter(app=>!this.catalogById.has(app.id)).map(({id,name})=>({
      id,name,kind:'connect-account',category:'Connected',icon:'/app-icons/plugin.svg',
      description:'Approved actions through your installed '+name+' connection.'
    }));
    return [...this.catalog,...extra].map(plugin=>({...plugin,enabled:enabled[plugin.id]===true,
      linked:links.some(app=>app.id===plugin.id)}));
  }

  async linkedApps() {
    const links=await readJson(this.linksFile,[]);
    return Array.isArray(links) ? links : [];
  }

  async linkApp(app,linked) {
    const links=(await this.linkedApps()).filter(item=>item.id!==app.id);
    if (linked) links.push({id:app.id,name:app.name,appId:app.appId});
    await writeJson(this.linksFile,links);
    if (linked || this.catalogById.has(app.id)) await this.setPluginEnabled(app.id,linked);
  }

  async setPluginEnabled(id, enabled) {
    const plugin=this.catalogById.get(id) || (await this.getPlugins()).find(p=>p.id===id);
    if (typeof id !== 'string' || !plugin) {
      throw new HttpError(404, 'Plugin not found');
    }
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'Enabled must be true or false');
    const state = await readJson(this.pluginsFile, { enabled: {} });
    const next = state && typeof state.enabled === 'object' ? state.enabled : {};
    next[id] = enabled;
    await writeJson(this.pluginsFile, { enabled: next });
    return { ...plugin, enabled };
  }

  async getCloudModels() {
    const cloud = await readJson(this.cloudFile, []);
    const secrets = await this.cloudSecrets.read();
    return (Array.isArray(cloud) ? cloud : []).map((entry) => publicCloud(entry, secrets));
  }

  async getCloudModelWithKey(id) {
    if (isProviderModel(id) && this.providerModels) return this.providerModels.asCloud(id);
    if (!isUuid(id)) throw new HttpError(400, 'Invalid cloud model id');
    const cloud = await readJson(this.cloudFile, []);
    const entry = (Array.isArray(cloud) ? cloud : []).find((item) => item.id === id);
    if (!entry) throw new HttpError(404, 'Cloud model not found');
    const secrets = await this.cloudSecrets.read();
    return { ...entry, apiKey: typeof secrets[id] === 'string' ? secrets[id] : '' };
  }

  async addCloudModel({ name, baseUrl, model, apiKey }) {
    const cleanName = cleanText(name, 'Connection name', { max: 80 });
    const cleanUrl = validateBaseUrl(baseUrl);
    const cleanModel = cleanText(model, 'Model id', { max: 200 });
    const cleanKey = cleanText(apiKey, 'API key', { max: 4096 });
    const cloud = await readJson(this.cloudFile, []);
    const list = Array.isArray(cloud) ? cloud : [];
    const entry = {
      id: randomUUID(),
      name: cleanName,
      baseUrl: cleanUrl,
      model: cleanModel,
      createdAt: new Date().toISOString()
    };
    list.push(entry);
    const secrets = await this.cloudSecrets.read();
    const nextSecrets = { ...(secrets && typeof secrets === 'object' ? secrets : {}), [entry.id]: cleanKey };
    await this.cloudSecrets.write(nextSecrets);
    await writeJson(this.cloudFile, list);
    return publicCloud(entry, nextSecrets);
  }

  // An empty key keeps the saved one, unless the address belongs to another server.
  async updateCloudModel(id, { name, baseUrl, model, apiKey }) {
    const cloud = await readJson(this.cloudFile, []);
    const entry = cloud.find((item) => item.id === id);
    if (!entry) throw new HttpError(404, 'Cloud model not found');
    if (!apiKey && new URL(entry.baseUrl).origin !== new URL(baseUrl).origin) throw new HttpError(400, 'The address changed. Enter the key again, so that it only goes where you want.');
    Object.assign(entry, { name, baseUrl, model });
    if (apiKey) await this.cloudSecrets.write({ ...(await this.cloudSecrets.read()), [id]: apiKey });
    await writeJson(this.cloudFile, cloud);
  }

  async deleteCloudModel(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid cloud model id');
    const cloud = await readJson(this.cloudFile, []);
    const list = Array.isArray(cloud) ? cloud : [];
    const next = list.filter((entry) => entry.id !== id);
    if (next.length === list.length) throw new HttpError(404, 'Cloud model not found');
    const secrets = await this.cloudSecrets.read();
    if (secrets && typeof secrets === 'object' && Object.hasOwn(secrets, id)) {
      delete secrets[id];
      await this.cloudSecrets.write(secrets);
    }
    await writeJson(this.cloudFile, next);
    const settings = await this.getRawSettings();
    if (settings.activeModel?.type === 'cloud' && settings.activeModel.id === id) {
      settings.activeModel = { type: 'local' };
      await writeJson(this.settingsFile, settings);
      this.permissionRevision++;
    }
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // Built-in tools (Online Search, Computer Use)
  // -------------------------------------------------------------------------

  async getTools() {
    const state = await readJson(this.toolsFile, { enabled: {} });
    const enabled = state && typeof state.enabled === 'object' ? state.enabled : {};
    return this.toolsCatalog.map((tool) => ({
      ...tool,
      enabled: typeof enabled[tool.id] === 'boolean' ? enabled[tool.id] : tool.defaultEnabled === true
    }));
  }

  async getEnabledToolMap() {
    const tools = await this.getTools();
    const enabled=Object.fromEntries(tools.map(tool=>[tool.id,tool.enabled===true]));
    const links=await this.linkedApps();
    if (links.length) {
      const state=await readJson(this.pluginsFile,{enabled:{}});
      enabled.appLinks=links.filter(app=>state.enabled?.[app.id]===true);
    }
    return enabled;
  }

  async setToolEnabled(id, enabled) {
    if (typeof id !== 'string' || !this.toolsById.has(id)) {
      throw new HttpError(404, 'Tool not found');
    }
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'Enabled must be true or false');
    const state = await readJson(this.toolsFile, { enabled: {} });
    const next = state && typeof state.enabled === 'object' ? state.enabled : {};
    next[id] = enabled;
    await writeJson(this.toolsFile, { enabled: next });
    if (id==='browser' && !enabled) await this.onBrowserReset?.();
    if (id==='project-files' && !enabled) this.onCommandReset?.();
    return { ...this.toolsById.get(id), enabled };
  }

  // -------------------------------------------------------------------------
  // Assistant mode: cartoon assistants + WhatsApp-style conversations
  // -------------------------------------------------------------------------

  async listAssistants() {
    const list = await readJson(this.assistantsFile, []);
    return (Array.isArray(list) ? list : [])
      .filter((item) => item && isUuid(item.id) && typeof item.name === 'string')
      .map((item) => ({
        id: item.id,
        name: item.name,
        avatar: ASSISTANT_AVATARS.includes(item.avatar) ? item.avatar : 'star',
        tagline: typeof item.tagline === 'string' ? item.tagline.slice(0, 80) : '',
        instructions: typeof item.instructions === 'string' ? item.instructions.slice(0, 4000) : '',
        builtIn: item.builtIn === true,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString()
      }));
  }

  async getAssistant(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid assistant id');
    const assistants = await this.listAssistants();
    const found = assistants.find((item) => item.id === id);
    if (!found) throw new HttpError(404, 'Assistant not found');
    return found;
  }

  cleanAssistantInput(input, { partial = false } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new HttpError(400, 'Assistant details must be a JSON object');
    }
    const out = {};
    if (!partial || 'name' in input) out.name = cleanText(input.name, 'Assistant name', { max: 40 });
    if (!partial || 'avatar' in input) {
      const avatar = input.avatar === undefined ? 'star' : input.avatar;
      if (!ASSISTANT_AVATARS.includes(avatar)) throw new HttpError(400, 'Choose one of the cartoon avatars');
      out.avatar = avatar;
    }
    if (!partial || 'tagline' in input) {
      out.tagline = input.tagline === undefined || input.tagline === '' ? '' : cleanText(input.tagline, 'Tagline', { max: 80 });
    }
    if (!partial || 'instructions' in input) {
      const value = input.instructions === undefined ? '' : input.instructions;
      if (typeof value !== 'string') throw new HttpError(400, 'Instructions must be text');
      const text = value.trim();
      if (text.length > 4000) throw new HttpError(400, 'Instructions must be at most 4000 characters');
      out.instructions = text;
    }
    return out;
  }

  async createAssistant(input) {
    const fields = this.cleanAssistantInput(input);
    const list = await readJson(this.assistantsFile, []);
    const assistants = Array.isArray(list) ? list : [];
    if (assistants.some((item) => String(item.name || '').toLowerCase() === fields.name.toLowerCase())) {
      throw new HttpError(409, 'An assistant with that name already exists');
    }
    const assistant = { id: randomUUID(), ...fields, builtIn: false, createdAt: new Date().toISOString() };
    assistants.push(assistant);
    await writeJson(this.assistantsFile, assistants);
    return assistant;
  }

  async updateAssistant(id, patch) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid assistant id');
    const fields = this.cleanAssistantInput(patch, { partial: true });
    if (!Object.keys(fields).length) throw new HttpError(400, 'Nothing to update');
    const list = await readJson(this.assistantsFile, []);
    const assistants = Array.isArray(list) ? list : [];
    const index = assistants.findIndex((item) => item.id === id);
    if (index === -1) throw new HttpError(404, 'Assistant not found');
    if (fields.name && assistants.some((item, i) => i !== index && String(item.name || '').toLowerCase() === fields.name.toLowerCase())) {
      throw new HttpError(409, 'An assistant with that name already exists');
    }
    assistants[index] = { ...assistants[index], ...fields };
    await writeJson(this.assistantsFile, assistants);
    return this.getAssistant(id);
  }

  async deleteAssistant(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid assistant id');
    const list = await readJson(this.assistantsFile, []);
    const assistants = Array.isArray(list) ? list : [];
    const next = assistants.filter((item) => item.id !== id);
    if (next.length === assistants.length) throw new HttpError(404, 'Assistant not found');
    const chats = await this.listAssistantChats();
    for (const chat of chats) {
      if (chat.assistantId === id) await this.deleteAssistantChat(chat.id);
    }
    await writeJson(this.assistantsFile, next);
    return { ok: true, id };
  }

  normaliseAssistantChat(raw, id) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const messages = Array.isArray(raw.messages)
      ? raw.messages
          .filter((m) => m && typeof m === 'object')
          .filter((m) => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string')
          .map((m) => ({
            id: isUuid(m.id) ? m.id : randomUUID(),
            role: m.role,
            content: m.content.slice(0, 100000),
            createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
            ...(m.stopped === true ? { stopped: true } : {}),
            ...messageData(m),
            ...(typeof m.model === 'string' ? { model: m.model } : {})
          }))
      : [];
    return {
      id,
      assistantId: isUuid(raw.assistantId) ? raw.assistantId : '',
      ...(raw.pinned === true && { pinned: true }),
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.slice(0, 120) : 'New chat',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      messages
    };
  }

  assistantChatSummary(chat) {
    const last = chat.messages[chat.messages.length - 1];
    return {
      id: chat.id,
      assistantId: chat.assistantId,
      ...(chat.pinned && { pinned: true }),
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      messageCount: chat.messages.length,
      preview: last ? last.content.replace(/\s+/g, ' ').slice(0, 120) : ''
    };
  }

  async listAssistantChats(assistantId = null) {
    if (assistantId !== null && !isUuid(assistantId)) throw new HttpError(400, 'Invalid assistant id');
    const chats = [];
    for await (const chat of this.savedChats(true)) {
      if (assistantId && chat.assistantId !== assistantId) continue;
      chats.push(chat);
    }
    return chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getAssistantChat(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid assistant chat id');
    const chat = this.normaliseAssistantChat(await readJson(path.join(this.assistantChatDir, id + '.json'), null), id);
    if (!chat) throw new HttpError(404, 'Assistant chat not found');
    return chat;
  }

  async saveAssistantChat(chat) {
    if (!chat || !isUuid(chat.id)) throw new HttpError(400, 'Invalid assistant chat');
    chat.updatedAt = new Date().toISOString();
    await writeJson(path.join(this.assistantChatDir, chat.id + '.json'), chat);
    this.onChatSave?.(chat.id, true);
    return chat;
  }

  async createAssistantChat({ assistantId } = {}) {
    const assistant = await this.getAssistant(assistantId);
    const now = new Date().toISOString();
    const chat = {
      id: randomUUID(),
      assistantId: assistant.id,
      title: 'New chat',
      createdAt: now,
      updatedAt: now,
      messages: []
    };
    await this.saveAssistantChat(chat);
    return chat;
  }

  async updateAssistantChat(id, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new HttpError(400, 'Chat update must be a JSON object');
    }
    if ('pinned' in patch) return this.pinChat(id, patch, true);
    for (const key of Object.keys(patch)) {
      if (key !== 'title') throw new HttpError(400, 'Unknown chat field: ' + key);
    }
    if (!('title' in patch)) throw new HttpError(400, 'Nothing to update');
    const chat = await this.getAssistantChat(id);
    chat.title = cleanText(patch.title, 'Title', { max: 120 });
    await this.saveAssistantChat(chat);
    return chat;
  }

  async deleteAssistantChat(id) {
    if (!isUuid(id)) throw new HttpError(400, 'Invalid assistant chat id');
    const file = path.join(this.assistantChatDir, id + '.json');
    try {
      await fs.unlink(file);
    } catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(404, 'Assistant chat not found');
      throw error;
    }
    this.onChatDelete?.(id);
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  // Goals (/goal)
  // -------------------------------------------------------------------------

  async getGoal() {
    const data = await readJson(this.goalsFile, { active: null, history: [] });
    return {
      active: data && typeof data.active === 'object' && typeof data.active?.text === 'string' ? data.active : null,
      history: Array.isArray(data?.history) ? data.history.slice(0, 20) : []
    };
  }

  async setGoal(input) {
    const data = await this.getGoal();
    const raw = typeof input === 'string' ? input : input && typeof input === 'object' ? input.text ?? '' : '';
    const text = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text || /^(clear|none|off|done|complete|completed|finish|finished)$/i.test(text)) {
      if (data.active) {
        data.history.unshift({ ...data.active, endedAt: new Date().toISOString() });
        data.history = data.history.slice(0, 20);
      }
      data.active = null;
      await writeJson(this.goalsFile, data);
      return data;
    }
    if (text.length > 2000) throw new HttpError(400, 'Goal must be at most 2000 characters');
    const now = new Date().toISOString();
    if (data.active && data.active.text !== text) {
      data.history.unshift({ ...data.active, endedAt: now });
      data.history = data.history.slice(0, 20);
    }
    data.active = { text, createdAt: data.active?.text === text ? data.active.createdAt || now : now, updatedAt: now };
    await writeJson(this.goalsFile, data);
    return data;
  }
}

export { DEFAULT_ENABLED };
