import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { gunzip, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { EXTRA_PROVIDERS, known, protocolOf } from './provider-list.js';

// The list of all providers and models. Data from https://models.dev
// (MIT licence, see catalog-licence.txt). Jarvis ships a trimmed copy,
// so everything works offline. Newer lists are data, never instructions: they
// cannot move a known provider to another address, because API keys go there.
const SNAPSHOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'catalog.json.gz');
const SOURCE = 'https://models.dev/api.json', DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 40 * 1024 * 1024, MAX_PROVIDERS = 3000, MAX_MODELS = 60000;
const zip = promisify(gzip), unzip = promisify(gunzip);

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/, UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-/;
const reserved = id => id.startsWith('custom') || id === 'refresh' || UUIDISH.test(id) || id === 'constructor';
export const MODEL_ID = /^[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5b\x5d-\x5f\x61-\x7e]{1,200}$/;
const INPUTS = ['text', 'image', 'pdf', 'audio', 'video'];
const own = (object, key) => object && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;
// Control and direction characters can disguise a name.
const text = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const count = value => Number.isSafeInteger(value) && value > 0 && value <= 1e9 ? value : undefined;
const price = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e5 ? value : undefined;
const day = value => typeof value === 'string' && /^\d{4}-\d{2}(?:-\d{2})?$/.test(value) ? value : undefined;
const compact = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== false && value !== ''));

export function privateHost(name) {
  const host = String(name).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (net.isIP(host)) return true;
  // A public server has a name with a dot that does not end in digits.
  return !host.includes('.') || /\.(?:localhost|local|localdomain|internal|intranet|lan|home|corp|arpa|test|example|invalid|onion)$/.test(host) || /\.\d+$/.test(host);
}

// An address from the catalogue, possibly with ${PARTS} the owner fills in.
export function safeApi(value) {
  if (typeof value !== 'string' || value.length > 300 || /[\s\\\u0000-\u001f]/.test(value)) return '';
  const sample = value.replace(/^\$\{[A-Z][A-Z0-9_]{1,63}\}(?=\/|$)/, 'https://part.sample.com').replace(/\$\{[A-Z][A-Z0-9_]{1,63}\}/g, 'part.sample.com');
  if (/[${}]/.test(sample) || !URL.canParse(sample)) return '';
  const url = new URL(sample);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || privateHost(url.hostname)) return '';
  return value.replace(/\/+$/, '');
}
const authority = api => String(api).match(/^(?:https?:\/\/)?[^/]+/)?.[0].toLowerCase() || '';

function trimModel(id, raw, routeOf) {
  if (!raw || typeof raw !== 'object' || !MODEL_ID.test(id)) return null;
  const input = Array.isArray(raw.modalities?.input) ? INPUTS.filter(kind => raw.modalities.input.includes(kind)) : ['text'];
  const output = Array.isArray(raw.modalities?.output) ? raw.modalities.output : ['text'];
  const costs = [own(raw.cost, 'input'), own(raw.cost, 'output')].map(price), cached = price(own(raw.cost, 'cache_read'));
  const chat = (raw.type === undefined || raw.type === 'chat') && input.includes('text') && output.includes('text');
  const via = raw.provider && typeof raw.provider === 'object' ? routeOf(raw.provider) : undefined;
  if (via === null) return null;
  return compact({
    id, name: text(raw.name, 120) || id, family: text(raw.family, 60),
    context: count(raw.limit?.context), output: count(raw.limit?.output),
    // Most models read text only.
    input: input.length === 1 && input[0] === 'text' ? undefined : input,
    cost: costs.includes(undefined) ? undefined : cached === undefined ? costs : [...costs, cached],
    reasoning: raw.reasoning === true, tools: raw.tool_call === true, fixedTemperature: raw.temperature === false,
    released: day(raw.release_date), status: raw.status === 'alpha' ? 'beta' : ['beta', 'deprecated'].includes(raw.status) ? raw.status : undefined,
    // Speech, pictures and search indexes are kept, but not offered for chats.
    other: chat ? undefined : text(raw.type, 20) || 'media', via
  });
}

// Turns models.dev data into the form Jarvis uses. Anything odd is left out.
export function trimCatalog(raw, { localApi = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The model list has an unexpected form.');
  const entries = Object.entries(raw), providers = [];
  if (entries.length > MAX_PROVIDERS) throw new Error('The model list is too long.');
  let total = 0;
  for (const [id, item] of entries) {
    if (!item || typeof item !== 'object' || !ID.test(id) || reserved(id) || item.id !== id || !item.models || typeof item.models !== 'object') continue;
    const local = localApi && known(id).local && /^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}\/[\w/]*$/.test(item.api);
    const api = local ? item.api.replace(/\/+$/, '') : item.api === undefined ? '' : safeApi(item.api);
    if (item.api !== undefined && !api) continue;
    const routes = [], keys = [];
    const routeOf = ({ npm, api: address, shape }) => {
      const route = compact({ npm: text(npm, 80), api: address === undefined ? undefined : safeApi(address), shape: ['completions', 'responses'].includes(shape) ? shape : undefined });
      if (address !== undefined && !route.api) return null;
      const key = JSON.stringify(route);
      if (!keys.includes(key)) { if (keys.length >= 40) return null; keys.push(key); routes.push(route); }
      return keys.indexOf(key);
    };
    const models = [];
    for (const [modelId, model] of Object.entries(item.models)) {
      if (++total > MAX_MODELS) throw new Error('The model list is too long.');
      const entry = trimModel(modelId, model, routeOf);
      if (entry) models.push(entry);
    }
    providers.push({ id, name: text(item.name, 80) || id, npm: text(item.npm, 80), api, env: (Array.isArray(item.env) ? item.env : []).filter(name => typeof name === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(name)).slice(0, 6),
      doc: typeof item.doc === 'string' && item.doc.length <= 300 && URL.canParse(item.doc) && new URL(item.doc).protocol === 'https:' ? new URL(item.doc).href : '', routes, models });
  }
  return providers;
}

// Newer data may add models, prices and providers. For a provider that came
// with Jarvis, the address, protocol and environment variables stay as they are.
export function mergeCatalog(shipped, fresh) {
  const newer = new Map(fresh.map(item => [item.id, item]));
  const merged = shipped.map(base => {
    const item = newer.get(base.id);
    newer.delete(base.id);
    if (!item || !item.models.length) return base;
    const hosts = new Set([base.api, ...base.routes.map(route => route.api)].filter(Boolean).map(authority));
    const allowed = item.routes.map(route => !route.api || hosts.has(authority(route.api)));
    return { ...base, name: item.name, routes: item.routes, models: item.models.filter(model => model.via === undefined || allowed[model.via]) };
  });
  // Nothing vouches for a new provider yet, so it gets no environment variables.
  for (const item of newer.values()) if (item.api && !item.api.includes('${')) merged.push({ ...item, env: [], added: true });
  return merged;
}

export class Catalog {
  constructor({ dataDir, fetchImpl = fetch, now = Date.now, snapshot = SNAPSHOT,
    // Tests must never reach the internet.
    auto = !process.env.NODE_TEST_CONTEXT } = {}) {
    Object.assign(this, { fetchImpl, now, snapshot, auto, offline: false, updatedAt: null, etag: '', checkedAt: 0 });
    this.file = path.join(dataDir, 'model-catalog.json.gz');
  }

  // Read on first use, so that Jarvis starts just as fast as before.
  load() { return this.loading ??= this.read().catch(error => { this.loading = null; throw error; }); }

  async read() {
    const { providers, logos, updatedAt, etag } = JSON.parse(await unzip(await fs.readFile(this.snapshot), { maxOutputLength: MAX_BYTES }));
    this.shipped = [...providers, ...EXTRA_PROVIDERS];
    this.logos = logos;
    this.updatedAt = updatedAt;
    this.etag = etag || '';
    let fresh = null;
    try {
      const saved = JSON.parse(await unzip(await fs.readFile(this.file), { maxOutputLength: MAX_BYTES }));
      this.checkedAt = Number(saved.checkedAt) || 0;
      if (Date.parse(saved.updatedAt) > Date.parse(updatedAt) && Array.isArray(saved.providers)) {
        fresh = mergeCatalog(this.shipped, saved.providers);
        this.saved = saved.providers;
        this.updatedAt = saved.updatedAt;
        this.etag = String(saved.etag || '');
      }
    } catch { /* never saved, or unreadable: the copy that came with Jarvis is fine */ }
    this.use(fresh || this.shipped);
  }

  use(list) {
    this.list = list;
    this.byId = new Map(list.map(item => [item.id, item]));
    this.models = new Map();
  }

  get(id) { return this.byId.get(id) || null; }
  logo(id) {
    const name = own(this.logos.providers, id);
    return own(this.logos.shapes, name ?? '') || this.logos.shapes.default;
  }

  // Where and how a model of this provider is reached, or why it is not.
  provider(id) {
    const item = this.get(id);
    if (!item) return null;
    const info = known(id), kind = info.kind !== undefined ? info.kind : protocolOf(item.npm);
    const api = info.api || item.api;
    let reason = info.reason || '';
    if (!reason && !this.chatModels(id).length && !info.local) reason = 'This provider uses a protocol that Jarvis does not support yet.';
    return { ...item, name: info.name || item.name, api, kind, info, supported: !reason, reason };
  }

  route(id, model) {
    const item = this.get(id), info = known(id);
    const standard = { api: info.api || item.api, kind: info.kind !== undefined ? info.kind : protocolOf(item.npm) };
    const via = model?.via === undefined ? null : item.routes[model.via];
    if (!via) return standard;
    const special = info.route ? info.route(via) : { api: via.api, kind: protocolOf(via.npm || item.npm, via.shape) };
    // Addresses for other protocols of the same vendor speak only that protocol.
    return { api: special.api || standard.api, kind: special.kind === undefined ? standard.kind : special.kind };
  }

  // Models that can hold a conversation with a protocol Jarvis speaks.
  chatModels(id) {
    const item = this.get(id);
    if (!item) return [];
    if (this.models.has(id)) return this.models.get(id);
    const newest = new Map(), usable = item.models.filter(model => {
      const { api, kind } = this.route(id, model);
      return !model.other && api && kind;
    });
    for (const model of usable) if (model.status !== 'deprecated') {
      const family = model.family || model.id;
      if ((model.released || '') > (newest.get(family) || '')) newest.set(family, model.released);
    }
    // Long lists start with the newest of each family and everything recent.
    const recent = new Date(Date.parse(this.updatedAt) - 120 * DAY).toISOString().slice(0, 10);
    const list = usable.map(model => {
      const latest = model.status !== 'deprecated' && !!model.released && newest.get(model.family || model.id) === model.released;
      return { ...model, latest, standard: model.status !== 'deprecated' && (usable.length <= 12 || latest || !model.released || model.released >= recent) };
    }).sort((a, b) => (b.released || '').localeCompare(a.released || '') || a.name.localeCompare(b.name));
    this.models.set(id, list);
    return list;
  }
  model(id, name) { return this.chatModels(id).find(model => model.id === name) || null; }

  // At most once a day, and only when a screen that shows models is opened.
  refreshSoon() {
    if (!this.auto || this.now() - this.checkedAt < DAY || this.refreshing) return;
    this.checkedAt = this.now();
    this.refresh().catch(() => {});
  }

  refresh() { return this.refreshing ??= this.download().finally(() => { this.refreshing = null; }); }

  async download() {
    await this.load();
    let answer;
    try {
      const response = await this.fetchImpl(SOURCE, { headers: { Accept: 'application/json', 'User-Agent': 'generic-client', ...(this.etag && { 'If-None-Match': this.etag }) }, redirect: 'error', signal: AbortSignal.timeout(30000) });
      if (response.status === 304) { await response.body?.cancel(); answer = null; }
      else if (!response.ok) throw new Error('HTTP ' + response.status);
      else {
        const parts = [];
        let size = 0;
        for await (const part of response.body) {
          if ((size += part.length) > MAX_BYTES) throw new Error('too large');
          parts.push(part);
        }
        answer = { providers: trimCatalog(JSON.parse(Buffer.concat(parts).toString('utf8'))), etag: response.headers.get('etag') };
        const models = list => list.reduce((sum, item) => sum + item.models.length, 0);
        // A half-empty list is a fault at the source, not news.
        if (models(answer.providers) < models(this.shipped) / 2) throw new Error('incomplete');
      }
    } catch {
      this.offline = true;
      this.checkedAt = this.now();
      throw Object.assign(new Error('Could not load the newest model list. Jarvis keeps using the saved one. Check your connection and try again.'), { status: 502, expose: true });
    }
    this.offline = false;
    this.checkedAt = this.now();
    if (answer) {
      this.use(mergeCatalog(this.shipped, answer.providers));
      this.saved = answer.providers;
      this.updatedAt = new Date(this.now()).toISOString();
      this.etag = typeof answer.etag === 'string' && answer.etag.length <= 200 ? answer.etag : '';
    }
    if (this.saved) {
      const tmp = this.file + '.' + randomUUID() + '.tmp';
      await fs.writeFile(tmp, await zip(JSON.stringify({ checkedAt: this.checkedAt, updatedAt: this.updatedAt, etag: this.etag, providers: this.saved })), { mode: 0o600 });
      await fs.rename(tmp, this.file).catch(async error => { await fs.rm(tmp, { force: true }); throw error; });
    }
    return !!answer;
  }
}
