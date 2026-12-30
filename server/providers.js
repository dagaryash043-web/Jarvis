import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { HttpError, cleanText, isLocalUrl, isUuid, validateBaseUrl } from './store.js';
import { assertPublicHttpUrl } from './search.js';
import { requestIsLocal } from './phone-access.js';
import { Catalog, MODEL_ID, safeApi } from './catalog.js';
import { PARTS } from './provider-list.js';
import { Connections } from './connections.js';
import { ChatGptPlan, USAGE_URL } from './chatgpt-plan.js';
import { ProviderSignIns } from './sign-ins.js';
import { ClaudeProgram, SIGN_IN_COMMAND } from './claude-program.js';
import { ModelUsage } from './usage.js';

// Everything behind Settings > Providers and the model picker: which providers
// are connected, their models, and how a chosen model is reached.
const KEY = /^[\x21-\x7e]{4,4096}$/, DAY = 24 * 60 * 60 * 1000;
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/;
const FIXED_HEADERS = new Set(['host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'cookie', 'upgrade', 'te', 'trailer', 'expect', 'keep-alive', 'proxy-authorization']);
// Accounts saved by earlier versions (server/accounts.js) and their provider here.
const EARLIER = { __proto__: null, openai: 'chatgpt', anthropic: 'claude', google: 'gemini' };
const bad = message => new HttpError(400, message);
const hostOf = url => { try { return new URL(url).host; } catch { return ''; } };
const list = value => Array.isArray(value) ? value : [];
const LABELS = { key: 'API key', env: 'Environment', chatgpt: 'Account', openrouter: 'Account', 'claude-code': 'Installed app' };

export function splitModelId(id) {
  const match = typeof id === 'string' && id.length <= 270 && id.match(/^p:([a-z0-9][a-z0-9._-]{0,63})\/(.+)$/);
  return match && MODEL_ID.test(match[2]) ? { provider: match[1], model: match[2] } : null;
}

export class Providers {
  constructor({ dataDir, db, store, accounts, localModels, protect, fetchImpl = fetch, lookup, env = process.env, now = Date.now, catalog, signIn, program }) {
    Object.assign(this, { store, accounts, localModels, fetchImpl, lookup, env, now, db });
    this.catalog = new Catalog({ dataDir, fetchImpl, now, ...catalog });
    this.vault = new Connections({ dataDir, protect });
    this.plan = new ChatGptPlan({ vault: this.vault, fetchImpl, now });
    this.signIns = new ProviderSignIns({ vault: this.vault, plan: this.plan, fetchImpl, now, ...signIn });
    this.program = new ClaudeProgram({ dataDir, ...program });
    this.usage = new ModelUsage({ db });
    // The store checks and remembers chosen models, but knows no providers.
    store.providerModels = this;
  }

  async ready() { await Promise.all([this.catalog.load(), this.vault.load()]); }

  // ---- What is connected ---------------------------------------------------
  // Earlier accounts and hand-made connections stay where they are. Their keys are
  // encrypted separately by the account and cloud stores.
  // Asking Claude Code takes a moment, so only the provider list does it.
  async context({ program = false } = {}) {
    await this.ready();
    const accounts = new Map((await this.accounts.list()).filter(item => item.connected).map(item => [item.provider, item]));
    const claude = !program ? null : this.program.installed ? await Promise.race([this.program.status().catch(() => null), new Promise(resolve => { setTimeout(resolve, 1500, null).unref?.(); })]) : { installed: false };
    return { accounts, claude, clouds: await this.store.getCloudModels() };
  }

  connection(id, { accounts }) {
    const saved = this.vault.own('connections', id);
    if (saved) {
      const secret = this.vault.open(saved), item = this.catalog.provider(id);
      let needsSignIn = saved.needsSignIn === true || secret === null, detail = '';
      if (saved.method === 'env') {
        detail = saved.envName;
        if (!this.env[saved.envName]) { needsSignIn = true; detail += ' is not set on this PC any more'; }
      } else if (saved.method === 'chatgpt') detail = ['Using ChatGPT plan', saved.email].filter(Boolean).join(' · ');
      else if (saved.method === 'openrouter') detail = 'Connected with your OpenRouter account';
      else if (saved.method === 'claude-code') detail = 'Uses Claude Code on this PC. Text answers only';
      else if (secret === null) detail = 'Saved in the Jarvis desktop app. Open it there, or connect again';
      else if (item) try { detail = item.info.local ? this.base(id, saved) : 'The key is only sent to ' + hostOf(this.base(id, saved)); } catch (error) { needsSignIn = true; detail = error.message; }
      return { method: saved.method, label: item?.info.local && !secret?.key ? 'Other' : LABELS[saved.method] || 'Other', detail, addedAt: saved.addedAt, needsSignIn, ...(saved.method === 'chatgpt' && { manageUrl: USAGE_URL }) };
    }
    const earlier = accounts.get(EARLIER[id]);
    if (!earlier) return null;
    const key = earlier.method === 'api-key';
    const detail = key ? 'Saved earlier under Accounts' :
      id === 'openai' ? 'Signed in the earlier way, through Codex. Continue with ChatGPT is the supported way now' :
        (id === 'google' ? 'Google' : 'Anthropic') + ' does not permit other apps to use this sign-in. Connect an API key instead';
    return { method: key ? 'key' : 'earlier', label: key ? 'API key' : 'Account', detail, addedAt: earlier.connectedAt, needsSignIn: !key && earlier.expired && !earlier.hasRefreshToken };
  }

  parts(item) { return [...new Set((item.api + JSON.stringify(item.info.headers || {}) + item.routes.map(route => route.api).join()).match(/(?<=\$\{)[A-Z0-9_]+(?=\})/g) || [])]; }
  keyNames(item) { return item.info.keyEnv ? [item.info.keyEnv] : item.env.filter(name => /(?:KEY|TOKEN|PAT)$/.test(name) && !PARTS[name]); }

  methods(id, item, { claude }, remote) {
    if (!item.supported) return [];
    const { info } = item, methods = [];
    if (id === 'openai') {
      const paste = remote ? ' On this device the last page will not load. Copy its address and paste it here.' : '';
      methods.push({ id: 'chatgpt', type: 'browser', label: 'Continue with ChatGPT', description: 'Use the models of your own ChatGPT plan. Usage counts towards the limits of your plan.' + paste, fields: [] });
      if (this.plan.registration?.subject) methods.push({ id: 'chatgpt-other', type: 'browser', label: 'Use another ChatGPT account', description: 'Sign in with an account other than ' + (this.plan.registration.email || 'the last one') + '.' + paste, fields: [] });
    }
    if (id === 'openrouter') methods.push({ id: 'openrouter', type: 'browser', label: 'Connect OpenRouter account', description: remote ? 'Approve Jarvis on the OpenRouter page. It then shows a code to paste here.' : 'Approve Jarvis in your browser. OpenRouter makes a key for it, and you can set a spending limit there.', fields: [] });
    const fields = this.parts(item).filter(name => PARTS[name]).map(name => ({ name, label: PARTS[name].label, hint: PARTS[name].hint, value: PARTS[name].value || '', secret: false, optional: false }));
    if (info.local) fields.push({ name: 'baseUrl', label: 'Address', hint: 'Change it if the server uses another port or runs on another PC', value: item.api, secret: false, optional: true });
    fields.push({ name: 'key', label: item.name + ' API key', hint: info.local ? 'Only if the server asks for one' : '', value: '', secret: true, optional: !!info.local });
    methods.push({ id: 'key', type: 'key', label: info.local ? 'Connect to this PC' : 'API key', keyUrl: info.keyUrl || null, fields,
      description: info.local ? 'Start ' + item.name + ' first, then connect.' : 'Paste a key from your ' + item.name + ' account. It is saved on this PC' + (this.vault.encrypts ? ', encrypted for your Windows user.' : ' only when desktop secure storage is available.') });
    const variable = this.keyNames(item).find(name => this.env[name]);
    if (variable && this.parts(item).every(name => this.env[name] || PARTS[name]?.value)) methods.push({ id: 'env', type: 'key', label: 'Use ' + variable + ' from this PC', description: 'This environment variable already holds a key. Jarvis reads it when needed and does not save it.', fields: [] });
    if (id === 'anthropic') methods.push({ id: 'claude-code', type: 'program', label: 'Use my installed Claude Code', fields: [], command: SIGN_IN_COMMAND,
      description: 'Jarvis asks your own Claude Code for text answers, without tools or files. Your Claude plan and its limits apply.',
      unavailable: !claude?.installed && claude ? 'Claude Code was not found on this PC. Install it first, then open this page again.' :
        claude && !claude.signedIn && !claude.unknown ? 'Claude Code is not signed in. Open a terminal, run ' + SIGN_IN_COMMAND + ', then try again.' : undefined });
    return methods.map(method => ({ keyUrl: null, ...method, unavailable: method.unavailable || null }));
  }

  view(id, context, remote = false) {
    const custom = this.vault.own('custom', id);
    if (custom) return this.customView(custom, this.vault.open(custom)?.key ? 'API key' : 'Other');
    if (isUuid(id)) {
      const cloud = context.clouds.find(item => item.id === id);
      return cloud ? this.customView({ id, name: cloud.name, baseUrl: cloud.baseUrl, addedAt: cloud.createdAt, headers: [], models: [{ id: cloud.model }] }, 'API key') : null;
    }
    const item = this.catalog.provider(id);
    if (!item) return null;
    const subscription = /(?:coding|token|code|step)-plan/.test(id);
    return { id, name: item.name, note: item.info.note || (subscription ? 'A subscription. Check that its terms allow other apps' : ''), popular: item.info.popular ?? null,
      modelCount: this.modelsOf(id).length, doc: item.doc, supported: item.supported, reason: item.reason || null, connection: this.connection(id, context), methods: this.methods(id, item, context, remote) };
  }
  customView({ id, name, baseUrl, addedAt, headers, models }, label) {
    return { id, name, note: hostOf(baseUrl), popular: null, modelCount: models.length, doc: '', supported: true, reason: null, custom: true, baseUrl,
      // Header values can hold keys, so only their names go to the page.
      headers: headers.map(header => ({ name: header, saved: true })), connection: { method: 'custom', label, detail: baseUrl, addedAt, needsSignIn: false }, methods: [] };
  }

  async list(remote) {
    const context = await this.context({ program: true });
    this.catalog.refreshSoon();
    this.refreshPlanModels();
    const own = [...Object.keys(this.vault.data.custom), ...context.clouds.map(item => item.id)].map(id => this.view(id, context));
    const all = this.catalog.list.map(item => this.view(item.id, context, remote));
    all.sort((a, b) => (a.popular ?? 1e3) - (b.popular ?? 1e3) || a.name.localeCompare(b.name));
    return { providers: [...own, ...all], updatedAt: this.catalog.updatedAt, offline: this.catalog.offline };
  }

  async one(id, remote) {
    const found = this.view(id, await this.context({ program: id === 'anthropic' }), remote);
    if (!found) throw new HttpError(404, 'That provider does not exist. Refresh the list and try again.');
    return found;
  }

  // ---- Models --------------------------------------------------------------
  // Models in the catalogue's form. A connection can know better: a ChatGPT
  // plan has its own list, and a local server only what is installed.
  modelsOf(id) {
    const custom = this.vault.own('custom', id);
    if (custom) return custom.models.map(model => ({ id: model.id, name: model.name || model.id, standard: true, tools: true }));
    const models = this.catalog.chatModels(id), saved = this.vault.own('connections', id);
    if (!saved?.models?.length) return models;
    const facts = new Map(this.catalog.get(id)?.models.map(model => [model.id, model]));
    return saved.models.map(({ id: model, name }) => ({ tools: true, ...facts.get(model), id: model, name: name || facts.get(model)?.name || model, standard: true, latest: false, other: undefined, ...(saved.method === 'chatgpt' && { cost: undefined }) }));
  }

  prefs() { return { favourites: list(this.db.getJson('model-favourites', [])), recent: list(this.db.getJson('model-recent', [])), shown: this.db.getJson('model-shown', {}) || {} }; }

  publicModel(model, provider, providerName, prefs) {
    const id = 'p:' + provider + '/' + model.id, cost = model.cost ? { input: model.cost[0], output: model.cost[1] } : null;
    return { id, provider, providerName, model: model.id, name: model.name, family: model.family || '', context: model.context ?? null, output: model.output ?? null, input: model.input || ['text'], cost,
      reasoning: !!model.reasoning, tools: !!model.tools, free: !!cost && !cost.input && !cost.output, status: model.status || null, released: model.released || null, latest: !!model.latest,
      shown: Object.hasOwn(prefs.shown, id) ? !!prefs.shown[id] : model.standard !== false, favourite: prefs.favourites.includes(id) };
  }
  cloudModel(cloud, prefs) {
    return { ...this.publicModel({ id: cloud.model, name: cloud.name, tools: true }, cloud.id, cloud.name, prefs), id: cloud.id, shown: prefs.shown[cloud.id] !== false, favourite: prefs.favourites.includes(cloud.id) };
  }

  async models(id) {
    const context = await this.context(), prefs = this.prefs();
    if (isUuid(id)) {
      const cloud = context.clouds.find(item => item.id === id);
      if (cloud) return [this.cloudModel(cloud, prefs)];
    }
    const found = this.view(id, context);
    if (!found) throw new HttpError(404, 'That provider does not exist. Refresh the list and try again.');
    if (this.catalog.provider(id)?.info.local) await this.refreshLocal(id).catch(() => {});
    return this.modelsOf(id).map(model => this.publicModel(model, id, found.name, prefs));
  }

  // What the server on this PC offers right now.
  async refreshLocal(id) {
    const saved = this.vault.own('connections', id);
    if (!saved) return;
    const result = await this.check(id, saved, this.vault.open(saved)?.key || '', 2000);
    if (result.models?.length && JSON.stringify(result.models) !== JSON.stringify(saved.models))
      await this.vault.update(data => { if (data.connections[id]?.id === saved.id) data.connections[id].models = result.models; });
  }
  refreshPlanModels() {
    const saved = this.vault.data.connections.openai;
    if (saved?.method !== 'chatgpt' || saved.needsSignIn || this.now() - (saved.modelsAt || 0) < DAY || this.planCheck) return;
    this.planCheck = this.plan.updateModels().catch(() => {}).finally(() => { this.planCheck = setTimeout(() => { this.planCheck = null; }, 60000); this.planCheck.unref?.(); });
  }

  async picker() {
    const context = await this.context(), prefs = this.prefs(), models = [];
    this.catalog.refreshSoon();
    this.refreshPlanModels();
    const connected = new Set([...Object.keys(this.vault.data.custom), ...Object.keys(this.vault.data.connections), ...Object.keys(EARLIER).filter(id => context.accounts.has(EARLIER[id]))]);
    for (const id of connected) {
      const found = this.view(id, context);
      if (found?.supported) for (const model of this.modelsOf(id)) models.push(this.publicModel(model, id, found.name, prefs));
    }
    for (const cloud of context.clouds) models.push(this.cloudModel(cloud, prefs));
    const local = (await this.localModels.scan({ refresh: false }).catch(() => ({ models: [] }))).models.map(model => ({ id: model.id, name: model.title || model.name, size: model.sizeLabel }));
    const usable = new Set([...models, ...local].map(model => model.id));
    return { models, favourites: prefs.favourites.filter(id => usable.has(id)), recent: prefs.recent.filter(id => usable.has(id)), local, current: (await this.store.getRawSettings()).activeModel };
  }

  setPicker({ favourite, shown } = {}) {
    const valid = id => typeof id === 'string' && (isUuid(id) || /^[a-f0-9]{16}$/.test(id) || !!splitModelId(id)), prefs = this.prefs();
    if (favourite === undefined && shown === undefined) throw bad('Choose a favourite or which models are shown.');
    if (favourite !== undefined) {
      if (!valid(favourite?.id) || typeof favourite.on !== 'boolean') throw bad('Choose a model for your favourites.');
      this.db.setJson('model-favourites', [...prefs.favourites.filter(id => id !== favourite.id), ...(favourite.on ? [favourite.id] : [])].slice(-200));
    }
    if (shown !== undefined) {
      if (!Array.isArray(shown?.ids) || !shown.ids.length || shown.ids.length > 3000 || !shown.ids.every(valid) || typeof shown.on !== 'boolean') throw bad('Choose which models to show or hide.');
      for (const id of shown.ids) prefs.shown[id] = shown.on;
      this.db.setJson('model-shown', Object.fromEntries(Object.entries(prefs.shown).slice(-20000)));
    }
    return { ok: true };
  }

  // Called by the store after a model was chosen.
  remember(active) {
    if (!['cloud', 'gguf'].includes(active?.type) || !active.id) return;
    this.db.setJson('model-recent', [active.id, ...this.prefs().recent.filter(id => id !== active.id)].slice(0, 8));
  }

  // ---- Addresses and targets -----------------------------------------------
  fill(template, id, saved) {
    return template.replace(/\$\{([A-Z0-9_]+)\}/g, (_, name) => {
      const value = saved.fields?.[name] ?? (saved.method === 'env' ? this.env[name] : undefined) ?? PARTS[name]?.value ?? '';
      if (!PARTS[name]?.test.test(value)) throw bad('Enter the ' + (PARTS[name]?.label.toLowerCase() || 'missing part') + ' again. ' + (PARTS[name]?.hint || ''));
      return value;
    }).replace(/\/+$/, '');
  }

  // The address that receives the key. For a provider that only the newer list
  // knows, it must still be the one the owner connected to.
  base(id, saved, api = this.catalog.provider(id).api) {
    const item = this.catalog.provider(id);
    if (item.info.local) return saved.fields?.baseUrl || item.api;
    const url = this.fill(api, id, saved);
    if (!safeApi(url)) throw bad('The address of ' + item.name + ' is not a public https address, so Jarvis does not use it.');
    if (item.added && saved.host && hostOf(url) !== saved.host) throw new HttpError(409, 'The address of ' + item.name + ' has changed. Disconnect it and connect it again under Settings > Providers.');
    return url;
  }

  key(id, saved) {
    if (saved.method === 'env') {
      const key = String(this.env[saved.envName] || '').trim();
      if (!key) throw new HttpError(409, saved.envName + ' is not set on this PC any more. Connect ' + this.catalog.provider(id).name + ' again under Settings > Providers.');
      return key;
    }
    const secret = this.vault.open(saved);
    if (!secret) throw new HttpError(409, 'The saved key for ' + this.catalog.provider(id).name + ' cannot be read here. Connect it again under Settings > Providers.');
    return secret.key || '';
  }

  // Everything the server needs to talk to a chosen model. Never send this to a page.
  async target(modelId) {
    const chosen = splitModelId(modelId);
    if (!chosen) throw bad('That model is not valid. Choose another one.');
    await this.ready();
    const { provider, model } = chosen, facts = this.modelsOf(provider).find(item => item.id === model);
    const custom = this.vault.own('custom', provider);
    const info = facts ? Object.fromEntries(Object.entries({ reasoning: facts.reasoning === true, tools: facts.tools === true, temperature: facts.fixedTemperature ? false : undefined,
      image: facts.input ? facts.input.includes('image') : facts.family ? false : undefined, context: facts.context, output: facts.output }).filter(([, value]) => value !== undefined)) : {};
    const common = { model, label: facts?.name || model, provider, info, supportsTools: facts ? facts.tools === true : true, headers: {}, local: false };
    const done = (target, plan = false) => ({ ...common, ...target, price: facts?.cost, plan: plan || target.authType === 'bearer', onUsage: this.track({ ...common, ...target, price: facts?.cost, plan }) });
    if (custom) {
      const secret = this.vault.open(custom);
      if (!secret) throw new HttpError(409, 'The saved key for ' + custom.name + ' cannot be read here. Enter it again under Settings > Providers.');
      return done({ kind: 'openai', baseUrl: custom.baseUrl, apiKey: secret.key || '', headers: { ...secret.headers }, local: isLocalUrl(custom.baseUrl), info: {} });
    }
    const item = this.catalog.provider(provider), saved = this.vault.own('connections', provider);
    if (!item) throw new HttpError(404, 'That provider is no longer in the list. Choose another model.');
    if (!item.supported) throw new HttpError(409, item.reason);
    if (!saved) return done(await this.earlierTarget(provider, item));
    if (saved.method === 'claude-code') return done({ kind: 'program', supportsTools: false, stream: request => this.program.stream(request) }, true);
    if (saved.method === 'chatgpt') return done({ kind: 'responses', baseUrl: 'https://api.openai.com/v1', apiKey: await this.plan.access(), subscription: true }, true);
    const { api, kind } = this.catalog.route(provider, this.catalog.get(provider).models.find(entry => entry.id === model));
    if (!kind) throw new HttpError(409, 'Jarvis cannot use this model with ' + item.name + ' yet. Choose another one.');
    const baseUrl = this.base(provider, saved, api), key = this.key(provider, saved);
    const headers = Object.fromEntries(Object.entries(item.info.headers || {}).map(([name, value]) => [name, this.fill(value, provider, saved)]));
    return done({ kind, baseUrl, headers, local: !!item.info.local && !item.info.proxy && isLocalUrl(baseUrl), ...(kind === 'anthropic' ? { token: key, authType: 'x-api-key' } : { apiKey: key }) });
  }

  // A key or sign-in that an earlier version saved under Accounts.
  async earlierTarget(provider, item) {
    const account = EARLIER[provider], known = account && await this.accounts.getPublic(account);
    if (!known?.connected) throw new HttpError(409, 'Connect ' + item.name + ' under Settings > Providers first, or choose another model.');
    const { model, label, ...target } = await this.accounts.getChatTarget(account);
    if (provider === 'openai' && target.kind === 'openai' && target.baseUrl === item.api) target.kind = 'responses';
    return { ...target, ...(target.kind === 'codex' && { supportsTools: false }) };
  }

  // For features that only know chat completions, such as the image helper.
  async asCloud(modelId) {
    const target = await this.target(modelId);
    if (!target.baseUrl || target.subscription || !['openai', 'responses'].includes(target.kind) && target.provider !== 'anthropic' || target.kind === 'codex' || target.authType === 'bearer') throw new HttpError(409, 'This feature needs a model that is connected with an API key. Choose another one.');
    return { id: modelId, name: target.label, baseUrl: target.baseUrl, model: target.model, apiKey: target.apiKey || target.token || '', headers: target.headers, onUsage: target.onUsage };
  }
  // Throws unless this model can be chosen now.
  async usable(modelId) {
    const chosen = splitModelId(modelId);
    if (!chosen) throw bad('That cloud model no longer exists');
    const found = this.view(chosen.provider, await this.context());
    if (!found?.connection) throw bad(found ? 'Connect ' + found.name + ' under Settings > Providers first.' : 'That provider no longer exists. Choose another model.');
  }

  // `onUsage` for the stream functions. Local servers cost nothing and are not counted.
  track(target) {
    return usage => { if (!target.local) try { this.usage.record(target, usage); } catch { /* counting never breaks a reply */ } };
  }

  // ---- Connecting ----------------------------------------------------------
  // Asks the provider whether it accepts the key. The answer of the provider is
  // never shown, because it can repeat the key.
  async check(id, saved, key, timeout = 12000) {
    const item = this.catalog.provider(id), custom = this.vault.own('custom', id) || saved.custom, name = custom?.name || item.name;
    const base = custom ? custom.baseUrl : this.base(id, saved), kind = custom ? 'openai' : item.kind || 'responses';
    const url = item?.info.check || base + '/models';
    const headers = { Accept: 'application/json', ...(custom ? saved.headers : Object.fromEntries(Object.entries(item.info.headers || {}).map(([key_, value]) => [key_, this.fill(value, id, saved)]))) };
    const login = !key ? {} : kind === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: 'Bearer ' + key };
    const ask = async extra => {
      const response = await this.fetchImpl(url, { headers: { ...headers, ...extra }, redirect: 'error', signal: AbortSignal.timeout(timeout) });
      const parts = [];
      let size = 0;
      for await (const part of response.body || []) { parts.push(part); if ((size += part.length) > 8e6) break; }
      return { status: response.status, text: Buffer.concat(parts).toString('utf8') };
    };
    const unreachable = { warning: name + ' could not be reached, so the ' + (key ? 'key' : 'connection') + ' is saved but not checked. ' + (item?.info.local || custom ? 'Make sure that the server is running.' : 'Check your internet connection.') };
    let answer;
    try {
      if (!custom && !item.info.local) await assertPublicHttpUrl(url, this.lookup ? { lookup: this.lookup } : undefined);
      answer = await ask(login);
    } catch (error) {
      if (error?.status === 400) throw bad('The address of ' + name + ' leads to a private network, so Jarvis does not send a key there.');
      return unreachable;
    }
    const { status, text } = answer, about = text.slice(0, 4000);
    if (status === 401 || (status === 403 && !/scope|permission|<html/i.test(about)) || (status === 400 && /key|token|credential|auth/i.test(about)))
      return { wrong: name + ' did not accept this key. Copy it again from the key page and make sure that nothing is missing.' };
    if (status === 402) return { warning: name + ' accepted the key, but the account has no credit left.' };
    if (status === 429) return { warning: name + ' is busy, so the key is saved but not checked.' };
    if (status >= 500) return unreachable;
    if (status < 200 || status > 299) return { warning: name + ' does not offer a way to check the key. If it is wrong, the first message will say so.' };
    let models;
    try {
      const data = JSON.parse(text), raw = list(data?.data ?? data?.models ?? data);
      models = raw.map(entry => typeof entry === 'string' ? { id: entry } : { id: entry?.id ?? entry?.name, name: entry?.display_name }).filter(entry => MODEL_ID.test(entry.id))
        .slice(0, 2000).map(entry => ({ id: entry.id, ...(typeof entry.name === 'string' && entry.name && { name: entry.name.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120) }) }));
    } catch { /* the check itself worked */ }
    // Some servers list their models to everyone, whatever the key is.
    const open = key && !item?.info.check && !item?.info.local && !custom && await ask({}).then(result => result.status >= 200 && result.status < 300, () => false);
    return { models, ...(open && { warning: name + ' does not check keys in advance. If this one is wrong, the first message will say so.' }) };
  }

  async connect(id, { method, fields } = {}, remote) {
    const found = await this.one(id, remote), item = this.catalog.provider(id);
    if (!found.supported) throw bad(found.reason);
    const chosen = found.methods.find(entry => entry.id === method);
    if (!chosen) throw bad(found.custom ? 'Edit this provider instead.' : 'Choose how to connect ' + found.name + '.');
    if (chosen.unavailable) throw new HttpError(409, chosen.unavailable);
    if (chosen.type === 'browser') throw bad('Start this sign-in in the browser.');
    const values = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
    const saved = { id: randomUUID(), method, addedAt: new Date(this.now()).toISOString(), fields: {} };
    let key = '', warning;
    if (method === 'claude-code') {
      const status = await this.program.status({ fresh: true });
      if (!status.signedIn) throw new HttpError(409, 'Claude Code is not signed in. Open a terminal, run ' + SIGN_IN_COMMAND + ', then try again.');
    } else {
      for (const { name, label, value, optional } of chosen.fields) if (name !== 'key') {
        const text = String(values[name] ?? value ?? '').trim();
        if (name === 'baseUrl') { if (text) saved.fields.baseUrl = validateBaseUrl(text, 'Address'); continue; }
        if (!text && !optional) throw bad(label + ' is required.');
        if (text.length > 300 || !PARTS[name].test.test(text)) throw bad(label + ' does not look right. ' + PARTS[name].hint + '.');
        saved.fields[name] = text;
      }
      if (method === 'env') {
        saved.envName = this.keyNames(item).find(name => this.env[name]);
        key = this.key(id, saved);
      } else {
        key = typeof values.key === 'string' ? values.key.trim() : '';
        if (!key && !item.info.local) throw bad('Paste your ' + item.name + ' API key.');
        if (key && !KEY.test(key)) throw bad('That does not look like an API key. Copy it again without spaces.');
      }
      const result = await this.check(id, saved, key);
      if (result.wrong) throw bad(result.wrong);
      warning = result.warning;
      if (item.info.local && result.models) saved.models = result.models;
      if (!item.info.local) saved.host = hostOf(this.base(id, saved));
      if (method === 'key' && key) saved.secret = this.vault.seal({ key });
    }
    const before = this.vault.own('connections', id);
    await this.vault.update(data => { data.connections[id] = saved; });
    if (before?.method === 'chatgpt') void this.plan.revoke({ refreshToken: this.vault.open(before)?.refreshToken }, before.clientId);
    return { provider: await this.one(id, remote), models: this.modelsOf(id).length, ...(warning && { warning }) };
  }

  async saveCustom(body, remote) {
    const { id, name, baseUrl, key, headers = [], models } = body && typeof body === 'object' ? body : {};
    await this.ready();
    const cleanName = cleanText(name, 'Name', { max: 80 }), url = validateBaseUrl(baseUrl), text = typeof key === 'string' ? key.trim() : '';
    if (text && !KEY.test(text)) throw bad('That does not look like an API key. Copy it again without spaces.');
    if (!Array.isArray(models) || !models.length) throw bad('Add at least one model.');
    if (models.length > 500) throw bad('Add at most 500 models.');
    const cleanModels = models.map(model => {
      const modelId = String(model?.id ?? '').trim(), title = String(model?.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
      if (!MODEL_ID.test(modelId)) throw bad(modelId ? 'The model ID ' + JSON.stringify(modelId.slice(0, 60)) + ' has spaces or characters that are not allowed.' : 'Every model needs an ID.');
      return { id: modelId, ...(title && { name: title }) };
    });
    if (new Set(cleanModels.map(model => model.id)).size !== cleanModels.length) throw bad('Two models have the same ID.');
    if (!Array.isArray(headers) || headers.length > 20) throw bad('Add at most 20 headers.');
    const cloud = isUuid(id) && (await this.store.getCloudModels()).find(item => item.id === id);
    if (cloud) {
      if (cleanModels.length !== 1 || headers.length) throw bad('This connection comes from an earlier version and holds one model without extra headers. Add a new custom provider for more.');
      await this.store.updateCloudModel(id, { name: cleanName, baseUrl: url, model: cleanModels[0].id, apiKey: text });
      return { provider: await this.one(id, remote) };
    }
    const before = id === undefined || id === null || id === '' ? null : this.vault.own('custom', id);
    if (before === undefined) throw new HttpError(404, 'That custom provider no longer exists. Add it again.');
    const old = before ? this.vault.open(before) || {} : {};
    // A changed address must not receive a key that was entered for another one.
    const moved = before && hostOf(before.baseUrl) !== hostOf(url), secret = { key: text || (moved ? '' : old.key) || '', headers: {} };
    if (moved && old.key && !text) throw bad('The address changed. Enter the key again, so that it only goes where you want.');
    for (const header of headers) {
      const title = String(header?.name ?? '').trim(), value = String(header?.value ?? '').trim(), kept = moved ? undefined : Object.entries(old.headers || {}).find(([other]) => other.toLowerCase() === title.toLowerCase())?.[1];
      if (!HEADER.test(title) || FIXED_HEADERS.has(title.toLowerCase())) throw bad('The header ' + JSON.stringify(title.slice(0, 40)) + ' cannot be set.');
      if (Object.keys(secret.headers).some(other => other.toLowerCase() === title.toLowerCase())) throw bad('Two headers have the same name.');
      if (!value && !kept) throw bad('Enter a value for the header ' + title + '.');
      if (value && !/^[\x20-\x7e]{1,4096}$/.test(value)) throw bad('The value of ' + title + ' has characters that are not allowed.');
      secret.headers[title] = value || kept;
    }
    const entry = { id: before?.id || 'custom-' + randomUUID().slice(0, 8), name: cleanName, baseUrl: url, headers: Object.keys(secret.headers), models: cleanModels, addedAt: before?.addedAt || new Date(this.now()).toISOString() };
    const result = await this.check(entry.id, { custom: entry, headers: secret.headers }, secret.key, 6000);
    await this.vault.update(data => { data.custom[entry.id] = { ...entry, secret: secret.key || Object.keys(secret.headers).length ? this.vault.seal(secret) : undefined }; });
    const warning = result.wrong ? 'Saved, but the server did not accept the key.' : result.warning;
    return { provider: await this.one(entry.id, remote), ...(warning && { warning }) };
  }

  async disconnect(id) {
    await this.ready();
    const answer = { ok: true }, cloud = isUuid(id), custom = this.vault.own('custom', id), saved = this.vault.own('connections', id), account = EARLIER[id];
    const earlier = account && (await this.accounts.getPublic(account)).connected;
    if (cloud) await this.store.deleteCloudModel(id);
    else if (custom) await this.vault.update(data => { delete data.custom[id]; });
    else if (!saved && !earlier) throw new HttpError(404, 'That provider is not connected.');
    if (saved) {
      const secret = this.vault.open(saved);
      await this.vault.update(data => { delete data.connections[id]; });
      if (saved.method === 'chatgpt' && !await this.plan.revoke(secret || {}, saved.clientId))
        Object.assign(answer, { revokeUrl: USAGE_URL, warning: 'OpenAI did not confirm the sign-out. Remove Jarvis in your ChatGPT settings as well.' });
      // OpenRouter offers no way to end the key from here. This is its own page.
      if (saved.method === 'openrouter' && secret?.key) answer.revokeUrl = 'https://openrouter.ai/keys/' + createHash('sha256').update(secret.key).digest('hex');
    }
    if (earlier) await this.accounts.disconnect(account);
    const { activeModel, visionModel } = await this.store.getRawSettings(), of = model => splitModelId(model)?.provider === id;
    if (activeModel?.type === 'cloud' && of(activeModel.id) || earlier && activeModel?.type === 'account' && activeModel.provider === account) await this.store.updateSettings({ activeModel: { type: 'local' } });
    if (of(visionModel) || cloud && visionModel === id) await this.store.updateSettings({ visionModel: null });
    return answer;
  }

  async startSignIn(id, method, remote) {
    const found = await this.one(id, remote), chosen = found.methods.find(entry => entry.id === method && entry.type === 'browser');
    if (!chosen) throw bad('This provider has no such sign-in. Connect it with an API key.');
    return this.signIns.start(id, method, { remote });
  }

  // ---- Routes --------------------------------------------------------------
  router() {
    const router = express.Router(), body = req => req.body && typeof req.body === 'object' ? req.body : {}, remote = req => !requestIsLocal(req);
    router.get('/providers', async (req, res) => res.json(await this.list(remote(req))));
    router.post('/providers/custom', async (req, res) => res.json(await this.saveCustom(req.body, remote(req))));
    router.post('/providers/refresh', async (req, res) => {
      const changed = await this.catalog.refresh();
      await this.ready();
      await this.planCheck;
      if (this.vault.data.connections.openai?.method === 'chatgpt') await this.plan.updateModels().catch(() => {});
      res.json({ updatedAt: this.catalog.updatedAt, providers: this.catalog.list.length, models: this.catalog.list.reduce((sum, item) => sum + this.catalog.chatModels(item.id).length, 0), changed });
    });
    router.get('/providers/:id/logo', async (req, res) => {
      await this.ready();
      if (!this.catalog.get(req.params.id) && !this.vault.own('custom', req.params.id) && !isUuid(req.params.id)) throw new HttpError(404, 'That provider does not exist.');
      res.set({ 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'private, max-age=86400' }).type('image/svg+xml').send(this.catalog.logo(req.params.id));
    });
    router.get('/providers/:id/models', async (req, res) => res.json({ models: await this.models(req.params.id) }));
    router.post('/providers/:id/connect', async (req, res) => res.json(await this.connect(req.params.id, body(req), remote(req))));
    router.post('/providers/:id/sign-in', async (req, res) => res.json(await this.startSignIn(req.params.id, body(req).method, remote(req))));
    router.get('/providers/:id/sign-in/:attempt', (req, res) => { res.json(this.signIns.status(req.params.id, req.params.attempt)); });
    router.post('/providers/:id/sign-in/:attempt', async (req, res) => res.json(await this.signIns.paste(req.params.id, req.params.attempt, body(req).code)));
    router.delete('/providers/:id/sign-in/:attempt', (req, res) => { res.json(this.signIns.cancel(req.params.id, req.params.attempt)); });
    router.delete('/providers/:id', async (req, res) => res.json(await this.disconnect(req.params.id)));
    router.get('/model-picker', async (req, res) => res.json(await this.picker()));
    router.put('/model-picker', (req, res) => { res.json(this.setPicker(body(req))); });
    router.get('/usage', (req, res) => { res.json({ days: this.usage.list(req.query.days) }); });
    return router;
  }
}
