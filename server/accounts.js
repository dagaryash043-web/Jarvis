import { credentialFile } from './credential-file.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, validateBaseUrl } from './store.js';

const PROVIDER_ORDER = ['chatgpt', 'claude', 'gemini'];

export const PROVIDERS = {
  chatgpt: {
    id: 'chatgpt',
    name: 'ChatGPT',
    vendor: 'OpenAI',
    description: 'Connect an OpenAI API key. To use your ChatGPT plan, open Settings > Providers.',
    oauth: {
      tokenUrl: 'https://auth.openai.com/oauth/token',
      revokeUrl: 'https://auth.openai.com/oauth/revoke',
      clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
      bodyFormat: 'json'
    }
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    vendor: 'Anthropic',
    description: 'Connect an Anthropic API key.',
    oauth: {
      tokenUrl: 'https://platform.claude.com/v1/oauth/token',
      clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
      bodyFormat: 'json'
    }
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    vendor: 'Google',
    description: 'Connect a Gemini API key.',
    oauth: {
      tokenUrl: 'https://oauth2.googleapis.com/token',
      bodyFormat: 'form'
    }
  }
};

function decodeJwt(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return {};
    const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const data = JSON.parse(json);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function claim(claims, key) {
  if (!claims || typeof claims !== 'object') return undefined;
  if (Object.hasOwn(claims, key)) return claims[key];
  const nested = claims['https://api.openai.com/auth'];
  if (nested && typeof nested === 'object' && Object.hasOwn(nested, key)) return nested[key];
  return undefined;
}

function accountFromTokens(provider, tokens, existing = {}) {
  const claims = { ...decodeJwt(tokens.id_token), ...decodeJwt(tokens.access_token) };
  const account = { ...(existing || {}) };
  const email = claims.email || tokens.email || tokens.account?.email_address || tokens.account?.email;
  if (typeof email === 'string' && email.includes('@')) account.email = email.slice(0, 200);
  const name = claims.name || tokens.name || tokens.account?.name;
  if (typeof name === 'string' && name.trim()) account.name = name.trim().slice(0, 120);
  const plan = claim(claims, 'chatgpt_plan_type') || claims.plan || tokens.plan;
  if (typeof plan === 'string' && plan.trim()) account.plan = plan.trim().slice(0, 60);
  const accountId = claim(claims, 'chatgpt_account_id') || claims.sub || tokens.account_id;
  if (typeof accountId === 'string' && accountId) account.accountId = accountId.slice(0, 200);
  return account;
}

function cleanModel(value, fallback) {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  if (text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new HttpError(400, 'Model id must be at most 200 characters');
  }
  return text;
}

function defaultModel(provider, method) {
  if (provider === 'chatgpt') {
    if (method === 'oauth') return process.env.JARVIS_CHATGPT_MODEL || 'gpt-6.2-sol';
    return process.env.JARVIS_CHATGPT_MODEL || 'gpt-6-luna';
  }
  if (provider === 'claude') return process.env.JARVIS_CLAUDE_MODEL || 'claude-sonnet-5-6';
  if (provider === 'gemini') return process.env.JARVIS_GEMINI_MODEL || 'gemini-helium';
  return '';
}

function defaultBaseUrl(provider) {
  if (provider === 'chatgpt') return process.env.JARVIS_OPENAI_BASE_URL || 'https://api.openai.com/v1';
  if (provider === 'claude') return process.env.JARVIS_ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1';
  if (provider === 'gemini') return process.env.JARVIS_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai';
  return '';
}

/**
 * Account connections for ChatGPT, Claude and Gemini.
 * Public metadata lives in data/accounts.json. Tokens and API keys live in
 * encrypted data/account-secrets.json and are never returned by any API.
 */
export class Accounts {
  constructor({ dataDir, protect, endpoints = {}, fetchImpl = fetch, now = () => Date.now() } = {}) {
    if (!dataDir) throw new Error('Accounts requires a dataDir');
    this.dataDir = path.resolve(dataDir);
    this.accountsFile = path.join(this.dataDir, 'accounts.json');
    this.credentials = credentialFile(path.join(this.dataDir, 'account-secrets.json'), protect);
    this.endpoints = endpoints && typeof endpoints === 'object' ? endpoints : {};
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.refreshing = new Map();
    this.writeQueue = Promise.resolve();
  }

  oauthConfig(providerId) {
    const base = PROVIDERS[providerId]?.oauth;
    if (!base) return null;
    const override = this.endpoints[providerId] || {};
    return { ...base, ...override };
  }

  async readMeta() {
    try {
      const data = JSON.parse(await fs.readFile(this.accountsFile, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  readSecrets() { return this.credentials.read(); }

  enqueueWrite(task) {
    const run = this.writeQueue.then(task, task);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async writeJson(file, value, mode = 0o600) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode });
    try {
      await fs.rename(tmp, file);
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
      await fs.rm(file, { force: true });
      await fs.rename(tmp, file);
    }
  }

  async writeMeta(meta) {
    await this.enqueueWrite(() => this.writeJson(this.accountsFile, meta, 0o600));
  }

  async writeSecrets(secrets) {
    await this.enqueueWrite(() => this.credentials.write(secrets));
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const meta = await this.readMeta();
    const secrets = await this.readSecrets();
    await this.writeMeta(meta);
    if (!Object.keys(secrets).length) await this.writeSecrets({});
  }

  requireProvider(providerId) {
    const provider = PROVIDERS[providerId];
    if (!provider) throw new HttpError(404, 'Unknown account provider');
    return provider;
  }

  async publicAccount(providerId, meta, secrets) {
    const provider = PROVIDERS[providerId];
    const record = meta[providerId] && typeof meta[providerId] === 'object' ? meta[providerId] : null;
    const secret = secrets[providerId] && typeof secrets[providerId] === 'object' ? secrets[providerId] : null;
    const connected = !!(record?.connected && secret && (secret.apiKey || secret.accessToken || secret.refreshToken));
    return {
      provider: providerId,
      name: provider.name,
      vendor: provider.vendor,
      description: provider.description,
      methods: ['apiKey'],
      connected,
      method: connected ? record.method : null,
      account: connected
        ? {
            email: record.account?.email || '',
            name: record.account?.name || '',
            plan: record.account?.plan || ''
          }
        : { email: '', name: '', plan: '' },
      connectedAt: connected ? record.connectedAt || null : null,
      expiresAt: connected && secret.expiresAt ? new Date(secret.expiresAt).toISOString() : null,
      expired: connected && secret.expiresAt ? secret.expiresAt <= this.now() : false,
      hasRefreshToken: connected ? !!secret.refreshToken : false,
      model: connected ? secret.model || record.model || defaultModel(providerId, record.method) : defaultModel(providerId, 'oauth'),
      defaultBaseUrl: defaultBaseUrl(providerId),
      pending: null
    };
  }

  async list() {
    const meta = await this.readMeta();
    const secrets = await this.readSecrets();
    const accounts = [];
    for (const providerId of PROVIDER_ORDER) {
      accounts.push(await this.publicAccount(providerId, meta, secrets));
    }
    return accounts;
  }

  async getPublic(providerId) {
    this.requireProvider(providerId);
    const meta = await this.readMeta();
    const secrets = await this.readSecrets();
    return this.publicAccount(providerId, meta, secrets);
  }

  // Nothing can be waiting any more, see startOAuth.
  cancelPending() {}
  cancelAllPending() {}

  tokenRequestBody(oauth, fields) {
    if (oauth.bodyFormat === 'form') {
      return {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(fields).toString()
      };
    }
    return {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(fields)
    };
  }

  async tokenRequest(providerId, fields, label) {
    const oauth = this.oauthConfig(providerId);
    const request = this.tokenRequestBody(oauth, fields);
    let response;
    try {
      response = await this.fetchImpl(oauth.tokenUrl, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: AbortSignal.timeout(20000)
      });
    } catch {
      throw new Error(label + ' could not reach ' + PROVIDERS[providerId].vendor + ' to finish sign-in. Check your connection and try again.');
    }
    let data = null;
    const text = await response.text().catch(() => '');
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!response.ok || !data || typeof data.access_token !== 'string' || !data.access_token) {
      const detail =
        (data && (data.error_description || (typeof data.error === 'string' ? data.error : data.error?.message))) ||
        ('HTTP ' + response.status);
      throw new Error(label + ' failed (' + String(detail).slice(0, 240) + ').');
    }
    return data;
  }

  async saveOAuthTokens(providerId, tokens, previousSecret = {}) {
    const provider = PROVIDERS[providerId];
    const method = 'oauth';
    const meta = await this.readMeta();
    const secrets = await this.readSecrets();
    const expiresIn = Number(tokens.expires_in);
    const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? this.now() + expiresIn * 1000 : null;
    const refreshToken =
      typeof tokens.refresh_token === 'string' && tokens.refresh_token ? tokens.refresh_token : previousSecret.refreshToken || '';
    const idToken = typeof tokens.id_token === 'string' ? tokens.id_token : previousSecret.idToken || '';
    const account = accountFromTokens(providerId, { ...tokens, id_token: idToken }, meta[providerId]?.account || {});
    const model = previousSecret.model || meta[providerId]?.model || defaultModel(providerId, method);
    secrets[providerId] = {
      accessToken: tokens.access_token,
      refreshToken,
      idToken,
      expiresAt,
      tokenType: typeof tokens.token_type === 'string' ? tokens.token_type : 'Bearer',
      scope: typeof tokens.scope === 'string' ? tokens.scope : undefined,
      model,
      baseUrl: providerId === 'claude' ? previousSecret.baseUrl || defaultBaseUrl(providerId) : undefined,
      accountId: account.accountId || previousSecret.accountId || ''
    };
    meta[providerId] = {
      connected: true,
      method,
      account: { email: account.email || '', name: account.name || '', plan: account.plan || '', accountId: account.accountId || '' },
      connectedAt: meta[providerId]?.connectedAt && meta[providerId]?.method === method ? meta[providerId].connectedAt : new Date(this.now()).toISOString(),
      model
    };
    await this.writeSecrets(secrets);
    await this.writeMeta(meta);
    return meta[providerId];
  }

  // New connections start in Settings > Providers. Legacy Gemini sessions
  // need a new API key at expiry unless the host supplies its own OAuth client.
  async startOAuth(providerId) {
    const { name } = this.requireProvider(providerId);
    throw new HttpError(410, providerId === 'chatgpt'
      ? 'Sign in with “Continue with ChatGPT” under Settings > Providers.'
      : name + ' accounts cannot be used in other apps. Connect an API key' + (providerId === 'claude' ? ', or use your installed Claude Code under Settings > Providers.' : '.'));
  }
  async exchangeManualCode(providerId) { return this.startOAuth(providerId); }

  async connectApiKey(providerId, { apiKey, model, baseUrl } = {}) {
    const provider = this.requireProvider(providerId);
    const key = String(apiKey ?? '').trim();
    if (!key) throw new HttpError(400, 'Paste your ' + provider.vendor + ' API key.');
    if (key.length < 8 || key.length > 4096 || /[\s\u0000-\u001f]/.test(key)) {
      throw new HttpError(400, 'That API key does not look valid.');
    }
    this.cancelPending(providerId);
    let cleanBase = defaultBaseUrl(providerId);
    if (baseUrl !== undefined && String(baseUrl).trim()) {
      cleanBase = validateBaseUrl(baseUrl, 'Base URL');
    } else if (providerId === 'claude') {
      // Claude's native Messages API base is https://api.anthropic.com/v1 (adapter adds /messages).
      cleanBase = defaultBaseUrl('claude');
    }
    const selectedModel = cleanModel(model, defaultModel(providerId, 'api-key'));
    const meta = await this.readMeta();
    const secrets = await this.readSecrets();
    secrets[providerId] = {
      apiKey: key,
      model: selectedModel,
      baseUrl: cleanBase,
      accessToken: '',
      refreshToken: '',
      idToken: '',
      expiresAt: null,
      accountId: ''
    };
    const earlier = meta[providerId]?.connected && meta[providerId]?.method === 'api-key' ? meta[providerId] : null;
    meta[providerId] = {
      connected: true,
      method: 'api-key',
      account: {
        email: earlier?.account?.email || '',
        name: provider.name + ' API key',
        plan: '',
        accountId: ''
      },
      connectedAt: earlier?.connectedAt || new Date(this.now()).toISOString(),
      model: selectedModel
    };
    await this.writeSecrets(secrets);
    await this.writeMeta(meta);
    return this.getPublic(providerId);
  }

  async updateModel(providerId, model) {
    const provider = this.requireProvider(providerId);
    const secrets = await this.readSecrets();
    const meta = await this.readMeta();
    if (!meta[providerId]?.connected || !secrets[providerId]) {
      throw new HttpError(400, provider.name + ' is not connected yet.');
    }
    const next = cleanModel(model, secrets[providerId].model || meta[providerId].model || defaultModel(providerId, meta[providerId].method));
    secrets[providerId].model = next;
    meta[providerId].model = next;
    await this.writeSecrets(secrets);
    await this.writeMeta(meta);
    return this.getPublic(providerId);
  }

  async disconnect(providerId) {
    const provider = this.requireProvider(providerId);
    this.cancelPending(providerId);
    const secrets = await this.readSecrets();
    const secret = secrets[providerId];
    const oauth = this.oauthConfig(providerId);
    if (secret && oauth?.revokeUrl && (secret.refreshToken || secret.accessToken)) {
      // Best-effort revoke; never block or fail disconnect.
      const token = secret.refreshToken || secret.accessToken;
      const fields = { token, client_id: oauth.clientId, ...(oauth.clientSecret ? { client_secret: oauth.clientSecret } : {}) };
      const request = this.tokenRequestBody(oauth, fields);
      this.fetchImpl(oauth.revokeUrl, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal: AbortSignal.timeout(4000)
      }).catch(() => {});
    }
    delete secrets[providerId];
    const meta = await this.readMeta();
    delete meta[providerId];
    await this.writeSecrets(secrets);
    await this.writeMeta(meta);
    return this.getPublic(providerId);
  }

  async refreshIfNeeded(providerId) {
    const secrets = await this.readSecrets();
    const meta = await this.readMeta();
    const secret = secrets[providerId];
    if (!meta[providerId]?.connected || !secret) return null;
    const expiresAt = Number(secret.expiresAt) || 0;
    const needsRefresh = !!secret.refreshToken && expiresAt > 0 && expiresAt - this.now() < 60000;
    if (!needsRefresh) return secret;
    if (!this.refreshing.has(providerId)) {
      const task = (async () => {
        const oauth = this.oauthConfig(providerId);
        if (providerId === 'gemini' && (!oauth.clientId || !oauth.clientSecret)) {
          throw new HttpError(401, 'Your earlier Gemini sign-in needs a new connection. Add a Gemini API key in Settings > Providers.');
        }
        const fields = {
          grant_type: 'refresh_token',
          refresh_token: secret.refreshToken,
          client_id: oauth.clientId
        };
        if (oauth.clientSecret) fields.client_secret = oauth.clientSecret;
        let tokens;
        try {
          tokens = await this.tokenRequest(providerId, fields, PROVIDERS[providerId].name + ' token refresh');
        } catch {
          throw new HttpError(401, 'Your ' + PROVIDERS[providerId].name + ' sign-in expired. Reconnect it in Settings > Accounts.');
        }
        const fresh = await this.readSecrets();
        await this.saveOAuthTokens(providerId, tokens, fresh[providerId] || secret);
        return (await this.readSecrets())[providerId];
      })();
      this.refreshing.set(providerId, task);
      task.finally(() => this.refreshing.delete(providerId)).catch(() => {});
    }
    return this.refreshing.get(providerId);
  }

  /**
   * Returns a server-only target describing how to talk to the connected
   * account. Never expose the returned object to the browser.
   */
  async getChatTarget(providerId) {
    const provider = this.requireProvider(providerId);
    const secret = await this.refreshIfNeeded(providerId);
    const meta = await this.readMeta();
    if (!secret || !meta[providerId]?.connected) {
      throw new HttpError(
        400,
        'Connect your ' + provider.name + ' account in Settings > Accounts, or choose another model.'
      );
    }
    const model = secret.model || meta[providerId].model || defaultModel(providerId, meta[providerId].method);
    if (providerId === 'chatgpt') {
      if (secret.apiKey) {
        return {
          kind: 'openai',
          baseUrl: secret.baseUrl || defaultBaseUrl('chatgpt'),
          apiKey: secret.apiKey,
          model,
          label: 'ChatGPT (API key)',
          local: false
        };
      }
      return {
        kind: 'codex',
        token: secret.accessToken,
        accountId: secret.accountId || meta[providerId].account?.accountId || '',
        model,
        label: 'ChatGPT account',
        local: false
      };
    }
    if (providerId === 'claude') {
      if (secret.apiKey) {
        return {
          kind: 'anthropic',
          baseUrl: secret.baseUrl || defaultBaseUrl('claude'),
          token: secret.apiKey,
          authType: 'x-api-key',
          model,
          label: 'Claude (API key)',
          local: false
        };
      }
      return {
        kind: 'anthropic',
        baseUrl: secret.baseUrl || defaultBaseUrl('claude'),
        token: secret.accessToken,
        authType: 'bearer',
        model,
        label: 'Claude account',
        local: false
      };
    }
    if (providerId === 'gemini') {
      return {
        kind: 'openai',
        baseUrl: secret.baseUrl || defaultBaseUrl('gemini'),
        apiKey: secret.apiKey || secret.accessToken,
        model,
        label: secret.apiKey ? 'Gemini (API key)' : 'Gemini account',
        local: false
      };
    }
    throw new HttpError(400, 'Unsupported account provider');
  }

  async test(providerId) {
    const provider = this.requireProvider(providerId);
    const target = await this.getChatTarget(providerId);
    try {
      if (target.kind === 'openai') {
        const response = await this.fetchImpl(target.baseUrl.replace(/\/+$/, '') + '/models', {
          headers: { Accept: 'application/json', Authorization: 'Bearer ' + target.apiKey },
          signal: AbortSignal.timeout(12000)
        });
        if (!response.ok) {
          return { ok: false, error: provider.name + ' returned HTTP ' + response.status + '. Check the API key, plan and model.' };
        }
        let count = 0;
        try {
          const data = await response.json();
          const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
          count = list.length;
        } catch {
          count = 0;
        }
        return { ok: true, message: provider.name + ' is reachable' + (count ? ' (' + count + ' models available).' : '.') };
      }
      if (target.kind === 'anthropic') {
        const headers = {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01'
        };
        if (target.authType === 'x-api-key') headers['x-api-key'] = target.token;
        else {
          headers.Authorization = 'Bearer ' + target.token;
          headers['anthropic-beta'] = 'oauth-2025-04-20';
        }
        const response = await this.fetchImpl(target.baseUrl.replace(/\/+$/, '') + '/messages', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: target.model,
            max_tokens: 1,
            messages: [{ role: 'user', content: 'ping' }]
          }),
          signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) {
          return { ok: false, error: provider.name + ' returned HTTP ' + response.status + '. Check the plan, model and sign-in.' };
        }
        return { ok: true, message: provider.name + ' is reachable with the saved connection.' };
      }
      return { ok: true, message: provider.name + ' is connected. Send a message to test the experimental adapter.' };
    } catch (error) {
      if (error instanceof HttpError) return { ok: false, error: error.message };
      return { ok: false, error: error?.name === 'TimeoutError' ? provider.name + ' took too long to answer.' : error?.message || 'Could not reach ' + provider.name + '.' };
    }
  }
}
