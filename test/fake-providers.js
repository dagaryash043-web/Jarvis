// A small stand-in for the provider routes (.work/CONTRACT.md, part C), so the
// screens can be tested without any service, key or sign-in.
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2 22 20H2Z"/></svg>';
const key = (name, extra = {}) => ({ id: 'key', type: 'key', label: 'API key', description: 'Create a key in your ' + name + ' account and paste it here.', keyUrl: 'https://keys.example/' + name.toLowerCase(), ...extra, fields: [...extra.fields || [], { name: 'key', label: name + ' API key', hint: '', value: '', secret: true, optional: false }] });
const provider = (id, name, note, popular, methods, more = {}) => ({ id, name, note, popular, modelCount: 6, doc: 'https://docs.example/' + id, supported: true, reason: '', connection: null, methods, ...more });

export function catalogue() {
  const popular = [
    provider('openai', 'OpenAI', 'GPT models. Use your ChatGPT plan or a key.', 1, [{ id: 'chatgpt', type: 'browser', label: 'Continue with ChatGPT', description: 'Uses your ChatGPT plan.', fields: [] }, key('OpenAI')]),
    provider('anthropic', 'Anthropic', 'Claude models.', 2, [{ id: 'claude-code', type: 'program', label: 'Claude Code on this PC', description: 'Uses the Claude Code you are signed in to.', command: 'claude auth login', unavailable: 'Claude Code is installed but nobody is signed in. Run the command once, then check again.', fields: [] }, key('Anthropic')]),
    provider('google', 'Google', 'Gemini models with a free allowance.', 3, [key('Google')]),
    provider('openrouter', 'OpenRouter', 'One key for hundreds of models, some of them free.', 4, [{ id: 'oauth', type: 'browser', label: 'Sign in with OpenRouter', description: 'Creates a key for Jarvis in your account.', fields: [] }, key('OpenRouter')]),
    provider('azure', 'Azure', 'Models in your own Azure resource.', 5, [key('Azure', { fields: [{ name: 'resource', label: 'Resource name', hint: 'The first part of your Azure address.', value: '', secret: false, optional: false }] })]),
    provider('groq', 'Groq', 'Very quick answers from open models.', 6, [key('Groq')])
  ];
  const rest = Array.from({ length: 326 }, (_, i) => provider('service-' + i, ['Alpha', 'Beam', 'Cedar', 'Delta', 'Ember', 'Fjord'][i % 6] + ' ' + (i + 1), '', null, i === 5 ? [] : [key('Service ' + i)], i === 5 ? { supported: false, reason: 'It uses a protocol Jarvis cannot speak yet.' } : {}));
  return [...popular, ...rest];
}

export function makeModels(id, name, n) {
  const families = ['Swift', 'Maple', 'Orion', 'Quartz', 'Harbor'];
  return Array.from({ length: n }, (_, i) => ({
    id: 'p:' + id + '/' + families[i % 5].toLowerCase() + '-' + (i + 1), provider: id, providerName: name, model: families[i % 5].toLowerCase() + '-' + (i + 1), name: families[i % 5] + ' ' + (i + 1), family: families[i % 5],
    context: [128000, 200000, 1048576][i % 3], output: 32000, input: i % 2 ? ['text'] : ['text', 'image', 'pdf'], cost: i % 4 ? { input: 0.25 * (i % 7 + 1), output: 1.5 * (i % 5 + 1) } : { input: 0, output: 0 },
    reasoning: i % 3 === 0, tools: true, free: i % 4 === 0, status: i % 9 === 4 ? 'beta' : null, released: '2026-' + String(12 - i % 12).padStart(2, '0') + '-01', latest: i < 2, shown: i % 10 !== 9, favourite: false
  }));
}

export async function fakeProviders(target, { connected = {}, modelsEach = 6 } = {}) {
  const db = { providers: catalogue(), favourites: [], recent: [], hidden: new Map(), override: null, visionModel: undefined, calls: [], signIns: new Map(), delay: 0, fail: {}, local: [] };
  for (const [id, label] of Object.entries(connected)) {
    let item = db.providers.find(entry => entry.id === id);
    if (!item) db.providers.push(item = provider(id, id, '', null, [key(id)]));
    item.connection = { method: 'key', label, detail: label === 'Account' ? 'me@example.org' : 'Key ends in 1234', addedAt: Date.now(), needsSignIn: false };
    item.modelCount = typeof modelsEach === 'number' ? modelsEach : modelsEach[id];
  }
  const modelsOf = item => makeModels(item.id, item.name, item.modelCount).map(model => ({ ...model, shown: db.hidden.has(model.id) ? !db.hidden.get(model.id) : model.shown, favourite: db.favourites.includes(model.id) }));
  const join = (item, method, label) => { item.connection = { method, label, detail: label === 'Account' ? 'me@example.org' : 'Key ends in 1234', addedAt: Date.now(), needsSignIn: false }; };
  // Connections made by hand in earlier versions are part of the same list.
  const clouds = async route => (await (await fetch(new URL('/api/settings', route.request().url()))).json()).cloudModels;
  const cloudView = item => provider(item.id, item.name, '', null, [], { custom: true, baseUrl: item.baseUrl, headers: [], modelCount: 1, connection: { method: 'custom', label: 'API key', detail: item.baseUrl, addedAt: item.createdAt, needsSignIn: false } });
  const cloudModel = item => ({ ...makeModels(item.id, item.name, 1)[0], id: item.id, model: item.model, name: item.name, free: false, cost: null, latest: false, shown: true });

  await target.route('**/api/settings', async route => {
    const request = route.request(), body = request.method() === 'PUT' ? request.postDataJSON() : null;
    if (body) db.calls.push(['settings', body]);
    if (body && db.fail.settings) return route.fulfill({ status: 400, json: { error: db.fail.settings } });
    const p = String(body?.activeModel?.id).startsWith('p:');
    if (p) { db.override = body.activeModel; db.recent = [body.activeModel.id, ...db.recent.filter(id => id !== body.activeModel.id)]; }
    else if (body?.activeModel) db.override = null;
    const rest = { ...body };
    if (p) delete rest.activeModel;
    const response = await route.fetch(body ? { postData: JSON.stringify(rest) } : {});
    const json = await response.json();
    if (response.ok() && db.override) json.activeModel = db.override;
    return route.fulfill({ response, json });
  });
  await target.route('**/api/usage**', route => {
    const days = Number(new URL(route.request().url()).searchParams.get('days')), list = [];
    for (let i = 0; i < Math.min(days, 25); i += 1) {
      const date = new Date(); date.setDate(date.getDate() - i);
      const day = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
      if (i % 4 !== 3) list.push({ day, model: 'Maple 2', provider: 'OpenAI', requests: 4 + i, input: 21000 * (i % 6 + 1), output: 5200 * (i % 3 + 1), cost: 0.07 * (i % 6 + 1) });
      if (i % 5 === 0) list.push({ day, model: 'Swift 1', provider: 'OpenRouter', requests: 2, input: 9000, output: 800, cost: null });
    }
    return db.fail.usage ? route.fulfill({ status: 404, json: { error: 'Not found' } }) : route.fulfill({ json: { days: db.fail.noUsage ? [] : list } });
  });
  await target.route('**/api/model-picker', async route => {
    if (route.request().method() === 'PUT') {
      const { favourite, shown } = route.request().postDataJSON();
      db.calls.push(['picker', { favourite, shown }]);
      if (db.fail.picker) return route.fulfill({ status: 500, json: { error: db.fail.picker } });
      if (favourite) db.favourites = favourite.on ? [...db.favourites, favourite.id] : db.favourites.filter(id => id !== favourite.id);
      if (shown) for (const id of shown.ids) db.hidden.set(id, !shown.on);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: { models: [...db.providers.filter(item => item.connection).flatMap(modelsOf), ...(await clouds(route)).map(cloudModel)], favourites: db.favourites, recent: db.recent, local: db.local, current: db.override || { type: 'local' } } });
  });
  await target.route(url => url.pathname.startsWith('/api/providers'), async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method(), [id, action, attempt] = url.pathname.split('/').slice(3).map(decodeURIComponent);
    const json = (value, status = 200) => route.fulfill({ status, json: value }), item = db.providers.find(entry => entry.id === id);
    if (action === 'logo') return route.fulfill({ contentType: 'image/svg+xml', body: LOGO });
    if (method !== 'GET') db.calls.push([method + ' ' + url.pathname, request.postDataJSON?.()]);
    if (!id) return db.fail.list ? json({ error: db.fail.list }, 500) : json({ providers: [...(await clouds(route)).map(cloudView), ...db.providers], updatedAt: Date.now(), offline: false });
    if (id === 'refresh') return json({ updatedAt: Date.now(), providers: db.providers.length, models: 2000, changed: true });
    if (id === 'custom') {
      const body = request.postDataJSON(), old = db.providers.find(entry => entry.id === body.id);
      const made = provider(body.id || body.name.toLowerCase().replace(/\W+/g, '-'), body.name, '', null, [], { custom: true, baseUrl: body.baseUrl, models: body.models, headers: body.headers, modelCount: body.models.length });
      join(made, 'custom', body.key || old ? 'API key' : 'Other');
      if (old) db.providers.splice(db.providers.indexOf(old), 1);
      db.providers.push(made);
      return json({ provider: made });
    }
    const cloud = !item && (await clouds(route)).find(entry => entry.id === id);
    if (cloud && method === 'DELETE') { await fetch(new URL('/api/cloud-models/' + id, url), { method }); return json({ ok: true }); }
    if (cloud) return json({ models: [cloudModel(cloud)] });
    if (!item) return json({ error: 'Unknown provider' }, 404);
    if (method === 'DELETE' && !action) { item.connection = null; if (db.override?.id.startsWith('p:' + id + '/')) db.override = null; return json({ ok: true, revokeUrl: 'https://keys.example/revoke' }); }
    if (action === 'models') return json({ models: modelsOf(item) });
    if (action === 'connect') {
      const { fields } = request.postDataJSON();
      if (db.delay) await new Promise(resolve => setTimeout(resolve, db.delay));
      if (fields.key !== 'good-key') return json({ error: item.name + ' did not accept this key. Check that you copied all of it.' }, 400);
      join(item, 'key', 'API key');
      return json({ provider: item, models: item.modelCount });
    }
    if (action === 'sign-in' && !attempt) { const made = String(db.signIns.size + 1); db.signIns.set(made, { status: 'waiting' }); return json({ attempt: made, url: 'https://signin.example/start?n=' + made, code: db.userCode, paste: db.paste === true }); }
    if (action === 'sign-in') {
      const session = db.signIns.get(attempt);
      if (method === 'DELETE') session.status = 'cancelled';
      if (method === 'POST') { if (request.postDataJSON().code !== 'right-code') return json({ error: 'This code does not fit. Copy it again.' }, 400); session.status = 'done'; }
      if (session.status === 'done') join(item, 'browser', 'Account');
      return json(session);
    }
    return json({ error: 'Not found' }, 404);
  });
  return db;
}
