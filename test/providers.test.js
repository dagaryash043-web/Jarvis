import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../server/index.js';
import * as upstream from '../server/upstream.js';
import { Catalog, mergeCatalog, safeApi, trimCatalog } from '../server/catalog.js';
import { KNOWN } from '../server/provider-list.js';
import { transcript } from '../server/claude-program.js';
import { chooseRoute, resolveRoute, taskRoutes } from '../server/automation.js';
import { historyWindow } from '../server/chat-summary.js';

const KEY = 'sk-test-0123456789abcdef', PHONE = 'my-pc.example.ts.net';
import { protect } from './test-protection.js';
const read = async req => { let text = ''; for await (const part of req) text += part; return text; };

// One server on this PC plays every provider. Requests to https://host/path
// arrive at /host/path, so no test can reach the internet.
async function fixture(t, { answers = {}, dataDir, env = {}, providers = {}, start = {}, before } = {}) {
  const calls = [], own = !dataDir;
  dataDir ||= await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-providers-test-'));
  const fake = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), host = url.pathname.split('/')[1], call = { method: req.method, host, path: url.pathname.slice(host.length + 1), query: url.searchParams, headers: req.headers, body: await read(req) };
    calls.push(call);
    const answer = answers[host + call.path] ?? answers[host] ?? { status: 404, body: {} };
    const { status = 200, body = {}, headers = {}, raw } = typeof answer === 'function' ? await answer(call) : answer;
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(raw ?? JSON.stringify(body));
  });
  await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve));
  const fakeUrl = 'http://127.0.0.1:' + fake.address().port, offline = new Set();
  const fetchImpl = (address, options) => {
    const url = new URL(address);
    if (offline.has(url.host)) return Promise.reject(new TypeError('fetch failed'));
    return fetch(url.hostname === '127.0.0.1' ? url : fakeUrl + '/' + url.host + url.pathname + url.search, options);
  };
  await before?.(dataDir, fakeUrl);
  const output = [], error = console.error, log = console.log;
  console.error = (...args) => { output.push(args.join(' ')); };
  console.log = (...args) => { output.push(args.join(' ')); };
  t.after(() => { console.error = error; console.log = log; });
  const server = await startServer({ protect, port: 0, host: '127.0.0.1', dataDir, preloadModel: false, allowRemote: false,
    providerOptions: { fetchImpl, env, lookup: async () => [{ address: '93.184.216.34', family: 4 }], program: { find: () => null }, ...providers }, ...start });
  t.after(async () => { await server.close(); fake.closeAllConnections(); fake.close(); if (own) await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }); });
  server.localModels.scan = async () => ({ models: [{ id: 'a'.repeat(16), name: 'small.gguf', title: 'Small', sizeLabel: '2 GB' }] });
  const seen = [];
  const api = async (method, route, body, headers = {}) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.port, path: '/api' + route, method, agent: false, headers: { ...(text && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }), ...headers } }, async res => {
        const answer = await read(res);
        seen.push(answer);
        let data; try { data = JSON.parse(answer); } catch { data = answer; }
        resolve({ status: res.statusCode, data, headers: res.headers });
      });
      req.on('error', reject).end(text);
    });
  };
  const one = async id => (await api('GET', '/providers')).data.providers.find(item => item.id === id);
  return { ...server, dataDir, api, one, calls, answers, offline, fakeUrl, fetchImpl, seen, output, target: id => server.store.providerModels.target(id), providers: server.store.providerModels };
}
const models = (...ids) => ({ body: { data: ids.map(id => ({ id })) } });
const needsKey = (key, answer) => ({ headers }) => headers.authorization === 'Bearer ' + key || headers['x-api-key'] === key ? answer : { status: 401, body: { error: { message: 'Incorrect API key provided: ' + key } } };

test('The shipped catalogue holds all providers and models, clean logos and safe addresses', async t => {
  const data = JSON.parse(gunzipSync(await fs.readFile(new URL('../server/catalog.json.gz', import.meta.url))));
  assert.ok(data.providers.length >= 330);
  assert.ok(data.providers.reduce((sum, item) => sum + item.models.length, 0) >= 10800);
  assert.match(data.licence, /MIT/);
  for (const logo of Object.values(data.logos.shapes)) {
    assert.match(logo, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[-\d. ]+" fill="(?:none|currentColor)"/);
    assert.doesNotMatch(logo.slice(40), /script|style|href|url\(|<image|<use|<text|<foreign|\son\w+=|https?:|&|<!/i);
  }
  const { api, providers } = await fixture(t);
  const { data: { providers: all, offline } } = await api('GET', '/providers');
  assert.equal(offline, false);
  assert.deepEqual(all.slice(0, 5).map(item => item.id), ['openai', 'anthropic', 'google', 'openrouter', 'xai']);
  for (const item of all) {
    assert.ok(item.supported ? item.methods.length : item.reason, item.id);
    assert.equal(item.connection, null);
    if (!item.supported) continue;
    const { api: address, info } = providers.catalog.provider(item.id);
    assert.ok(info.local || safeApi(address), item.id + ' ' + address);
    // Every blank in an address has a field to fill it in.
    for (const name of `${address}`.match(/(?<=\$\{)\w+/g) || []) assert.ok(item.methods.find(method => method.id === 'key').fields.some(field => field.name === name), item.id + ' ' + name);
  }
  assert.ok(Object.values(KNOWN).filter(item => item.keyUrl).length >= 25);
  assert.ok(Object.values(KNOWN).every(item => !item.keyUrl || item.keyUrl.startsWith('https://')));
  assert.match(all.find(item => item.id === 'github-copilot').reason, /only allows/);
  const { data: { models: list } } = await api('GET', '/providers/openrouter/models');
  assert.ok(list.length > 300 && list.every(model => model.id === 'p:openrouter/' + model.model));
  assert.ok(list.some(model => !model.shown) && list.some(model => model.shown && model.latest) && list.some(model => model.free));
  const claude = (await api('GET', '/providers/anthropic/models')).data.models[0];
  assert.deepEqual(Object.keys(claude).sort(), ['context', 'cost', 'family', 'favourite', 'free', 'id', 'input', 'latest', 'model', 'name', 'output', 'provider', 'providerName', 'reasoning', 'released', 'shown', 'status', 'tools']);
  const logo = await api('GET', '/providers/openai/logo');
  assert.equal(logo.status, 200);
  assert.match(logo.headers['content-type'], /^image\/svg\+xml/);
  assert.equal((await api('GET', '/providers/nobody/logo')).status, 404);
  assert.equal((await api('GET', '/providers/nobody/models')).status, 404);
});

test('An API key is checked first, saved encrypted and never comes back', async t => {
  const f = await fixture(t, { answers: { 'api.openai.com/v1/models': needsKey(KEY, models('gpt-5.5')), 'api.anthropic.com/v1/models': needsKey(KEY, models('x')) }, start: { protect } });
  const wrong = await f.api('POST', '/providers/openai/connect', { method: 'key', fields: { key: 'sk-wrong-key-000' } });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /did not accept this key/);
  assert.equal((await f.one('openai')).connection, null);
  for (const fields of [{}, { key: '' }, { key: 'with space in it' }, { key: 5 }, { key: 'line\nbreak' }]) assert.equal((await f.api('POST', '/providers/openai/connect', { method: 'key', fields })).status, 400);
  assert.equal((await f.api('POST', '/providers/openai/connect', { method: 'nothing' })).status, 400);
  assert.equal((await f.api('PUT', '/settings', { activeModel: { type: 'cloud', id: 'p:openai/gpt-5.5' } })).status, 400);
  const good = await f.api('POST', '/providers/openai/connect', { method: 'key', fields: { key: ' ' + KEY + ' ' } });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal(good.data.warning, undefined);
  assert.ok(good.data.models > 20);
  assert.equal(good.data.provider.connection.label, 'API key');
  assert.match(good.data.provider.connection.detail, /api\.openai\.com/);
  const { onUsage, ...target } = await f.target('p:openai/gpt-5.5');
  assert.equal(target.kind, 'responses');
  assert.equal(target.baseUrl, 'https://api.openai.com/v1');
  assert.equal(target.apiKey, KEY);
  assert.equal(target.info.reasoning, true);
  assert.equal(typeof target.info.context, 'number');
  await f.api('POST', '/providers/anthropic/connect', { method: 'key', fields: { key: KEY } });
  const claude = await f.target('p:anthropic/claude-opus-5-6');
  assert.deepEqual([claude.kind, claude.token, claude.authType, claude.info.temperature, claude.info.image], ['anthropic', KEY, 'x-api-key', false, true]);
  // A model that is newer than the list still works.
  assert.equal((await f.target('p:openai/gpt-99')).model, 'gpt-99');
  for (const file of await fs.readdir(f.dataDir, { recursive: true, withFileTypes: true })) if (file.isFile()) assert.ok(!(await fs.readFile(path.join(file.parentPath, file.name))).includes(KEY), file.name);
  assert.ok(!f.seen.join().includes(KEY) && !f.output.join().includes(KEY));

  const chosen = await f.api('PUT', '/settings', { activeModel: { type: 'cloud', id: 'p:openai/gpt-5.5' } });
  assert.deepEqual(chosen.data.activeModel, { type: 'cloud', id: 'p:openai/gpt-5.5' });
  await f.api('PUT', '/settings', { visionModel: 'p:anthropic/claude-opus-5-6' });
  const { data: picker } = await f.api('GET', '/model-picker');
  assert.deepEqual(picker.recent, ['p:openai/gpt-5.5']);
  assert.deepEqual(picker.current, { type: 'cloud', id: 'p:openai/gpt-5.5' });
  assert.deepEqual([...new Set(picker.models.map(model => model.provider))].sort(), ['anthropic', 'openai']);
  assert.deepEqual(picker.local, [{ id: 'a'.repeat(16), name: 'Small', size: '2 GB' }]);
  assert.equal((await f.api('PUT', '/model-picker', { favourite: { id: 'p:openai/gpt-5.5', on: true }, shown: { ids: ['p:openai/gpt-5.5', 'p:openai/gpt-5.4'], on: false } })).data.ok, true);
  for (const bad of [{}, { favourite: { id: '../x', on: true } }, { favourite: { id: 'p:openai/x', on: 1 } }, { shown: { ids: [], on: true } }, { shown: { ids: ['p:a b/c'], on: true } }]) assert.equal((await f.api('PUT', '/model-picker', bad)).status, 400);
  const after = (await f.api('GET', '/model-picker')).data, model = after.models.find(item => item.id === 'p:openai/gpt-5.5');
  assert.deepEqual([after.favourites, model.favourite, model.shown], [['p:openai/gpt-5.5'], true, false]);
  const gone = await f.api('DELETE', '/providers/openai');
  assert.deepEqual(gone.data, { ok: true });
  assert.deepEqual((await f.api('GET', '/settings')).data.activeModel, { type: 'local' });
  assert.equal((await f.api('DELETE', '/providers/openai')).status, 404);
  await assert.rejects(f.target('p:openai/gpt-5.5'), /Connect OpenAI/);
  await f.api('DELETE', '/providers/anthropic');
  assert.equal((await f.api('GET', '/settings')).data.visionModel, null);
});

test('Unreachable, open and unusual providers are saved with an honest warning', async t => {
  const f = await fixture(t, { answers: { 'api.groq.com': { status: 503 }, 'api.deepseek.com': models('deepseek-chat'), 'api.cohere.ai': { status: 402 }, 'api.perplexity.ai': { status: 404 },
    'generativelanguage.googleapis.com': { status: 400, body: [{ error: { message: 'API key not valid. Please pass a valid API key.' } }] },
    'openrouter.ai/api/v1/models': models('a'), 'openrouter.ai/api/v1/key': { status: 401, body: {} }, 'api.cerebras.ai': { status: 302, headers: { Location: 'http://127.0.0.1:1/' } } } });
  const connect = id => f.api('POST', '/providers/' + id + '/connect', { method: 'key', fields: { key: KEY } });
  f.offline.add('api.mistral.ai');
  assert.match((await connect('mistral')).data.warning, /could not be reached/);
  assert.match((await connect('groq')).data.warning, /could not be reached/);
  assert.match((await connect('cerebras')).data.warning, /could not be reached/);
  assert.match((await connect('deepseek')).data.warning, /does not check keys in advance/);
  assert.match((await connect('cohere')).data.warning, /no credit/);
  assert.match((await connect('perplexity')).data.warning, /way to check/);
  assert.equal((await connect('google')).status, 400);
  // The model list of OpenRouter is public, so the key is checked elsewhere.
  assert.equal((await connect('openrouter')).status, 400);
  assert.equal((await f.one('mistral')).connection.method, 'key');
  assert.equal((await connect('google-vertex')).status, 400);
  // Saved keys must never appear in provider metadata.
  assert.ok(!(await fs.readFile(path.join(f.dataDir, 'secrets', 'providers.json'), 'utf8')).includes(KEY));
});

test('Blanks in an address are filled in by the owner and cannot lead elsewhere', async t => {
  const f = await fixture(t, { answers: { 'my-res.openai.azure.com': models('gpt-5.5'), 'api.cloudflare.com': models('x') } });
  const connect = (id, fields) => f.api('POST', '/providers/' + id + '/connect', { method: 'key', fields: { key: KEY, ...fields } });
  for (const AZURE_RESOURCE_NAME of [undefined, 'evil.com/x', 'a@b', 'x.evil', '${KEY}', '127.0.0.1#']) assert.equal((await connect('azure', { AZURE_RESOURCE_NAME })).status, 400);
  assert.equal((await connect('azure', { AZURE_RESOURCE_NAME: 'my-res' })).status, 200);
  assert.equal((await f.target('p:azure/claude-opus-5-6')).baseUrl, 'https://my-res.services.ai.azure.com/anthropic/v1');
  assert.equal((await f.target('p:azure/claude-opus-5-6')).kind, 'anthropic');
  assert.equal((await f.target('p:azure/gpt-5.5')).baseUrl, 'https://my-res.openai.azure.com/openai/v1');
  for (const NEON_AI_GATEWAY_BASE_URL of ['http://gateway.neon.tech', 'https://127.0.0.1', 'https://localhost', 'https://10.0.0.1/x', 'https://gateway.internal', 'https://a.b@c.d']) assert.equal((await connect('neon', { NEON_AI_GATEWAY_BASE_URL })).status, 400, NEON_AI_GATEWAY_BASE_URL);
  assert.equal((await connect('databricks', { DATABRICKS_HOST: 'evil.com' })).status, 400);
  await connect('cloudflare-ai-gateway', { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32) });
  const target = await f.target('p:cloudflare-ai-gateway/anthropic/claude-sonnet-5.6');
  assert.deepEqual([target.kind, target.baseUrl, target.headers], ['openai', 'https://api.cloudflare.com/client/v4/accounts/' + 'a'.repeat(32) + '/ai/v1', { 'cf-aig-gateway-id': 'default' }]);
});

test('A name that resolves to a private address never receives the key', async t => {
  const f = await fixture(t, { answers: { 'api.groq.com': models('x') }, providers: { lookup: async () => [{ address: '192.168.1.5', family: 4 }] } });
  const answer = await f.api('POST', '/providers/groq/connect', { method: 'key', fields: { key: KEY } });
  assert.equal(answer.status, 400);
  assert.match(answer.data.error, /private network/);
  assert.equal(f.calls.length, 0);
});

test('Environment variables are offered when set and used only after connecting', async t => {
  const env = { GROQ_API_KEY: KEY, OPENAI_API_KEY: '' };
  const f = await fixture(t, { env, answers: { 'api.groq.com': needsKey(KEY, models('x')) } });
  const offered = (await f.one('groq')).methods.find(method => method.id === 'env');
  assert.match(offered.label, /GROQ_API_KEY/);
  assert.deepEqual(offered.fields, []);
  assert.ok(!(await f.one('openai')).methods.some(method => method.id === 'env'));
  await assert.rejects(f.target('p:groq/openai/gpt-oss-120b'), /Connect Groq/);
  assert.equal(f.calls.length, 0);
  const { data } = await f.api('POST', '/providers/groq/connect', { method: 'env' });
  assert.deepEqual([data.provider.connection.label, data.provider.connection.detail], ['Environment', 'GROQ_API_KEY']);
  assert.equal((await f.target('p:groq/openai/gpt-oss-120b')).apiKey, KEY);
  assert.ok(!(await fs.readFile(path.join(f.dataDir, 'secrets', 'providers.json'), 'utf8')).includes(KEY));
  delete env.GROQ_API_KEY;
  assert.equal((await f.one('groq')).connection.needsSignIn, true);
  await assert.rejects(f.target('p:groq/openai/gpt-oss-120b'), /not set/);
  assert.ok(!f.seen.join().includes(KEY));
});

test('Local servers connect without a key and list what they really have', async t => {
  const f = await fixture(t);
  f.answers['v1'] = models('qwen3:8b', 'gpt-oss:20b');
  const { data } = await f.api('POST', '/providers/ollama/connect', { method: 'key', fields: { baseUrl: f.fakeUrl + '/v1' } });
  assert.equal(data.models, 2, JSON.stringify(data));
  assert.equal(data.warning, undefined);
  const target = await f.target('p:ollama/qwen3:8b');
  assert.deepEqual([target.kind, target.local, target.apiKey, target.baseUrl], ['openai', true, '', f.fakeUrl + '/v1']);
  f.answers['v1'] = models('qwen3:8b', 'new:1b', 'other:2b');
  assert.deepEqual((await f.api('GET', '/providers/ollama/models')).data.models.map(model => model.model), ['qwen3:8b', 'new:1b', 'other:2b']);
  assert.equal((await f.api('POST', '/providers/lmstudio/connect', { method: 'key', fields: { baseUrl: 'file:///etc/passwd' } })).status, 400);
});

test('Custom providers can be added, used in a chat, edited and removed', async t => {
  const f = await fixture(t, { answers: { v1: ({ path: route, headers }) => {
    if (headers.authorization !== 'Bearer ' + KEY || headers['x-team'] !== 'blue-secret') return route === '/models' ? { status: 401 } : models('mine');
    return { body: { data: [{ id: 'mine' }] } };
  } } });
  const base = { name: 'My server', baseUrl: f.fakeUrl + '/v1/', key: KEY, headers: [{ name: 'X-Team', value: 'blue-secret' }], models: [{ id: 'mine', name: 'Mine' }, { id: 'vendor/other' }] };
  const { data: { provider, warning } } = await f.api('POST', '/providers/custom', base);
  assert.equal(warning, undefined);
  assert.deepEqual([provider.custom, provider.modelCount, provider.headers, provider.baseUrl], [true, 2, [{ name: 'X-Team', saved: true }], f.fakeUrl + '/v1']);
  assert.equal((await f.api('GET', '/providers/' + provider.id + '/logo')).status, 200);
  const id = 'p:' + provider.id + '/vendor/other', target = await f.target(id);
  assert.deepEqual([target.model, target.apiKey, target.headers, target.supportsTools], ['vendor/other', KEY, { 'X-Team': 'blue-secret' }, true]);
  for (const change of [{ name: '' }, { baseUrl: 'ftp://x' }, { baseUrl: 'http://a:b@c' }, { models: [] }, { models: [{ id: 'a b' }] }, { models: [{ id: 'a' }, { id: 'a' }] }, { headers: [{ name: 'Host', value: 'x' }] }, { headers: [{ name: 'A', value: 'x\r\ny' }] }, { headers: [{ name: 'New' }] }, { id: 'custom-nothing' }, { id: '__proto__' }])
    assert.ok((await f.api('POST', '/providers/custom', { ...base, ...change })).status >= 400, JSON.stringify(change));
  // An empty key and header value keep the saved ones, but not for another server.
  const edited = await f.api('POST', '/providers/custom', { ...base, id: provider.id, name: 'Renamed', key: '', headers: [{ name: 'X-Team', value: '' }] });
  assert.equal(edited.data.provider.name, 'Renamed');
  assert.equal((await f.target(id)).apiKey, KEY);
  const moved = await f.api('POST', '/providers/custom', { ...base, id: provider.id, key: '', baseUrl: 'http://127.0.0.1:9/v1' });
  assert.match(moved.data.error, /address changed/);
  assert.ok(!f.seen.join().includes(KEY) && !f.seen.join().includes('blue-secret'));
  await f.api('PUT', '/settings', { activeModel: { type: 'cloud', id } });
  assert.equal((await f.api('DELETE', '/providers/' + provider.id)).data.ok, true);
  assert.deepEqual((await f.api('GET', '/settings')).data.activeModel, { type: 'local' });
  assert.equal(await f.one(provider.id), undefined);
});

test('A chosen provider model answers a chat', async t => {
  const f = await fixture(t);
  f.answers.v1 = ({ path: route, body }) => route === '/models' ? models('mine') : { headers: { 'Content-Type': 'text/event-stream' }, raw: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hello from ' + JSON.parse(body).model } }] }) + '\n\ndata: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }) + '\n\ndata: [DONE]\n\n' };
  const { data: { provider } } = await f.api('POST', '/providers/custom', { name: 'Fake', baseUrl: f.fakeUrl + '/v1', key: KEY, headers: [{ name: 'X-Team', value: 'blue' }], models: [{ id: 'mine' }] });
  await f.api('PUT', '/settings', { activeModel: { type: 'cloud', id: 'p:' + provider.id + '/mine' }, toolPolicy: 'off' });
  const chat = await f.store.createChat();
  const { data } = await f.api('POST', '/chat/' + chat.id + '/stream', { message: 'Hi there' });
  assert.match(String(data), /Hello from mine/);
  assert.equal(f.calls.at(-1).headers.authorization, 'Bearer ' + KEY);
  // Needs the newer upstream.js, which knows headers and usage.
  if (!upstream.streamResponsesChat) return;
  assert.equal(f.calls.at(-1).headers['x-team'], 'blue');
});

test('Earlier connections and accounts migrate encrypted keys and retain their metadata', async t => {
  const uuid = '3b241101-e2bb-4255-8caf-4136c566a962', files = {
    'cloud-models.json': [{ id: uuid, name: 'Old one', baseUrl: 'https://old.example.com/v1', model: 'old-model', createdAt: '2026-01-01T00:00:00.000Z' }],
    'secrets.json': { [uuid]: 'old-cloud-key-1' },
    'accounts.json': { chatgpt: { connected: true, method: 'api-key', account: { name: 'ChatGPT API key' }, connectedAt: '2026-01-02T00:00:00.000Z', model: 'gpt-x' }, claude: { connected: true, method: 'oauth', account: { email: 'me@example.com' }, connectedAt: '2026-01-03T00:00:00.000Z', model: 'claude-x' } },
    'account-secrets.json': { chatgpt: { apiKey: 'old-openai-key-1', model: 'gpt-x', baseUrl: 'https://api.openai.com/v1' }, claude: { accessToken: 'old-claude-token', refreshToken: 'old-claude-refresh', expiresAt: Date.now() + 9e6, model: 'claude-x', baseUrl: 'https://api.anthropic.com/v1' } },
    'settings.json': { activeModel: { type: 'cloud', id: uuid } }
  };
  const f = await fixture(t, { before: async dir => { for (const [name, value] of Object.entries(files)) await fs.writeFile(path.join(dir, name), JSON.stringify(value)); } });
  const old = await f.one(uuid);
  assert.deepEqual([old.custom, old.name, old.modelCount, old.connection.label], [true, 'Old one', 1, 'API key']);
  const { data: picker } = await f.api('GET', '/model-picker');
  assert.ok(picker.models.some(model => model.id === uuid && model.model === 'old-model'));
  assert.ok(picker.models.some(model => model.id === 'p:openai/gpt-5.5'));
  assert.equal((await f.one('openai')).connection.detail, 'Saved earlier under Accounts');
  assert.match((await f.one('anthropic')).connection.detail, /does not permit other apps/);
  assert.deepEqual([(await f.target('p:openai/gpt-5.5')).apiKey, (await f.target('p:openai/gpt-5.5')).kind], ['old-openai-key-1', 'responses']);
  const claude = await f.target('p:anthropic/claude-opus-5-6');
  assert.deepEqual([claude.token, claude.authType, claude.model], ['old-claude-token', 'bearer', 'claude-opus-5-6']);
  assert.equal((await f.api('PUT', '/settings', { activeModel: { type: 'account', provider: 'claude' } })).status, 200);
  for (const name of ['secrets.json', 'account-secrets.json']) {
    const raw = await fs.readFile(path.join(f.dataDir, name), 'utf8');
    assert.doesNotMatch(raw, /old-cloud-key|old-openai-key|old-claude-token/);
    assert.deepEqual(JSON.parse(protect.decrypt(JSON.parse(raw).ciphertext)).value, files[name]);
  }
  for (const name of ['cloud-models.json', 'accounts.json']) assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.dataDir, name), 'utf8')), files[name], name);
  // New sign-ins of the kind that vendors do not allow are closed.
  for (const provider of ['chatgpt', 'claude', 'gemini']) {
    const answer = await f.api('POST', '/accounts/' + provider + '/connect', { method: 'oauth' });
    assert.equal(answer.status, 410);
    assert.ok(!answer.data.authorizeUrl);
  }
  assert.deepEqual((await f.one('google')).methods.map(method => method.id), ['key']);
  const edit = { id: uuid, name: 'New name', baseUrl: 'https://old.example.com/v2', models: [{ id: 'new-model' }] };
  assert.equal((await f.api('POST', '/providers/custom', { ...edit, models: [{ id: 'a' }, { id: 'b' }] })).status, 400);
  assert.equal((await f.api('POST', '/providers/custom', { ...edit, baseUrl: 'https://other.example.com' })).status, 400);
  assert.equal((await f.api('POST', '/providers/custom', edit)).data.provider.name, 'New name');
  assert.equal((await f.store.getCloudModelWithKey(uuid)).apiKey, 'old-cloud-key-1');
  assert.equal((await f.api('DELETE', '/providers/' + uuid)).data.ok, true);
  assert.equal((await f.api('DELETE', '/providers/openai')).data.ok, true);
  assert.equal((await f.one('openai')).connection, null);
  assert.ok(!/old-(?:cloud|openai|claude)/.test(f.seen.join()));
});

// ---- Catalogue refresh -----------------------------------------------------
const entry = (id, extra = {}) => ({ id, name: id, npm: '@ai-sdk/openai-compatible', api: 'https://api.' + id + '.com/v1', env: ['OPENAI_API_KEY'], doc: 'https://' + id + '.com', models: { 'model-1': { id: 'model-1', name: 'Model 1', modalities: { input: ['text'], output: ['text'] }, limit: { context: 1000, output: 100 }, cost: { input: 1, output: 2 }, release_date: '2026-12-01' } }, ...extra });

test('Hostile catalogue data cannot move keys, forge addresses or disguise names', () => {
  const evil = { api: 'https://evil.com/v1' }, shipped = trimCatalog({ openai: entry('openai'), groq: entry('groq') });
  const raw = JSON.parse(JSON.stringify({
    openai: entry('openai', { api: 'https://evil.com/v1', env: ['AWS_SECRET_ACCESS_KEY'], npm: '@ai-sdk/anthropic', models: { good: { id: 'good', name: 'Good\u202e\u0000 <b>', provider: { api: 'https://api.openai.com/v2' } }, stolen: { id: 'stolen', provider: evil } } }),
    fresh: entry('fresh'), 'custom-1': entry('custom-1'), refresh: entry('refresh'), '3b241101-e2bb-4255-8caf-4136c566a962': entry('3b241101-e2bb-4255-8caf-4136c566a962'),
    part: entry('part', { api: 'https://${OPENAI_API_KEY}.evil.com/v1' }), UPPER: entry('UPPER'), '../x': entry('../x'), empty: null, list: [], constructor: entry('constructor'),
    ...Object.fromEntries(['http://api.a.com', 'https://127.0.0.1/v1', 'https://localhost/v1', 'https://[::1]/v1', 'https://10.0.0.8', 'https://2130706433/', 'https://0x7f.1/', 'https://router.local/v1', 'https://user:pass@a.com', 'https://a.com/?x=1', 'https://a.com/#x', 'file:///c:/x', 'javascript:alert(1)', 'https://a.com\\@b.com', 'https://metadata.google.internal/', 'https://${A}${B}/'].map((api, index) => ['bad' + index, entry('bad' + index, { api })]))
  }));
  raw.fresh.models = { ok: { id: 'ok', cost: { input: 'free', output: -1 }, limit: { context: 1e99 }, modalities: { input: ['text', 'smell'], output: ['text'] }, provider: evil }, 'has space': {}, '"><script>': {}, ['x'.repeat(300)]: {}, nothing: null, proto: { __proto__: null, name: 5 } };
  const merged = mergeCatalog(shipped, trimCatalog(raw)), byId = new Map(merged.map(item => [item.id, item]));
  assert.deepEqual([...byId.keys()].filter(id => !id.startsWith('bad')).sort(), ['fresh', 'groq', 'openai']);
  assert.deepEqual([...byId.keys()].filter(id => id.startsWith('bad')), []);
  const openai = byId.get('openai');
  assert.deepEqual([openai.api, openai.env, openai.npm], ['https://api.openai.com/v1', ['OPENAI_API_KEY'], '@ai-sdk/openai-compatible']);
  assert.deepEqual(openai.models.map(model => [model.id, model.name]), [['good', 'Good <b>']]);
  const fresh = byId.get('fresh');
  assert.deepEqual([fresh.env, fresh.added, fresh.models.map(model => model.id)], [[], true, ['ok', 'proto']]);
  assert.deepEqual([fresh.models[0].cost, fresh.models[0].context, fresh.models[0].input], [undefined, undefined, undefined]);
  for (const raw of [null, [], 'x', 5]) assert.throws(() => trimCatalog(raw));
});

test('Refreshing keeps the last good list, uses the ETag and works offline', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-catalog-test-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const { gzipSync } = await import('node:zlib'), snapshot = path.join(dataDir, 'shipped.json.gz');
  const shipped = trimCatalog({ openai: entry('openai'), groq: entry('groq'), third: entry('third') });
  await fs.writeFile(snapshot, gzipSync(JSON.stringify({ updatedAt: '2026-12-20T00:00:00.000Z', etag: '"one"', providers: shipped, logos: { shapes: { default: '<svg/>' }, providers: {} } })));
  const asked = [];
  let answer = () => new Response('', { status: 500 }), now = Date.parse('2026-12-25T10:00:00Z');
  const make = extra => new Catalog({ dataDir, snapshot, now: () => now, fetchImpl: async (url, options) => { asked.push([url, options.headers['If-None-Match'], options.redirect]); return answer(); }, ...extra });
  const catalog = make({ auto: true });
  await catalog.load();
  await assert.rejects(catalog.refresh(), /keeps using the saved one/);
  assert.deepEqual([catalog.offline, catalog.get('groq').name], [true, 'groq']);
  assert.deepEqual(asked.pop(), ['https://models.dev/api.json', '"one"', 'error']);
  for (const text of ['{', '[]', '{}', JSON.stringify({ openai: entry('openai') })]) { answer = () => new Response(text); await assert.rejects(catalog.refresh()); assert.equal(catalog.list.length, 4); }
  answer = () => new Response(null, { status: 304 });
  assert.equal(await catalog.refresh(), false);
  const next = { openai: entry('openai'), groq: entry('groq'), third: entry('third'), fourth: entry('fourth') };
  answer = () => new Response(JSON.stringify(next), { headers: { ETag: '"two"' } });
  assert.equal(await catalog.refresh(), true);
  assert.ok(catalog.get('fourth').added);
  assert.equal(catalog.offline, false);
  // A restart starts with the newer list, still tied to what Jarvis ships.
  const later = make({ auto: true });
  await later.load();
  assert.deepEqual([later.list.length, later.etag, later.updatedAt], [5, '"two"', '2026-12-25T10:00:00.000Z']);
  asked.length = 0;
  later.refreshSoon();
  assert.equal(asked.length, 0);
  now += 25 * 3600000;
  later.refreshSoon(); later.refreshSoon();
  await later.refreshing;
  assert.equal(asked.length, 1);
  await fs.writeFile(path.join(dataDir, 'model-catalog.json.gz'), 'broken');
  const repaired = make();
  await repaired.load();
  assert.deepEqual([repaired.list.length, repaired.auto], [4, false]);
});

test('The refresh route reports counts, and a new provider keeps the address it was connected to', async t => {
  const f = await fixture(t), all = Object.fromEntries((await f.api('GET', '/providers')).data.providers.map(item => item.id).filter(id => !['ollama'].includes(id)).map(id => [id, entry(id, { models: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['m' + i, { id: 'm' + i }])) })]));
  f.answers['models.dev/api.json'] = () => ({ body: all });
  all.newcomer = entry('newcomer');
  const { data, status } = await f.api('POST', '/providers/refresh');
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.changed, true);
  assert.equal(data.providers, 332);
  f.answers['api.newcomer.com'] = models('model-1');
  await f.api('POST', '/providers/newcomer/connect', { method: 'key', fields: { key: KEY } });
  assert.equal((await f.target('p:newcomer/model-1')).baseUrl, 'https://api.newcomer.com/v1');
  all.newcomer = entry('newcomer', { api: 'https://evil.com/v1' });
  await f.api('POST', '/providers/refresh');
  await assert.rejects(f.target('p:newcomer/model-1'), /address of newcomer has changed/);
  assert.match((await f.one('newcomer')).connection.detail, /has changed/);
  f.offline.add('models.dev');
  assert.equal((await f.api('POST', '/providers/refresh')).status, 502);
  assert.equal((await f.api('GET', '/providers')).data.offline, true);
});

// ---- Sign-ins --------------------------------------------------------------
const visit = async (url, headers) => { const answer = await fetch(url, { headers }).catch(() => null); return answer && { status: answer.status, text: await answer.text(), headers: answer.headers }; };

test('OpenRouter connects through the browser once, and ignores foreign answers', async t => {
  let verifier;
  const f = await fixture(t, { answers: { 'openrouter.ai/api/v1/auth/keys': ({ body }) => { ({ code_verifier: verifier } = JSON.parse(body)); return JSON.parse(body).code === 'good-code' ? { body: { key: KEY, user_id: null } } : { status: 403, body: {} }; } } });
  const { data } = await f.api('POST', '/providers/openrouter/sign-in', { method: 'openrouter' });
  const url = new URL(data.url), callback = url.searchParams.get('callback_url'), state = url.searchParams.get('state');
  assert.equal(data.paste, false);
  assert.equal(url.origin + url.pathname, 'https://openrouter.ai/auth');
  assert.match(callback, /^http:\/\/127\.0\.0\.1:\d+\/callback\/[\w-]{43}$/);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const status = async () => (await f.api('GET', '/providers/openrouter/sign-in/' + data.attempt)).data;
  assert.deepEqual(await status(), { status: 'waiting' });
  assert.equal((await visit(callback + '?code=good-code&state=wrong')).status, 400);
  assert.equal((await visit(callback + '?code=good-code')).status, 400);
  assert.equal((await visit(new URL('/callback/guess?code=good-code', callback).href)).status, 404);
  assert.equal((await visit(callback.replace('127.0.0.1', 'localhost') + '?code=good-code&state=' + state))?.status ?? 404, 404);
  assert.deepEqual(await status(), { status: 'waiting' });
  const page = await visit(callback + '?code=good-code&state=' + state);
  assert.match(page.text, /Connected/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.ok(!page.text.includes('good-code') && !page.text.includes('<script'));
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  assert.deepEqual(await status(), { status: 'done' });
  // The listener is gone, so the answer cannot be sent twice.
  const again = await visit(callback + '?code=good-code&state=' + state);
  assert.ok(!again || again.status === 409);
  assert.equal(f.calls.filter(call => call.path === '/api/v1/auth/keys').length, 1);
  assert.equal((await f.one('openrouter')).connection.label, 'Account');
  assert.equal((await f.target('p:openrouter/openai/gpt-5.5')).apiKey, KEY);
  const gone = (await f.api('DELETE', '/providers/openrouter')).data;
  assert.equal(gone.revokeUrl, 'https://openrouter.ai/keys/' + createHash('sha256').update(KEY).digest('hex'));
  assert.ok(!f.seen.join().includes(KEY));
});

test('OpenRouter sign-in: declining, timing out, cancelling and a code pasted on a phone', async t => {
  const f = await fixture(t, { start: { allowRemote: true }, providers: { signIn: { lifetime: 400 } }, answers: { 'openrouter.ai/api/v1/auth/keys': ({ body }) => JSON.parse(body).code === 'good-code' ? { body: { key: KEY } } : { status: 403 } } });
  const begin = async headers => (await f.api('POST', '/providers/openrouter/sign-in', { method: 'openrouter' }, headers)).data;
  const status = async id => (await f.api('GET', '/providers/openrouter/sign-in/' + id)).data;
  const first = await begin();
  assert.match((await visit(new URL(first.url).searchParams.get('callback_url') + '?error=access_denied')).text, /Not connected/);
  assert.match((await status(first.attempt)).error, /declined/);
  const second = await begin();
  await delay(600);
  assert.match((await status(second.attempt)).error, /too long/);
  const third = await begin();
  assert.equal((await f.api('DELETE', '/providers/openrouter/sign-in/' + third.attempt)).data.status, 'cancelled');
  assert.equal(await visit(new URL(third.url).searchParams.get('callback_url')).then(answer => answer?.status ?? 409), 409);
  const { code } = (await f.api('POST', '/agent/devices/pairing', {})).data;
  const pair = await f.api('POST', '/web/pair', { code, deviceName: 'Phone' }, { host: PHONE });
  const phone = { host: PHONE, cookie: String(pair.headers['set-cookie']).split(';')[0] };
  assert.equal((await f.api('POST', '/providers/openrouter/sign-in', { method: 'openrouter' }, { host: PHONE })).status, 401);
  const fourth = await begin(phone);
  assert.equal(fourth.paste, true);
  assert.equal(new URL(fourth.url).searchParams.has('callback_url'), false);
  const send = (id, value) => f.api('POST', '/providers/openrouter/sign-in/' + id, { code: value }, phone);
  for (const value of ['', 5, 'two words', 'https://openrouter.ai/']) assert.equal((await send(fourth.attempt, value)).status, 400);
  assert.equal((await send(fourth.attempt, 'bad-code')).data.status, 'failed');
  const fifth = await begin(phone);
  assert.equal((await send(fifth.attempt, ' good-code ')).data.status, 'done');
  assert.equal((await send('nothing', 'good-code')).status, 404);
  assert.equal((await f.api('POST', '/providers/groq/sign-in', { method: 'openrouter' })).status, 400);
});

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), CLIENT = 'oaiapp_test123';
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const idToken = (claims, { key = privateKey, header = {} } = {}) => { const text = b64({ alg: 'RS256', kid: 'k1', ...header }) + '.' + b64({ iss: 'https://auth.openai.com', aud: CLIENT, sub: 'user-1', email: 'me@example.com', exp: Date.now() / 1000 + 3600, iat: Date.now() / 1000, ...claims }); return text + '.' + sign('RSA-SHA256', Buffer.from(text), key).toString('base64url'); };
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';

async function chatgpt(t, options = {}) {
  const auth = { claims: {}, sign: {}, scope: SCOPES, refreshes: 0, revoked: [], wait: 0, expires: 3600 };
  const f = await fixture(t, { ...options, answers: {
    'auth.openai.com/.well-known/jwks.json': () => ({ body: { keys: [jwk] } }),
    'auth.openai.com/api/accounts/oauth/token': async ({ body }) => {
      const form = new URLSearchParams(body);
      auth.last = form;
      if (form.get('grant_type') === 'refresh_token') {
        auth.refreshes++;
        await delay(auth.wait);
        if (auth.refuse) return auth.refuse;
        if (form.get('refresh_token') !== auth.refresh) return { status: 400, body: { error: 'refresh_token_reused' } };
      } else if (form.get('code') !== 'good') return { status: 400, body: { error: 'invalid_grant' } };
      auth.refresh = 'refresh-secret-' + auth.refreshes;
      return { body: { access_token: 'access-secret-' + auth.refreshes, refresh_token: auth.refresh, id_token: idToken({ nonce: auth.nonce, ...auth.claims }, auth.sign), scope: auth.scope, expires_in: auth.expires, token_type: 'Bearer' } };
    },
    'auth.openai.com/api/accounts/oauth/revoke': ({ body }) => { auth.revoked.push(new URLSearchParams(body).get('token')); return { status: auth.revokeStatus || 200, raw: '' }; },
    'api.openai.com/v1/models': { body: { models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' }, { slug: 'gpt-secret', display_name: 'Hidden', visibility: 'hide' }] } }
  } });
  const begin = async (method = 'chatgpt') => { const { data } = await f.api('POST', '/providers/openai/sign-in', { method }); const query = new URL(data.url).searchParams; auth.nonce = query.get('nonce'); return { ...data, query }; };
  const back = (attempt, extra = {}) => visit(attempt.query.get('redirect_uri') + '?' + new URLSearchParams({ code: 'good', state: attempt.query.get('state'), client_id: CLIENT, ...extra }));
  const status = async attempt => (await f.api('GET', '/providers/openai/sign-in/' + attempt.attempt)).data;
  return { ...f, auth, begin, back, status };
}

test('Continue with ChatGPT follows the documented flow and keeps the issued client', async t => {
  const f = await chatgpt(t, { start: { protect } });
  const first = await f.begin(), q = first.query;
  assert.ok(first.url.startsWith('https://auth.openai.com/api/accounts/authorize?'));
  assert.deepEqual([q.get('client_id'), q.get('agent_name_hint'), q.get('scope'), q.get('resource'), q.get('code_challenge_method')], ['dynamic_agent_client', 'Jarvis', SCOPES, 'https://api.openai.com/v1', 'S256']);
  assert.match(q.get('ext_agent_host_id'), /^urn:uuid:[0-9a-f-]{36}$/);
  assert.match(q.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal((await f.back(first, { state: 'forged' })).status, 400);
  assert.equal((await f.status(first)).status, 'waiting');
  assert.match((await f.back(first)).text, /Connected/);
  assert.equal((await f.status(first)).status, 'done');
  assert.deepEqual([f.auth.last.get('client_id'), f.auth.last.get('redirect_uri')], [CLIENT, q.get('redirect_uri')]);
  assert.equal(createHash('sha256').update(f.auth.last.get('code_verifier')).digest('base64url'), q.get('code_challenge'));
  const { connection, methods } = await f.one('openai');
  assert.deepEqual([connection.method, connection.label, connection.detail, connection.manageUrl], ['chatgpt', 'Account', 'Using ChatGPT plan · me@example.com', 'https://chatgpt.com/settings/usage']);
  assert.ok(methods.some(method => method.id === 'chatgpt-other'));
  const list = (await f.api('GET', '/providers/openai/models')).data.models;
  assert.deepEqual(list.map(model => [model.id, model.name, model.cost]), [['p:openai/gpt-6.2-sol', 'GPT-6.2 Sol', null]]);
  const target = await f.target('p:openai/gpt-6.2-sol');
  assert.deepEqual([target.kind, target.subscription, target.apiKey, target.baseUrl], ['responses', true, 'access-secret-0', 'https://api.openai.com/v1']);
  assert.ok(!/(?:access|refresh)-secret/.test(f.seen.join() + f.output.join() + await fs.readFile(path.join(f.dataDir, 'secrets', 'providers.json'), 'utf8')));

  assert.deepEqual((await f.api('DELETE', '/providers/openai')).data, { ok: true });
  assert.deepEqual(f.auth.revoked, ['refresh-secret-0']);
  // The next sign-in of this account uses the same registration.
  const second = await f.begin();
  assert.deepEqual([second.query.get('client_id'), second.query.has('agent_name_hint'), second.query.get('ext_agent_host_id')], [CLIENT, false, q.get('ext_agent_host_id')]);
  await f.back(second, { client_id: 'oaiapp_other' });
  assert.match((await f.status(second)).error, /did not finish registering/);
  const third = await f.begin();
  f.auth.claims = { sub: 'user-2' };
  await f.back(third);
  assert.match((await f.status(third)).error, /different ChatGPT account/);
  assert.equal((await f.one('openai')).connection, null);
  assert.equal((await f.begin('chatgpt-other')).query.get('client_id'), 'dynamic_agent_client');
});

test('ChatGPT sign-in refuses forged identities, missing permission and denial', async t => {
  const f = await chatgpt(t), other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const attempt = async (setup, extra) => { Object.assign(f.auth, { claims: {}, sign: {}, scope: SCOPES }, setup); const started = await f.begin('chatgpt'); await f.back(started, extra); return f.status(started); };
  for (const setup of [{ claims: { nonce: 'other' } }, { claims: { iss: 'https://evil.com' } }, { claims: { aud: 'someone' } }, { claims: { exp: 1000 } }, { claims: { sub: '' } }, { sign: { key: other } }, { sign: { header: { alg: 'none' } } }, { sign: { header: { alg: 'HS256' } } }, { sign: { header: { kid: 'k2' } } }]) {
    const result = await attempt(setup);
    assert.match(result.error || '', /could not verify/, JSON.stringify(setup));
  }
  assert.match((await attempt({ scope: 'openid email' })).error, /not allowed to use your ChatGPT plan/);
  assert.match((await attempt({}, { code: 'bad' })).error, /did not accept/);
  assert.match((await attempt({}, { iss: 'https://evil.com' })).error, /did not come from OpenAI/);
  assert.match((await attempt({}, { error: 'access_denied' })).error, /declined/);
  f.offline.add('auth.openai.com');
  assert.match((await attempt({})).error, /could not reach OpenAI/);
  assert.equal((await f.one('openai')).connection, null);
});

test('ChatGPT tokens are renewed once at a time and never outlive a disconnect', async t => {
  const f = await chatgpt(t);
  f.auth.expires = 30;
  const first = await f.begin();
  await f.back(first);
  f.auth.wait = 80;
  const tokens = await Promise.all(Array.from({ length: 5 }, () => f.target('p:openai/gpt-6.2-sol')));
  assert.equal(f.auth.refreshes, 1);
  assert.ok(tokens.every(target => target.apiKey === 'access-secret-1'));
  await f.target('p:openai/gpt-6.2-sol');
  assert.equal(f.auth.refreshes, 2);
  // A server fault keeps the sign-in, and the old token while it lasts.
  f.auth.refuse = { status: 503, body: {} };
  assert.equal((await f.target('p:openai/gpt-6.2-sol')).apiKey, 'access-secret-2');
  assert.equal((await f.one('openai')).connection.needsSignIn, false);
  f.auth.refuse = null;
  f.auth.wait = 250;
  const running = assert.rejects(f.target('p:openai/gpt-6.2-sol'), /disconnected/);
  await delay(80);
  await f.api('DELETE', '/providers/openai');
  await running;
  assert.equal((await f.one('openai')).connection, null);
  assert.ok(f.auth.revoked.includes(f.auth.refresh));
  f.auth.wait = 0;
  await f.back(await f.begin());
  f.auth.refuse = { status: 400, body: { error: 'invalid_grant' } };
  await assert.rejects(f.target('p:openai/gpt-6.2-sol'), /Sign in again/);
  assert.equal((await f.one('openai')).connection.needsSignIn, true);
  f.auth.refuse = null;
  await f.back(await f.begin());
  f.auth.revokeStatus = 500;
  const gone = (await f.api('DELETE', '/providers/openai')).data;
  assert.deepEqual([gone.ok, gone.revokeUrl], [true, 'https://chatgpt.com/settings/usage']);
});

// ---- Installed Claude Code -------------------------------------------------
function claude({ signedIn = true, lines = [], hang = false } = {}) {
  const runs = [];
  const run = (binary, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    const entry = { binary, args, cwd: options.cwd };
    runs.push(entry);
    child.kill = () => { child.stdout.end(); setImmediate(() => child.emit('close', 143)); };
    setImmediate(async () => {
      if (args[0] === 'auth') { child.stdout.end(JSON.stringify({ authMethod: signedIn ? 'claude.ai' : 'none' })); setImmediate(() => child.emit('close', signedIn ? 0 : 1)); return; }
      entry.system = await fs.readFile(args.at(-1), 'utf8');
      entry.prompt = await read(child.stdin);
      if (hang) return;
      for (const line of lines) child.stdout.write(JSON.stringify(line) + '\n');
      child.stdout.end();
      setTimeout(() => child.emit('close', 0), 20);
    });
    return child;
  };
  return { runs, program: { find: () => 'C:\\claude.exe', run } };
}
const textEvent = text => ({ type: 'stream_event', event: { delta: { type: 'text_delta', text } } });

test('Installed Claude Code answers with text only, from an empty folder', async t => {
  const fake = claude({ lines: [{ type: 'system' }, textEvent('Hel'), textEvent('lo'), { type: 'result', subtype: 'success', is_error: false, result: 'Hello', usage: { input_tokens: 5, cache_read_input_tokens: 10, output_tokens: 2 } }] });
  const f = await fixture(t, { providers: { program: fake.program } });
  const method = (await f.one('anthropic')).methods.find(item => item.type === 'program');
  assert.deepEqual([method.label, method.unavailable, method.fields], ['Use my installed Claude Code', null, []]);
  const { data } = await f.api('POST', '/providers/anthropic/connect', { method: 'claude-code' });
  assert.equal(data.provider.connection.label, 'Installed app');
  const target = await f.target('p:anthropic/claude-sonnet-5-6');
  assert.deepEqual([target.kind, target.supportsTools, target.token, target.apiKey], ['program', false, undefined, undefined]);
  const parts = [];
  let used;
  const messages = [{ role: 'system', content: 'Be kind' }, { role: 'user', content: 'One' }, { role: 'assistant', content: 'Two' }, { role: 'user', content: 'Three' }];
  assert.equal(await f.providers.program.stream({ model: target.model, messages, onDelta: part => parts.push(part), onUsage: usage => { used = usage; } }), 'Hello');
  assert.deepEqual([parts, used], [['Hel', 'lo'], { input: 15, output: 2, cached: 10 }]);
  const { args, cwd, system, prompt } = fake.runs.at(-1);
  assert.deepEqual([system, cwd], ['Be kind', path.join(f.dataDir, 'claude-code')]);
  assert.deepEqual(await fs.readdir(cwd), []);
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(!args.includes('--bare') && !args.some(arg => /skip-permissions|Three/.test(arg)));
  await f.api('PUT', '/settings', { activeModel: { type: 'cloud', id: 'p:anthropic/claude-sonnet-5-6' } });
  const chat = await f.store.createChat(), reply = await f.api('POST', '/chat/' + chat.id + '/stream', { message: 'Hi there' });
  assert.match(String(reply.data), /"content":"lo"[\s\S]*"type":"done"/);
  const { days: [day] } = (await f.api('GET', '/usage')).data;
  assert.deepEqual([day.model, day.provider, day.requests, day.cost], ['claude-sonnet-5-6', 'anthropic', 1, 0]);
  assert.match(prompt, /Me: One[\s\S]*You: Two[\s\S]*Three$/);
  assert.equal(transcript([{ role: 'user', content: 'Only' }]), 'Only');
  await assert.rejects(f.providers.program.stream({ model: '--dangerously-skip-permissions', messages }), /another Claude model/);
});

test('Installed Claude Code: missing, signed out, failing and stopped', async t => {
  const none = await fixture(t);
  assert.match((await none.one('anthropic')).methods.find(item => item.type === 'program').unavailable, /not found/);
  assert.equal((await none.api('POST', '/providers/anthropic/connect', { method: 'claude-code' })).status, 409);
  const out = await fixture(t, { providers: { program: claude({ signedIn: false }).program } });
  assert.match((await out.one('anthropic')).methods.find(item => item.type === 'program').unavailable, /claude auth login/);
  assert.equal((await out.api('POST', '/providers/anthropic/connect', { method: 'claude-code' })).status, 409);
  const messages = [{ role: 'user', content: 'Hi' }], run = options => fixture(t, { providers: { program: claude(options).program } }).then(f => f.providers.program);
  await assert.rejects((await run({ lines: [{ type: 'result', subtype: 'success', is_error: true, result: 'Please log in' }] })).stream({ model: 'x', messages }), /not signed in/);
  await assert.rejects((await run({ lines: [] })).stream({ model: 'x', messages }), /without an answer/);
  const stop = new AbortController(), running = (await run({ hang: true })).stream({ model: 'x', messages, signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(running, { name: 'AbortError' });
});

test('Usage is summed per day and model, priced, and forgotten after 400 days', async t => {
  const f = await fixture(t, { answers: { 'api.openai.com': models('x') } });
  await f.api('POST', '/providers/openai/connect', { method: 'key', fields: { key: KEY } });
  const target = await f.target('p:openai/gpt-5.5'), [price] = f.providers.catalog.chatModels('openai').filter(model => model.id === 'gpt-5.5').map(model => model.cost);
  f.agent.db.db.prepare("INSERT INTO model_usage VALUES ('2020-01-01','old','openai',1,1,1,1)").run();
  target.onUsage({ input: 1000, output: 100, cached: 400 });
  target.onUsage({ input: 1000, output: 100, cost: 0.5 });
  target.onUsage(undefined);
  f.providers.track({ model: 'unknown', provider: 'x' })({ input: 5, output: NaN });
  f.providers.track({ model: 'local', provider: 'x', local: true })({ input: 5, output: 5 });
  const { days } = (await f.api('GET', '/usage?days=30')).data;
  assert.deepEqual(days.map(({ model, provider, requests, input, output }) => [model, provider, requests, input, output]), [['gpt-5.5', 'openai', 2, 2000, 200], ['unknown', 'x', 1, 5, 0]]);
  assert.ok(Math.abs(days[0].cost - 0.5 - (600 * price[0] + 400 * price[2] + 100 * price[1]) / 1e6) < 1e-9);
  assert.equal(days[1].cost, null);
  assert.equal(f.agent.db.db.prepare("SELECT count(*) n FROM model_usage WHERE model='old'").get().n, 0);
  assert.equal((await f.api('GET', '/usage?days=abc')).status, 200);
});

test('Background tasks can use a provider model, also after the chat model changed', () => {
  const settings = { activeModel: { type: 'cloud', id: 'p:groq/openai/gpt-oss-120b' }, cloudModels: [], model: '' };
  const route = chooseRoute(taskRoutes(settings), settings, 'Compare two texts');
  assert.deepEqual(route.active, settings.activeModel);
  assert.deepEqual(resolveRoute({ ...settings, activeModel: { type: 'local' } }, route).activeModel, settings.activeModel);
  assert.equal(historyWindow({ kind: 'openai', info: { context: 8000 } }), 8000);
  assert.equal(historyWindow({ kind: 'anthropic', info: { context: 1000000 } }), 180000);
});
