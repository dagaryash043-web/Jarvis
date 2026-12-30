import { isLocalUrl } from '../store.js';
import { UpstreamError, describeNetworkError, errorInfo, failure, hide, hostOf, localFailure, serverName } from './errors.js';
import { linkedSignal, withHeaders } from './http.js';

const text = value => (typeof value === 'string' && value.trim() ? value : '');

// [{id}], {data:[…]}, {models:[…]}, {result:[…]}, plain names, or an object
// with the IDs as keys.
function modelList(data, google) {
  const nested = [data, data?.data, data?.models, data?.data?.models, data?.result, data?.items].find(Array.isArray);
  const keyed = !nested && [data?.data, data?.models].find(value => value && typeof value === 'object');
  const raw = nested || (keyed ? Object.entries(keyed).map(([id, entry]) => ({ id, ...(entry && typeof entry === 'object' ? entry : {}) })) : []);
  const seen = new Set();
  return raw.map(entry => {
    if (typeof entry === 'string') return { id: entry, name: entry };
    // ChatGPT plans list models under "slug" and mark the ones not to show.
    if (!entry || typeof entry !== 'object' || text(entry.visibility) && entry.slug && entry.visibility !== 'list') return null;
    const id = text(entry.id) || text(entry.slug) || text(entry.name) || text(entry.model);
    if (!id) return null;
    const name = text(entry.display_name) || text(entry.displayName) || text(entry.name) || id;
    return { id: google ? id.replace(/^models\//, '') : id, name, ...(typeof entry.owned_by === 'string' ? { ownedBy: entry.owned_by } : {}) };
  }).filter(model => model?.id && !seen.has(model.id) && seen.add(model.id));
}

export async function listModels({ baseUrl, apiKey = '', headers, protocol = 'openai', authType, signal }) {
  const claude = protocol === 'anthropic', local = !claude && isLocalUrl(baseUrl), name = serverName(baseUrl);
  const secrets = [apiKey, ...Object.values(headers || {}).map(String)].filter(Boolean);
  const auth = claude ? {
    'anthropic-version': '2023-06-01',
    ...(!apiKey ? {} : authType === 'bearer' ? { Authorization: 'Bearer ' + apiKey, 'anthropic-beta': 'oauth-2025-04-20' } : { 'x-api-key': apiKey })
  } : apiKey ? { Authorization: 'Bearer ' + apiKey } : {};
  let sent;
  try { sent = withHeaders({ Accept: 'application/json', ...auth }, headers); } catch {
    throw new UpstreamError('The key or a header for ' + name + ' contains characters that cannot be sent. Copy it again.', { code: 'key' });
  }
  const page = async query => {
    const link = linkedSignal(signal, 10000);
    try {
      let response, body;
      try {
        response = await fetch(baseUrl.replace(/\/+$/, '') + '/models' + query, { headers: sent, redirect: 'error', signal: link.signal });
        body = await response.text();
      } catch (error) {
        throw new UpstreamError(hide(describeNetworkError(error, baseUrl), secrets), { code: error?.name === 'AbortError' ? 'timeout' : 'network' });
      }
      if (!response.ok) {
        if (local) throw localFailure(response, body.slice(0, 300));
        const info = errorInfo(body.slice(0, 200000));
        if (response.status === 404) throw new UpstreamError(name + ' has no model list at this address. Check the server address in Settings. (HTTP 404)', { code: 'model', upstreamStatus: 404 });
        throw failure(response.status, info, { name, model: '', secrets, signIn: authType === 'bearer', hasKey: !!apiKey || secrets.length > 0 });
      }
      try { return JSON.parse(body); } catch { throw new UpstreamError(local ? 'The model server did not return valid JSON for /models' : name + ' did not return a model list. Check the server address in Settings.', { code: 'request' }); }
    } finally { link.done(); }
  };
  if (!claude) return modelList(await page(''), hostOf(baseUrl).endsWith('googleapis.com'));
  const models = new Map(), asked = new Set();
  for (let after = ''; models.size < 5000 && !asked.has(after);) {
    asked.add(after);
    const data = await page('?limit=1000' + (after ? '&after_id=' + encodeURIComponent(after) : ''));
    for (const model of modelList(data)) models.set(model.id, model);
    if (!data?.has_more || !text(data.last_id)) break;
    after = data.last_id;
  }
  return [...models.values()];
}

export async function testConnection(options) {
  try {
    const models = await listModels(options);
    return { ok: true, models: models.map(model => model.id), count: models.length };
  } catch (error) {
    return { ok: false, error: error.message || 'Connection failed' };
  }
}
