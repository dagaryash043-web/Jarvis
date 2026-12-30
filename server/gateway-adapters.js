import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import WebSocket from 'ws';

// Platform adapters for the messaging gateways. Each adapter only receives an
// owner-configured bot identity and passes normalized text to the manager.
// Access control, pairing and sessions live in gateways.js, never here.
// Link previews stay off. The messaging service would otherwise open a link in
// a reply or an approval request before the owner decides to.

const clean = (value, max = 500) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

function scrub(message, ...secrets) {
  let text = String(message?.message || message || 'Gateway error');
  for (const secret of secrets) if (secret && String(secret).length >= 4) text = text.split(String(secret)).join('[redacted]');
  return clean(text, 300);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const TIMING = { base: 1000, max: 60000, stable: 60000, greeting: 20000, ping: 30000 };

// Brings a dropped connection back. Waits grow while a service stays down and
// start over only after a connection has lasted, so one that keeps failing
// right after it opens cannot turn into a fast loop.
export class Retry {
  constructor(connect, timing = {}, onError = () => {}) {
    Object.assign(this, { connect, onError, ...TIMING, ...timing });
    this.attempt = 0;
    this.since = 0;
    this.timer = null;
    this.stopped = false;
  }

  up() { this.since = Date.now(); }

  later({ soon = false, least = 0 } = {}) {
    if (this.stopped || this.timer) return;
    if (this.since && Date.now() - this.since >= this.stable) this.attempt = 0;
    this.since = 0;
    const wait = soon && !this.attempt ? 0 : Math.min(this.max, this.base * 2 ** this.attempt) * (0.5 + Math.random() / 2);
    this.attempt = Math.min(this.attempt + 1, 20);
    this.timer = setTimeout(async () => {
      this.timer = null;
      try { await this.connect(); } catch (error) {
        if (this.stopped) return;
        this.onError(error);
        this.later({ least: error?.wait });
      }
    }, Math.max(least || 0, wait));
    this.timer.unref?.();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

// Files are only listed here. They are fetched after the sender is known to be
// paired, from the service's own hosts, and never beyond this size.
const FILE_LIMIT = 8 * 1024 * 1024;
const fileName = (value, fallback) => clean(value, 120).replace(/[\\/:*?"<>|]+/g, '_') || fallback;
async function fetchFile(fetchImpl, url, { headers = {}, hosts, signal, secret } = {}) {
  let target;
  try { target = new URL(url); } catch { throw new Error('The file has no valid address.'); }
  if (hosts && (target.protocol !== 'https:' || !hosts.some(host => target.hostname === host || target.hostname.endsWith('.' + host)))) throw new Error('The file is not on a known host.');
  let response;
  try { response = await fetchImpl(target.href, { headers, redirect: 'error', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(60000)]) }); }
  catch (error) { signal?.throwIfAborted(); throw new Error('Could not load the file: ' + scrub(error, secret)); }
  if (!response.ok) throw new Error('Could not load the file (HTTP ' + response.status + ').');
  if (Number(response.headers.get('content-length')) > FILE_LIMIT) throw new Error('Files can be at most 8 MB.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > FILE_LIMIT) throw new Error('Files can be at most 8 MB.');
  return bytes;
}

export function splitText(text, limit = 4000) {
  const value = String(text ?? '');
  if (value.length <= limit) return value ? [value] : [''];
  const chunks = [];
  let rest = value;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function onSocket(ws, type, handler) {
  if (typeof ws.addEventListener === 'function') {
    ws.addEventListener(type, event => {
      const data = event && typeof event === 'object' && 'data' in event ? event.data : event;
      handler(data, event);
    });
  } else if (typeof ws.on === 'function') {
    ws.on(type, (data, event) => handler(data, event));
  }
}

function parseJson(data) {
  try { return JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8')); } catch { return null; }
}

async function readJson(response, ...secrets) {
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  const raw = data?.error || data?.description || data?.message || '';
  const text = typeof raw === 'string' ? raw : (raw?.message || '');
  return { ok: response.ok, status: response.status, data, error: text ? scrub(text, ...secrets) : '' };
}

// ---------------------------------------------------------------------------
// Telegram Bot API (long polling, no webhook needed)
// ---------------------------------------------------------------------------
export class TelegramAdapter {
  constructor({ config = {}, secrets = {}, onMessage, fetchImpl = globalThis.fetch } = {}) {
    this.platform = 'telegram';
    this.token = String(secrets.token || '');
    this.apiBase = String(config.apiBase || 'https://api.telegram.org').replace(/\/+$/, '');
    this.onMessage = onMessage;
    this.fetchImpl = fetchImpl;
    this.running = false;
    this.connected = false;
    this.error = '';
    this.detail = '';
    this.offset = 0;
    this.pollTimeout = config.pollTimeout ?? 25;
    this.controller = null;
  }

  async api(method, body, signal) {
    const timeout = AbortSignal.timeout(35000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await this.fetchImpl(this.apiBase + '/bot' + this.token + '/' + method, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal: combined, redirect: 'error'
      });
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new Error('Telegram request failed: ' + scrub(error, this.token));
    }
    const { ok, status, data, error } = await readJson(response, this.token);
    if (!ok || !data?.ok) throw new Error('Telegram ' + method + ' failed' + (error ? ': ' + clean(error, 160) : ' (HTTP ' + status + ')'));
    return data.result;
  }

  async start() {
    if (!this.token) throw new Error('A Telegram bot token is required.');
    this.running = true;
    this.controller = new AbortController();
    try {
      const me = await this.api('getMe', {});
      this.detail = '@' + clean(me?.username || 'bot', 60);
      this.connected = true;
      this.error = '';
    } catch (error) {
      this.running = false;
      throw error;
    }
    this.loop = this.pollLoop();
  }

  async pollLoop() {
    const signal = this.controller.signal;
    while (this.running && !signal.aborted) {
      try {
        const updates = await this.api('getUpdates', { offset: this.offset, timeout: this.pollTimeout, allowed_updates: ['message'] }, signal);
        if (!this.running) break;
        this.connected = true;
        this.error = '';
        for (const update of Array.isArray(updates) ? updates : []) {
          if (typeof update?.update_id === 'number') this.offset = Math.max(this.offset, update.update_id + 1);
          const message = update?.message;
          const files = this.filesOf(message);
          const text = String(message?.text ?? message?.caption ?? '');
          if (!message?.from || message.from.is_bot || (!text.trim() && !files.length)) continue;
          const name = [message.from.first_name, message.from.last_name].filter(Boolean).join(' ') || message.from.username || String(message.from.id);
          Promise.resolve(this.onMessage({
            platform: 'telegram', externalId: String(message.from.id), text, displayName: name, ...(files.length && { files }),
            meta: { chatId: message.chat?.id, messageId: message.message_id }
          })).catch(() => {});
        }
        if (!Array.isArray(updates) || !updates.length) await sleep(120, signal);
      } catch (error) {
        if (!this.running || error?.name === 'AbortError') break;
        this.connected = false;
        this.error = scrub(error, this.token);
        await sleep(1500, signal).catch(() => {});
      }
    }
  }

  filesOf(message) {
    const found = [];
    const add = (item, kind, name) => { if (item?.file_id) found.push({ kind, name: fileName(item.file_name, name), size: Number(item.file_size) || 0, load: signal => this.load(item.file_id, signal) }); };
    add(message?.photo?.at?.(-1), 'image', 'photo.jpg');
    add(message?.voice || message?.audio, 'voice', 'voice.ogg');
    const mime = String(message?.document?.mime_type || '');
    add(message?.document, /^image\/(?:png|jpe?g)$/.test(mime) ? 'image' : mime.startsWith('audio/') ? 'voice' : 'file', 'document');
    return found;
  }

  async load(id, signal) {
    const info = await this.api('getFile', { file_id: id }, signal);
    if (!/^[\w./-]+$/.test(info?.file_path || '') || info.file_path.includes('..')) throw new Error('Telegram returned no file.');
    return fetchFile(this.fetchImpl, this.apiBase + '/file/bot' + this.token + '/' + info.file_path, { signal, secret: this.token });
  }

  async typing(externalId) { await this.api('sendChatAction', { chat_id: externalId, action: 'typing' }); }

  async sendFile(externalId, { name, bytes }) {
    const form = new FormData();
    form.set('chat_id', String(externalId));
    form.set('document', new Blob([bytes]), name);
    let response;
    try { response = await this.fetchImpl(this.apiBase + '/bot' + this.token + '/sendDocument', { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(60000) }); }
    catch (error) { throw new Error('Telegram request failed: ' + scrub(error, this.token)); }
    const { data, error } = await readJson(response, this.token);
    if (!data?.ok) throw new Error('Telegram did not accept the file' + (error ? ': ' + clean(error, 160) : '.'));
  }

  async send(externalId, { text }) {
    for (const chunk of splitText(text, 4000)) {
      await this.api('sendMessage', { chat_id: externalId, text: chunk, link_preview_options: { is_disabled: true } });
    }
  }

  async stop() {
    this.running = false;
    this.connected = false;
    this.controller?.abort();
    await Promise.race([this.loop, sleep(300).catch(() => {})]).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Discord bot gateway (WebSocket receive + REST send)
// ---------------------------------------------------------------------------
// Discord marks these close codes as final. Trying again cannot help.
const DISCORD_FINAL = {
  4004: 'Discord rejected the bot token. Paste a new token and save this gateway.',
  4010: 'Discord refused this bot connection (invalid shard).',
  4011: 'This bot is in too many servers for a single connection.',
  4012: 'Discord no longer supports the connection version Jarvis uses.',
  4013: 'Discord refused the requested message access.',
  4014: 'Turn on Message Content Intent for this bot in the Discord Developer Portal, then save this gateway.'
};
// Discord resets the bot token after 1,000 new sessions in a day. Resumed
// sessions do not count.
const DISCORD_SESSIONS = 400;

export class DiscordAdapter {
  constructor({ config = {}, secrets = {}, onMessage, fetchImpl = globalThis.fetch, webSocketImpl, timing } = {}) {
    this.platform = 'discord';
    this.token = String(secrets.token || '');
    this.apiBase = String(config.apiBase || 'https://discord.com/api/v10').replace(/\/+$/, '');
    this.gatewayUrlOverride = String(config.gatewayUrl || '');
    this.onMessage = onMessage;
    this.fetchImpl = fetchImpl;
    this.WebSocketImpl = webSocketImpl || WebSocket;
    this.retry = new Retry(() => this.connect(), timing);
    this.gatewayUrl = '';
    this.session = null;
    this.identified = [];
    this.acknowledged = true;
    this.failed = false;
    this.greeting = null;
    this.running = false;
    this.connected = false;
    this.error = '';
    this.detail = '';
    this.botId = '';
    this.seq = null;
    this.ws = null;
    this.heartbeat = null;
    this.channels = new Map();
  }

  async rest(method, path, body) {
    let response;
    try {
      response = await this.fetchImpl(this.apiBase + path, {
        method, headers: { Authorization: 'Bot ' + this.token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      throw new Error('Discord request failed: ' + scrub(error, this.token));
    }
    const { ok, status, data, error } = await readJson(response, this.token);
    if (!ok) {
      const err = new Error('Discord ' + method + ' ' + path.split('?')[0] + ' failed' + (error ? ': ' + clean(error, 140) : ' (HTTP ' + status + ')'));
      err.status = status;
      throw err;
    }
    return data;
  }

  async start() {
    if (!this.token) throw new Error('A Discord bot token is required.');
    if (typeof this.WebSocketImpl !== 'function') throw new Error('WebSocket support is unavailable for Discord.');
    this.running = true;
    let me, gateway;
    try {
      me = await this.rest('GET', '/users/@me');
      gateway = await this.rest('GET', '/gateway/bot');
    } catch (error) { this.running = false; throw error; }
    this.botId = String(me?.id || '');
    this.detail = me?.username ? '@' + clean(me.username, 60) : 'bot';
    if (!this.running) return;
    this.gatewayUrl = gateway?.url || 'wss://gateway.discord.gg';
    this.connect();
  }

  connect() {
    if (!this.running) return;
    // A session lasts a few minutes. After that, go back to the main address.
    if (this.retry.attempt > 8) this.session = null;
    const base = this.gatewayUrlOverride || this.session?.url || this.gatewayUrl;
    const ws = new this.WebSocketImpl(base.replace(/\/+$/, '') + '/?v=10&encoding=json');
    this.ws = ws;
    // Events can still arrive from a socket that was already replaced.
    const live = () => this.running && this.ws === ws;
    this.greeting = setTimeout(() => { if (live()) this.drop('Discord did not answer in time. Reconnecting.'); }, this.retry.greeting);
    this.greeting.unref?.();
    onSocket(ws, 'message', data => { if (live()) this.onFrame(parseJson(data)); });
    onSocket(ws, 'close', (code, event) => { if (live()) this.lost(event?.code ?? code); });
    onSocket(ws, 'error', error => { if (live()) this.error = scrub(error?.message || 'Discord connection error', this.token); });
  }

  quiet() {
    this.connected = false;
    clearTimeout(this.greeting);
    clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  lost(code) {
    if (DISCORD_FINAL[code]) {
      this.ws = null;
      this.quiet();
      this.failed = true;
      this.error = DISCORD_FINAL[code];
      this.retry.stop();
      return;
    }
    // Invalid sequence and session timeout both need a new session.
    if (code === 4007 || code === 4009) this.session = null;
    this.drop(this.error || 'Discord closed the connection. Reconnecting.');
  }

  drop(message, options) {
    const ws = this.ws;
    this.ws = null;
    this.quiet();
    this.error = message;
    // Codes 1000 and 1001 would end the session. Any other code keeps it, so
    // Discord can send the messages missed in between.
    try { ws?.close(4000, 'Reconnecting'); } catch { /* closed */ }
    this.retry.later(options);
  }

  // Continue the previous session when there is one, else start a new one.
  greet() {
    if (this.session && this.seq !== null) {
      this.sendFrame({ op: 6, d: { token: this.token, session_id: this.session.id, seq: this.seq } });
      return;
    }
    const now = Date.now();
    this.identified = this.identified.filter(at => now - at < 24 * 60 * 60 * 1000);
    if (this.identified.length >= DISCORD_SESSIONS) {
      this.drop('Too many new Discord sessions today. Waiting before the next try to protect the bot token.', { least: 15 * 60 * 1000 });
      return;
    }
    this.identified.push(now);
    this.seq = null;
    this.sendFrame({
      op: 2,
      d: { token: this.token, intents: 37377, properties: { os: 'win32', browser: 'jarvis', device: 'jarvis' } }
    });
  }

  ready() {
    clearTimeout(this.greeting);
    this.connected = true;
    this.error = '';
    this.retry.up();
  }

  sendFrame(payload) {
    try { this.ws?.send(JSON.stringify(payload)); } catch { /* socket closed */ }
  }

  onFrame(frame) {
    if (!frame || typeof frame !== 'object') return;
    if (typeof frame.s === 'number') this.seq = frame.s;
    if (frame.op === 10) {
      const interval = Math.max(1000, Number(frame.d?.heartbeat_interval) || 41250);
      clearInterval(this.heartbeat);
      this.acknowledged = true;
      // A connection can die silently, for example while the PC sleeps.
      this.heartbeat = setInterval(() => {
        if (!this.acknowledged) { this.drop('Discord stopped responding. Reconnecting.'); return; }
        this.acknowledged = false;
        this.sendFrame({ op: 1, d: this.seq });
      }, interval);
      this.heartbeat.unref?.();
      this.greet();
      return;
    }
    if (frame.op === 1) { this.sendFrame({ op: 1, d: this.seq }); return; }
    if (frame.op === 11) { this.acknowledged = true; return; }
    if (frame.op === 7) { this.drop('Discord asked the bot to reconnect.', { soon: true }); return; }
    if (frame.op === 9) {
      if (frame.d !== true) this.session = null;
      this.drop('Discord ended the session. Reconnecting.', { least: this.retry.base * (1 + Math.random() * 4) });
      return;
    }
    if (frame.t === 'RESUMED') { this.ready(); return; }
    if (frame.t === 'READY') {
      this.ready();
      const url = String(frame.d?.resume_gateway_url || '');
      this.session = frame.d?.session_id ? { id: String(frame.d.session_id), url: /^wss?:\/\//.test(url) ? url : '' } : null;
      if (frame.d?.user?.id) this.botId = String(frame.d.user.id);
      if (frame.d?.user?.username) this.detail = '@' + clean(frame.d.user.username, 60);
      return;
    }
    if (frame.t === 'MESSAGE_CREATE') {
      const message = frame.d;
      if (!message || message.author?.bot || String(message.author?.id) === this.botId) return;
      const text = typeof message.content === 'string' ? message.content.trim() : '';
      const files = (Array.isArray(message.attachments) ? message.attachments : []).slice(0, 4).map(item => ({
        kind: /^image\/(?:png|jpe?g)/.test(item.content_type || '') ? 'image' : /^audio\//.test(item.content_type || '') ? 'voice' : 'file', name: fileName(item.filename, 'file'), size: Number(item.size) || 0,
        load: signal => fetchFile(this.fetchImpl, item.url, { hosts: ['cdn.discordapp.com', 'media.discordapp.net'], signal }) }));
      if (!text && !files.length) return;
      const externalId = String(message.author.id);
      if (message.channel_id) this.channels.set(externalId, String(message.channel_id));
      const name = message.author.global_name || message.author.username || externalId;
      Promise.resolve(this.onMessage({
        platform: 'discord', externalId, text, displayName: clean(name, 100), ...(files.length && { files }),
        meta: { channelId: message.channel_id ? String(message.channel_id) : '', messageId: message.id }
      })).catch(() => {});
    }
  }

  async typing(externalId, meta) {
    const channel = meta?.channelId || this.channels.get(String(externalId));
    if (channel) await this.rest('POST', '/channels/' + encodeURIComponent(channel) + '/typing');
  }

  async sendFile(externalId, { name, bytes, meta }) {
    const channel = await this.channelFor(externalId, meta), form = new FormData();
    form.set('payload_json', JSON.stringify({ allowed_mentions: { parse: [] } }));
    form.set('files[0]', new Blob([bytes]), name);
    let response;
    try { response = await this.fetchImpl(this.apiBase + '/channels/' + encodeURIComponent(channel) + '/messages', { method: 'POST', headers: { Authorization: 'Bot ' + this.token }, body: form, redirect: 'error', signal: AbortSignal.timeout(60000) }); }
    catch (error) { throw new Error('Discord request failed: ' + scrub(error, this.token)); }
    if (!response.ok) throw new Error('Discord did not accept the file (HTTP ' + response.status + ').');
  }

  async channelFor(externalId, meta) {
    let channel = meta?.channelId || this.channels.get(String(externalId));
    if (!channel) {
      const dm = await this.rest('POST', '/users/@me/channels', { recipient_id: String(externalId) });
      channel = dm?.id ? String(dm.id) : '';
      if (channel) this.channels.set(String(externalId), channel);
    }
    if (!channel) throw new Error('Discord did not return a direct message channel.');
    return channel;
  }

  async send(externalId, { text, meta }) {
    const channel = await this.channelFor(externalId, meta);
    for (const chunk of splitText(text, 1900)) {
      await this.rest('POST', '/channels/' + encodeURIComponent(channel) + '/messages', { content: chunk, flags: 4, allowed_mentions: { parse: [] } });
    }
  }

  async stop() {
    this.running = false;
    this.retry.stop();
    this.quiet();
    try { this.ws?.close(1000, 'Jarvis stopped'); } catch { /* closed */ }
    this.ws = null;
  }
}

// ---------------------------------------------------------------------------
// Slack Socket Mode (app token opens the socket, bot token posts replies)
// ---------------------------------------------------------------------------
const SLACK_FINAL = /failed: (?:invalid_auth|not_authed|account_inactive|team_disabled|user_removed_from_team|token_revoked|token_expired)\b/;

export class SlackAdapter {
  constructor({ config = {}, secrets = {}, onMessage, fetchImpl = globalThis.fetch, webSocketImpl, timing } = {}) {
    this.platform = 'slack';
    this.botToken = String(secrets.botToken || '');
    this.appToken = String(secrets.appToken || '');
    this.apiBase = String(config.apiBase || 'https://slack.com/api').replace(/\/+$/, '');
    this.onMessage = onMessage;
    this.fetchImpl = fetchImpl;
    this.WebSocketImpl = webSocketImpl || WebSocket;
    this.retry = new Retry(() => this.open(), timing, error => { this.error = clean(error?.message, 300); });
    this.failed = false;
    this.greeting = null;
    this.watch = null;
    this.running = false;
    this.connected = false;
    this.error = '';
    this.detail = '';
    this.botUserId = '';
    this.ws = null;
    this.channels = new Map();
    this.seen = new Set();
  }

  async web(method, token, body, signal) {
    let response;
    try {
      response = await this.fetchImpl(this.apiBase + '/' + method, {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body || {}), redirect: 'error', signal: signal || AbortSignal.timeout(15000)
      });
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new Error('Slack ' + method + ' request failed: ' + scrub(error, token));
    }
    const { data, status, error } = await readJson(response, token);
    if (!data?.ok) throw new Error('Slack ' + method + ' failed' + (error ? ': ' + clean(error, 140) : ' (HTTP ' + status + ')'));
    return data;
  }

  async start() {
    if (!this.botToken || !this.appToken) throw new Error('Slack needs both a bot token (xoxb-...) and an app-level token (xapp-...).');
    if (typeof this.WebSocketImpl !== 'function') throw new Error('WebSocket support is unavailable for Slack.');
    this.running = true;
    try {
      const auth = await this.web('auth.test', this.botToken);
      this.botUserId = String(auth.user_id || '');
      this.detail = auth.user ? '@' + clean(auth.user, 60) : 'bot';
      await this.open();
    } catch (error) { this.running = false; this.retry.stop(); throw error; }
  }

  // Slack gives out a new single-use address for every connection.
  async open() {
    if (!this.running) return;
    let opened, ws;
    try { opened = await this.web('apps.connections.open', this.appToken); } catch (error) {
      if (SLACK_FINAL.test(error.message)) this.fail('Slack rejected the app token. Paste a new token and save this gateway.');
      throw error;
    }
    if (!this.running) return;
    try { ws = new this.WebSocketImpl(opened.url); } catch { throw new Error('Slack returned a connection address that could not be opened.'); }
    this.ws = ws;
    const live = () => this.running && this.ws === ws;
    this.greeting = setTimeout(() => { if (live()) this.drop('Slack did not answer in time. Reconnecting.'); }, this.retry.greeting);
    this.greeting.unref?.();
    onSocket(ws, 'message', data => { if (live()) this.onFrame(parseJson(data)); });
    onSocket(ws, 'close', () => { if (live()) this.drop(this.error || 'Slack closed the connection. Reconnecting.'); });
    onSocket(ws, 'error', error => { if (live()) this.error = scrub(error?.message || 'Slack socket error', this.appToken, this.botToken, opened.url); });
  }

  // Slack sends nothing in a quiet workspace. Ping it, so a connection that
  // died silently, for example while the PC slept, is noticed and replaced.
  watchSocket() {
    const ws = this.ws;
    clearInterval(this.watch);
    if (typeof ws?.ping !== 'function') return;
    let answered = true;
    ws.on('pong', () => { answered = true; });
    this.watch = setInterval(() => {
      if (this.ws !== ws) return;
      if (!answered) { this.drop('Slack stopped responding. Reconnecting.'); return; }
      answered = false;
      try { ws.ping(); } catch { /* the next check replaces it */ }
    }, this.retry.ping);
    this.watch.unref?.();
  }

  quiet() {
    this.connected = false;
    clearTimeout(this.greeting);
    clearInterval(this.watch);
  }

  drop(message, options) {
    const ws = this.ws;
    this.ws = null;
    this.quiet();
    this.error = message;
    try { ws?.close(); } catch { /* closed */ }
    this.retry.later(options);
  }

  fail(message) {
    this.failed = true;
    this.retry.stop();
    this.drop(message);
  }

  onFrame(frame) {
    if (!frame || typeof frame !== 'object') return;
    if (frame.type === 'hello') {
      clearTimeout(this.greeting);
      this.connected = true;
      this.error = '';
      this.retry.up();
      this.watchSocket();
      return;
    }
    if (frame.type === 'disconnect') {
      if (frame.reason === 'link_disabled') this.fail('Socket Mode is off for this Slack app. Turn it on in the app settings, then save this gateway.');
      // Slack refreshes every connection after a few hours.
      else this.drop('Slack is refreshing the connection.', { soon: true });
      return;
    }
    if (frame.type !== 'events_api') return;
    if (frame.envelope_id) { try { this.ws?.send(JSON.stringify({ envelope_id: frame.envelope_id })); } catch { /* closed */ } }
    const event = frame.payload?.event;
    if (!event || event.type !== 'message' || event.bot_id || (event.subtype && event.subtype !== 'file_share') || !event.user || !event.channel) return;
    if (this.botUserId && event.user === this.botUserId) return;
    const text = typeof event.text === 'string' ? event.text : '';
    const files = (Array.isArray(event.files) ? event.files : []).slice(0, 4).map(item => ({
      kind: /^image\/(?:png|jpe?g)/.test(item.mimetype || '') ? 'image' : /^(?:audio|video)\//.test(item.mimetype || '') ? 'voice' : 'file', name: fileName(item.name, 'file'), size: Number(item.size) || 0,
      load: signal => fetchFile(this.fetchImpl, item.url_private_download || item.url_private, { hosts: ['slack.com'], headers: { Authorization: 'Bearer ' + this.botToken }, signal, secret: this.botToken }) }));
    if (!text.trim() && !files.length) return;
    // Slack can send a message again in a new envelope after a reconnect.
    const key = event.ts ? event.channel + ':' + event.ts : String(frame.envelope_id || event.client_msg_id || '');
    if (key) {
      if (this.seen.has(key)) return;
      this.seen.add(key);
      if (this.seen.size > 300) this.seen.delete(this.seen.values().next().value);
    }
    const externalId = String(event.user);
    this.channels.set(externalId, String(event.channel));
    Promise.resolve(this.onMessage({
      platform: 'slack', externalId, text, displayName: clean(event.username || event.user, 100), ...(files.length && { files }),
      meta: { channel: String(event.channel), ts: event.ts }
    })).catch(() => {});
  }

  async sendFile(externalId, { name, bytes, meta }) {
    const channel = meta?.channel || this.channels.get(String(externalId));
    if (!channel) throw new Error('Send Jarvis a message in Slack first.');
    const query = new URLSearchParams({ filename: name, length: String(bytes.length) });
    const slot = await this.web('files.getUploadURLExternal?' + query, this.botToken);
    if (!URL.canParse(slot.upload_url) || !new URL(slot.upload_url).hostname.endsWith('slack.com')) throw new Error('Slack returned no upload address.');
    const response = await this.fetchImpl(slot.upload_url, { method: 'POST', body: bytes, redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error('Slack did not accept the file (HTTP ' + response.status + ').');
    await this.web('files.completeUploadExternal', this.botToken, { files: [{ id: slot.file_id, title: name }], channel_id: channel });
  }

  async send(externalId, { text, meta }) {
    // Slack accepts a member id as the address of a direct message.
    const channel = meta?.channel || this.channels.get(String(externalId)) || String(externalId);
    for (const chunk of splitText(text, 3800)) {
      await this.web('chat.postMessage', this.botToken, { channel, text: chunk, unfurl_links: false, unfurl_media: false });
    }
  }

  async stop() {
    this.running = false;
    this.retry.stop();
    this.quiet();
    try { this.ws?.close(1000, 'Jarvis stopped'); } catch { /* closed */ }
    this.ws = null;
  }
}

// ---------------------------------------------------------------------------
// Signal through a local signal-cli HTTP daemon (JSON-RPC send + SSE receive)
// ---------------------------------------------------------------------------
export class SignalAdapter {
  constructor({ config = {}, secrets = {}, onMessage, fetchImpl = globalThis.fetch, timing } = {}) {
    this.retry = new Retry(() => this.open(), timing, error => { this.error = clean(error?.message, 300); });
    this.platform = 'signal';
    this.number = String(secrets.number || '').trim();
    this.apiBase = String(config.apiBase || 'http://127.0.0.1:8080').replace(/\/+$/, '');
    this.onMessage = onMessage;
    this.fetchImpl = fetchImpl;
    this.running = false;
    this.connected = false;
    this.error = '';
    this.detail = this.number ? clean(this.number, 40) : '';
    this.controller = null;
    this.loop = null;
    this.rpcId = 0;
  }

  async start() {
    if (!this.number) throw new Error('A Signal phone number in international format (+...) is required.');
    this.running = true;
    try { await this.open(); } catch (error) { this.running = false; this.retry.stop(); throw error; }
  }

  async open() {
    if (!this.running) return;
    const controller = this.controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.retry.greeting);
    let response;
    try {
      response = await this.fetchImpl(this.apiBase + '/api/v1/events', {
        headers: { Accept: 'text/event-stream' }, signal: controller.signal, redirect: 'error'
      });
      if (!response.ok || !response.body) throw new Error('Signal daemon returned HTTP ' + response.status + '. Start signal-cli with: signal-cli -a ' + clean(this.number, 24) + ' daemon --http=' + this.apiBase.replace(/^https?:\/\//, ''));
    } catch (error) {
      if (!this.running) return;
      const reason = controller.signal.aborted ? 'It did not answer in time.' : scrub(error?.message || '', this.number).slice(0, 160);
      throw new Error('Could not reach the signal-cli daemon at ' + this.apiBase + '. ' + reason);
    } finally { clearTimeout(timer); }
    if (!this.running) { controller.abort(); return; }
    this.connected = true;
    this.error = '';
    this.retry.up();
    this.loop = this.readLoop(response.body);
  }

  async readLoop(body) {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      const reader = body.getReader();
      while (this.running) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
          if (data) this.onEnvelope(parseJson(data));
        }
      }
    } catch (error) {
      if (this.running && error?.name !== 'AbortError') this.error = scrub(error, this.number);
    }
    if (this.running) {
      this.connected = false;
      this.error = this.error || 'Signal event stream ended. Is the signal-cli daemon still running?';
      this.retry.later();
    }
  }

  onEnvelope(envelope) {
    if (!envelope || envelope.method !== 'receive' || !envelope.params?.envelope) return;
    const inner = envelope.params.envelope;
    const source = String(inner.sourceNumber || inner.source || '').trim();
    const text = inner.dataMessage?.message;
    if (!source || source === this.number || inner.dataMessage?.groupInfo || typeof text !== 'string' || !text.trim()) return;
    const name = clean(inner.sourceName || source, 100);
    Promise.resolve(this.onMessage({
      platform: 'signal', externalId: source, text, displayName: name,
      meta: { timestamp: inner.timestamp, groupId: inner.dataMessage?.groupInfo?.groupId || '' }
    })).catch(() => {});
  }

  async send(externalId, { text, meta }) {
    if (meta?.groupId) throw new Error('Signal group replies are not supported; message the bot directly.');
    for (const chunk of splitText(text, 4000)) {
      const id = 'jarvis-' + (++this.rpcId);
      let response;
      try {
        response = await this.fetchImpl(this.apiBase + '/api/v1/rpc', {
          method: 'POST', headers: { 'content-type': 'application/json', Accept: 'application/json' }, redirect: 'error',
          body: JSON.stringify({ jsonrpc: '2.0', id, method: 'send', params: { account: this.number, recipient: [String(externalId)], message: chunk } }),
          signal: AbortSignal.timeout(15000)
        });
      } catch (error) { throw new Error('Signal send failed: ' + scrub(error, this.number)); }
      const { data, status } = await readJson(response, this.number);
      if (!response.ok || data?.error) throw new Error('Signal send failed' + (data?.error?.message ? ': ' + scrub(data.error.message, this.number) : ' (HTTP ' + status + ')'));
    }
  }

  async stop() {
    this.running = false;
    this.connected = false;
    this.controller?.abort();
    await Promise.race([this.loop, sleep(200).catch(() => {})]).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Email (IMAP polling with nodemailer SMTP replies)
// ---------------------------------------------------------------------------
function decodeTransfer(body, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (enc === 'base64') {
    try { return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8'); } catch { return body; }
  }
  if (enc === 'quoted-printable') {
    return body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  return body;
}

function htmlToText(html) {
  return String(html).replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'");
}

export function extractEmailText(raw) {
  const source = String(raw ?? '').replace(/\r\n/g, '\n');
  const split = source.indexOf('\n\n');
  if (split === -1) return clean(source, 12000);
  const headers = source.slice(0, split);
  const body = source.slice(split + 2);
  const typeMatch = headers.match(/^content-type:\s*([^\n]+(?:\n[ \t][^\n]+)*)/im);
  const typeHeader = typeMatch ? typeMatch[1].replace(/\n[ \t]+/g, ' ') : 'text/plain';
  let text = '';
  const boundary = typeHeader.match(/boundary="?([^";\s]+)"?/i)?.[1];
  if (/multipart\//i.test(typeHeader) && boundary) {
    for (const part of body.split('--' + boundary).slice(1)) {
      if (part.startsWith('--')) break;
      const cut = part.indexOf('\n\n');
      if (cut === -1) continue;
      const partHeaders = part.slice(0, cut);
      if (/content-disposition:\s*attachment/i.test(partHeaders)) continue;
      const partType = partHeaders.match(/^content-type:\s*([^\n;]+)/im)?.[1]?.toLowerCase().trim() || '';
      const encoding = partHeaders.match(/^content-transfer-encoding:\s*([^\n;]+)/im)?.[1] || '';
      const decoded = decodeTransfer(part.slice(cut + 2).replace(/^\n+|\n+$/g, ''), encoding);
      if (partType === 'text/plain') { text = decoded; break; }
      if (partType === 'text/html' && !text) text = htmlToText(decoded);
    }
  } else {
    const encoding = headers.match(/^content-transfer-encoding:\s*([^\n;]+)/im)?.[1] || '';
    const decoded = decodeTransfer(body, encoding);
    text = /text\/html/i.test(typeHeader) ? htmlToText(decoded) : decoded;
  }
  return text.replace(/\n-- \n[\s\S]*$/, '').split('\n').filter(line => !/^\s*>/.test(line)).join('\n').trim();
}

export function replySubject(subject) {
  const value = clean(subject, 180);
  if (!value) return 'Jarvis';
  return /^re:/i.test(value) ? value : 'Re: ' + value;
}

export class EmailAdapter {
  constructor({ config = {}, secrets = {}, onMessage, imapFactory, smtpFactory, fetchImpl, timing } = {}) {
    this.platform = 'email';
    this.retry = new Retry(async () => { await this.open(); void this.poll(); }, timing, error => { this.error = clean(error?.message, 300); });
    this.config = config;
    this.secrets = secrets;
    this.onMessage = onMessage;
    this.imapFactory = imapFactory || (options => new ImapFlow(options));
    this.smtpFactory = smtpFactory || (options => nodemailer.createTransport(options));
    this.fetchImpl = fetchImpl;
    this.running = false;
    this.connected = false;
    this.error = '';
    this.polling = null;
    this.processedUids = new Set();
    this.unflagged = new Set();
    this.imap = null;
    this.mail = null;
    this.timer = null;
    this.from = clean(config.from || secrets.from || secrets.smtp?.user || '', 180);
    this.detail = this.from;
    this.mailbox = clean(config.mailbox || 'INBOX', 60) || 'INBOX';
    this.pollMs = Math.max(3, Math.min(300, Number(config.pollSeconds) || 20)) * 1000;
  }

  async start() {
    const imap = this.secrets.imap;
    const smtp = this.secrets.smtp;
    if (!imap?.host || !imap?.user || !imap?.pass || !smtp?.host) throw new Error('Email needs IMAP and SMTP hosts, usernames and passwords.');
    this.running = true;
    this.mail = this.smtpFactory({
      host: smtp.host, port: Number(smtp.port) || 465, secure: smtp.secure !== false,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass || '' } : undefined
    });
    try { await this.open(); } catch (error) { this.running = false; this.retry.stop(); throw error; }
    if (!this.running) return;
    // Do not hold up the start. Answering waiting mail can take minutes.
    void this.poll();
    this.timer = setInterval(() => { void this.poll(); }, this.pollMs);
    this.timer.unref?.();
  }

  // A mailbox client works for one connection only, so each try makes a new one.
  async open() {
    if (!this.running) return;
    const imap = this.secrets.imap;
    const client = this.imapFactory({
      host: imap.host, port: Number(imap.port) || 993, secure: imap.secure !== false,
      auth: { user: imap.user, pass: imap.pass }, logger: false, socketTimeout: 30000
    });
    const live = () => this.running && this.connected && this.imap === client;
    // Without a listener, a reset connection would end the whole Jarvis process.
    client.on?.('error', error => { if (live()) this.error = scrub(error, imap.pass); });
    client.on?.('close', () => { if (live()) this.lost(); });
    this.imap = client;
    try {
      await client.connect();
      await client.mailboxOpen(this.mailbox, { readOnly: false });
    } catch (error) {
      if (this.imap === client) this.imap = null;
      try { await client.close?.(); } catch { /* ignore */ }
      const failure = new Error('Email IMAP connection failed: ' + scrub(error, imap.pass));
      // Repeated bad sign-ins can lock a mailbox.
      if (error?.authenticationFailed) failure.wait = 15 * 60 * 1000;
      throw failure;
    }
    if (!this.running) { try { await client.logout?.(); } catch { /* closed */ } return; }
    this.connected = true;
    this.error = '';
    this.retry.up();
  }

  lost() {
    this.connected = false;
    this.imap = null;
    this.error = this.error || 'The mailbox connection closed. Reconnecting.';
    this.retry.later();
  }

  // Calls during a check share it, so a message is never handled twice.
  poll() {
    this.polling ||= this.checkMail().finally(() => { this.polling = null; });
    return this.polling;
  }

  async checkMail() {
    const client = this.imap;
    if (!this.running || !this.connected || !client) return;
    // Mark an answered message as read. If the connection drops first, do it
    // after reconnecting, so a restart does not answer the message again.
    const markRead = async uid => {
      const marked = await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true }).catch(() => false);
      if (marked !== false) this.unflagged.delete(uid);
    };
    try {
      for (const uid of [...this.unflagged]) await markRead(uid);
      const uids = await client.search({ seen: false }, { uid: true });
      if (!Array.isArray(uids)) return;
      const unseen = new Set(uids);
      for (const uid of this.processedUids) if (!unseen.has(uid)) this.processedUids.delete(uid);
      for (const uid of uids.filter(uid => !this.processedUids.has(uid)).slice(0, 10)) {
        if (!this.running || this.imap !== client) break;
        const message = await client.fetchOne(uid, { uid: true, envelope: true, source: true, headers: true }, { uid: true });
        if (!message) continue;
        // Leave unrelated mail unread without letting it starve later messages.
        this.processedUids.add(uid);
        const headerText = message.headers ? Buffer.from(message.headers).toString('utf8') : '';
        const raw = message.source ? Buffer.from(message.source).toString('utf8') : '';
        const allHeaders = (headerText || raw.split(/\r?\n\r?\n/)[0] || '');
        const own = /^x-jarvis-gateway:/im.test(allHeaders);
        const auto = /^(?:auto-submitted|precedence):\s*(?:auto-replied|auto-generated|bulk|junk|list)/im.test(allHeaders);
        const fromAddress = String(message.envelope?.from?.[0]?.address || '').trim().toLowerCase();
        const fromEmail = String(this.secrets.imap?.user || '').toLowerCase();
        const body = extractEmailText(raw);
        if (!own && !auto && fromAddress && fromAddress !== fromEmail && !/^(?:mailer-daemon|postmaster)@/i.test(fromAddress) && body) {
          const name = clean(message.envelope?.from?.[0]?.name || fromAddress, 100);
          const result = await this.onMessage({
            platform: 'email', externalId: fromAddress, text: body.slice(0, 8000), displayName: name,
            meta: { subject: clean(message.envelope?.subject || '', 180), messageId: clean(message.envelope?.messageId || '', 240) }
          });
          if (result?.replied) {
            this.unflagged.add(uid);
            await markRead(uid);
          }
        }
      }
    } catch (error) {
      if (!this.running || this.imap !== client) return;
      this.error = scrub(error, this.secrets.imap?.pass);
      if (client.usable === false) this.lost();
    }
  }

  async send(externalId, { text, meta }) {
    if (!this.mail) throw new Error('Email is not connected.');
    const headers = { 'X-Jarvis-Gateway': '1' };
    if (meta?.messageId) {
      headers['In-Reply-To'] = meta.messageId;
      headers.References = meta.messageId;
    }
    try {
      await this.mail.sendMail({
        from: this.from || this.secrets.smtp?.user, to: String(externalId),
        subject: replySubject(meta?.subject), text: String(text ?? ''), headers
      });
    } catch (error) {
      throw new Error('Email send failed: ' + scrub(error, this.secrets.smtp?.pass, this.secrets.imap?.pass));
    }
  }

  async stop() {
    this.running = false;
    this.connected = false;
    this.retry.stop();
    clearInterval(this.timer);
    this.timer = null;
    try { await this.imap?.logout?.(); } catch { try { this.imap?.close?.(); } catch { /* closed */ } }
    this.imap = null;
    try { this.mail?.close?.(); } catch { /* closed */ }
    this.mail = null;
  }
}

export const ADAPTERS = {
  telegram: TelegramAdapter,
  discord: DiscordAdapter,
  slack: SlackAdapter,
  signal: SignalAdapter,
  email: EmailAdapter
};

export function createAdapter(platform, options) {
  const Adapter = ADAPTERS[platform];
  if (!Adapter) throw new Error('Unknown gateway platform: ' + platform);
  return new Adapter(options);
}
