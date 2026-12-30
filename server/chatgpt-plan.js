import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { HttpError } from './store.js';

// "Continue with ChatGPT", written from OpenAI's public documentation at
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
// Each installation gets its own client ID, so nothing here is a secret.
const ISSUER = 'https://auth.openai.com', RESOURCE = 'https://api.openai.com/v1';
const TOKEN = ISSUER + '/api/accounts/oauth/token', REVOKE = ISSUER + '/api/accounts/oauth/revoke';
const FIRST_TIME = 'dynamic_agent_client', PLAN = 'chatgpt.tokens.use.direct';
const SCOPE = 'openid profile email offline_access resource.invoke ' + PLAN;
export const USAGE_URL = 'https://chatgpt.com/settings/usage';
const ENDED = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused', 'invalid_client']);
const AGAIN = 'Your ChatGPT sign-in has ended. Sign in again under Settings > Providers.';

export const random = () => randomBytes(32).toString('base64url');
export const challengeOf = verifier => createHash('sha256').update(verifier).digest('base64url');
const validClient = id => typeof id === 'string' && /^[\w.-]{4,200}$/.test(id) && id !== FIRST_TIME;
const part = value => { try { return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); } catch { return null; } };
const label = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, 200) : '';

export class ChatGptPlan {
  constructor({ vault, fetchImpl = fetch, now = Date.now }) {
    Object.assign(this, { vault, fetchImpl, now, keys: null, refreshing: new Map() });
  }

  get registration() { return this.vault.data.registrations.at(-1) || null; }

  begin({ redirectUri, another = false }) {
    const saved = another ? null : this.registration;
    const flow = { redirectUri, clientId: saved?.clientId || null, subject: saved?.subject || null, state: random(), nonce: random(), verifier: random() };
    const url = new URL(ISSUER + '/api/accounts/authorize');
    url.search = new URLSearchParams({
      client_id: flow.clientId || FIRST_TIME, ...(!flow.clientId && { agent_name_hint: 'Jarvis' }),
      ext_agent_host_id: this.vault.data.hostId, response_type: 'code', redirect_uri: redirectUri, scope: SCOPE, resource: RESOURCE,
      state: flow.state, nonce: flow.nonce, code_challenge: challengeOf(flow.verifier), code_challenge_method: 'S256'
    });
    return { flow, url: url.href };
  }

  async post(url, fields) {
    return this.fetchImpl(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(), redirect: 'error', signal: AbortSignal.timeout(20000) });
  }

  // The callback has already been matched to this attempt by its state.
  async finish(flow, params) {
    if (params.get('iss') && params.get('iss') !== ISSUER) throw new HttpError(400, 'The answer did not come from OpenAI. Start the sign-in again.');
    const issued = params.get('client_id');
    if (flow.clientId ? issued && issued !== flow.clientId : !validClient(issued)) throw new HttpError(400, 'OpenAI did not finish registering Jarvis. Start the sign-in again.');
    const clientId = flow.clientId || issued;
    // Keep the ID first. A failed exchange must not register Jarvis twice.
    if (!flow.clientId) {
      flow.clientId = clientId;
      await this.vault.update(data => { data.registrations = [...data.registrations.filter(item => item.clientId !== clientId), { clientId, subject: null, email: '' }].slice(-10); });
    }
    let response, answer;
    try {
      response = await this.post(TOKEN, { grant_type: 'authorization_code', client_id: clientId, code: params.get('code'), code_verifier: flow.verifier, redirect_uri: flow.redirectUri, resource: RESOURCE });
      answer = await response.json();
    } catch { throw new HttpError(502, 'Jarvis could not reach OpenAI to finish the sign-in. Check your connection and start again.'); }
    if (!response.ok || typeof answer?.access_token !== 'string' || !answer.access_token) throw new HttpError(400, 'OpenAI did not accept the sign-in. Start again.');
    const person = await this.identity(answer.id_token, clientId, flow.nonce);
    if (flow.subject && flow.subject !== person.sub) {
      await this.revoke({ refreshToken: answer.refresh_token }, clientId);
      throw new HttpError(400, 'That was a different ChatGPT account. Choose “Use another ChatGPT account” to switch.');
    }
    if (!String(answer.scope || '').split(' ').includes(PLAN)) {
      await this.revoke({ refreshToken: answer.refresh_token }, clientId);
      throw new HttpError(400, 'Jarvis was not allowed to use your ChatGPT plan. Start again and allow it, or connect an API key.');
    }
    const secret = this.secret(answer, {});
    const models = await this.models(secret.accessToken).catch(() => null);
    const email = label(person.email);
    await this.vault.update(data => {
      data.registrations = [...data.registrations.filter(item => item.clientId !== clientId), { clientId, subject: person.sub, email }].slice(-10);
      data.connections.openai = { id: randomUUID(), method: 'chatgpt', addedAt: new Date(this.now()).toISOString(), clientId, subject: person.sub, email,
        models, modelsAt: models ? this.now() : 0, secret: this.vault.seal(secret) };
    });
  }

  secret(answer, before) {
    const life = Number(answer.expires_in) > 0 ? Number(answer.expires_in) : 3600, early = answer.earliest_refresh_at;
    const earliest = typeof early === 'number' ? early * (early < 1e12 ? 1000 : 1) : Date.parse(early);
    return { accessToken: answer.access_token, refreshToken: typeof answer.refresh_token === 'string' && answer.refresh_token || before.refreshToken || '',
      expiresAt: this.now() + life * 1000, earliest: Number.isFinite(earliest) ? earliest : 0 };
  }

  // Checks the signature and every claim that ties the token to this attempt.
  async identity(token, clientId, nonce) {
    const wrong = () => new HttpError(400, 'Jarvis could not verify the answer from OpenAI. Start the sign-in again.');
    const [head, body, signature, more] = String(token || '').split('.'), header = part(head || ''), claims = part(body || '');
    if (!signature || more !== undefined || header?.alg !== 'RS256' || typeof header.kid !== 'string' || !claims) throw wrong();
    const find = () => this.keys?.find(key => key.kid === header.kid && key.kty === 'RSA');
    if (!find()) {
      try {
        const response = await this.fetchImpl(ISSUER + '/.well-known/jwks.json', { redirect: 'error', signal: AbortSignal.timeout(15000) });
        this.keys = response.ok ? (await response.json()).keys.filter(key => key && typeof key === 'object') : [];
      } catch { throw new HttpError(502, 'Jarvis could not reach OpenAI to verify the sign-in. Check your connection and start again.'); }
    }
    let good = false;
    try { good = verify('RSA-SHA256', Buffer.from(head + '.' + body), createPublicKey({ key: find(), format: 'jwk' }), Buffer.from(signature, 'base64url')); } catch { /* unknown or broken key */ }
    const audience = [claims.aud].flat(), seconds = this.now() / 1000;
    if (!good || claims.iss !== ISSUER || !audience.includes(clientId) || (audience.length > 1 && claims.azp !== clientId) ||
        !(claims.exp > seconds - 60) || claims.iat > seconds + 300 || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub) throw wrong();
    return claims;
  }

  // A current access token. Refresh tokens work once, so only one refresh runs
  // at a time and everyone else waits for it.
  async access() {
    const saved = this.vault.data.connections.openai;
    if (saved?.method !== 'chatgpt') throw new HttpError(409, 'Connect ChatGPT under Settings > Providers first.');
    if (saved.needsSignIn) throw new HttpError(401, AGAIN);
    const secret = this.vault.open(saved);
    if (!secret?.accessToken) throw new HttpError(401, 'The saved ChatGPT sign-in cannot be read. Sign in again under Settings > Providers.');
    const left = secret.expiresAt - this.now();
    if (left > 5 * 60000 || (left > 60000 && secret.earliest > this.now())) return secret.accessToken;
    if (!this.refreshing.has(saved.id)) this.refreshing.set(saved.id, this.refresh(saved, secret).finally(() => this.refreshing.delete(saved.id)));
    try { return await this.refreshing.get(saved.id); }
    catch (error) {
      // OpenAI may be briefly unreachable while the old token still works.
      if (!error.ended && secret.expiresAt - this.now() > 10000) return secret.accessToken;
      throw error;
    }
  }

  async refresh(saved, secret) {
    const current = data => data.connections.openai?.id === saved.id ? data.connections.openai : null;
    const end = async () => {
      await this.vault.update(data => { const item = current(data); if (item) { item.needsSignIn = true; delete item.secret; } });
      throw Object.assign(new HttpError(401, AGAIN), { ended: true });
    };
    if (!secret.refreshToken) return end();
    let response, answer;
    try {
      response = await this.post(TOKEN, { grant_type: 'refresh_token', client_id: saved.clientId, refresh_token: secret.refreshToken, resource: RESOURCE });
      answer = await response.json().catch(() => null);
    } catch { throw new HttpError(502, 'Jarvis could not reach OpenAI to renew your ChatGPT sign-in. Check your connection and try again.'); }
    if (!response.ok || typeof answer?.access_token !== 'string') {
      const code = typeof answer?.error === 'string' ? answer.error : answer?.error?.code;
      if (response.status < 500 && ENDED.has(code)) return end();
      throw new HttpError(502, 'OpenAI could not renew your ChatGPT sign-in right now. Try again in a minute.');
    }
    const next = this.secret(answer, secret);
    const kept = await this.vault.update(data => { const item = current(data); if (item) item.secret = this.vault.seal(next); return !!item; });
    if (kept) return next.accessToken;
    // Disconnected in the meantime: the new tokens must not live on.
    await this.revoke(next, saved.clientId);
    throw Object.assign(new HttpError(409, 'ChatGPT was disconnected.'), { ended: true });
  }

  // true when OpenAI confirmed that the sign-in is gone.
  async revoke({ refreshToken }, clientId) {
    if (!refreshToken) return true;
    for (let round = 0; round < 2; round++) {
      try {
        const response = await this.fetchImpl(REVOKE, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }).toString(), redirect: 'error', signal: AbortSignal.timeout(5000) });
        await response.body?.cancel();
        if (response.ok) return true;
        if (response.status < 500) return false;
      } catch { /* once more */ }
    }
    return false;
  }

  // Which models this ChatGPT account may use. The list differs from the API's.
  async models(token) {
    const response = await this.fetchImpl(RESOURCE + '/models', { headers: { Accept: 'application/json', Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error('HTTP ' + response.status); }
    const { models } = await response.json();
    return models.filter(item => item?.visibility === 'list' && typeof item.slug === 'string' && /^[\w.:-]{1,120}$/.test(item.slug)).slice(0, 200)
      .map(item => ({ id: item.slug, name: label(item.display_name) || item.slug }));
  }

  async updateModels() {
    const saved = this.vault.data.connections.openai, models = await this.models(await this.access());
    if (models.length) await this.vault.update(data => { const item = data.connections.openai; if (item?.id === saved.id) Object.assign(item, { models, modelsAt: this.now() }); });
  }
}
