import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './store.js';
import { credentials } from './credential-file.js';
import { deleteSecret, hasSecret } from './secrets.js';
import { createAdapter } from './gateway-adapters.js';
import { TOOL_PLATFORMS, approvalCode, approvalMessage, approvalReply } from './gateway-tools.js';

export const GATEWAY_PLATFORMS = {
  telegram: { label: 'Telegram', hint: 'Create a bot with @BotFather and paste its bot token.' },
  discord: { label: 'Discord', hint: 'Create a bot in the Discord Developer Portal, enable Message Content Intent and paste its bot token.' },
  slack: { label: 'Slack', hint: 'Create a Slack app with Socket Mode, subscribe to message.im / message channels and paste the bot + app tokens.' },
  signal: { label: 'Signal', hint: 'Run signal-cli as an HTTP daemon, then enter the linked phone number and daemon URL.' },
  email: { label: 'Email', hint: 'Connect an IMAP inbox and SMTP account. Only messages from paired senders are answered.' }
};

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const bad = message => new HttpError(400, message);

function checkUrl(value, fallback, label) {
  const raw = value === undefined || value === null || value === '' ? fallback : String(value).trim();
  let url;
  try { url = new URL(raw); } catch { throw bad(label + ' must be a valid http(s) URL.'); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw bad(label + ' must be an http(s) URL without embedded credentials.');
  return url.href.replace(/\/+$/, '');
}

function textSecret(value, label, max = 400) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /\s/.test(value.trim())) throw bad(label + ' is required.');
  return value.trim();
}

function normaliseCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashPairCode(code) {
  return createHash('sha256').update('jarvis-gateway-pair:' + normaliseCode(code)).digest('hex');
}

function normaliseConfig(platform, input, current = {}) {
  const config = { ...current };
  const src = input && typeof input === 'object' ? input : {};
  if (platform === 'telegram' || platform === 'discord' || platform === 'slack' || platform === 'signal') {
    const fallback = platform === 'telegram' ? 'https://api.telegram.org' : platform === 'discord' ? 'https://discord.com/api/v10'
      : platform === 'slack' ? 'https://slack.com/api' : 'http://127.0.0.1:8080';
    if (src.tools !== undefined) config.tools = src.tools === true;
    if (src.write !== undefined) config.write = src.write === true;
    if (src.apiBase !== undefined || config.apiBase === undefined) config.apiBase = checkUrl(src.apiBase, fallback, 'API URL');
    if (platform === 'discord' && (src.gatewayUrl !== undefined || config.gatewayUrl !== undefined)) {
      const raw = String(src.gatewayUrl ?? config.gatewayUrl ?? '').trim();
      config.gatewayUrl = raw ? checkUrl(raw, '', 'Gateway URL').replace(/^http/i, 'ws') : '';
    }
    if (platform === 'telegram' && src.pollTimeout !== undefined) {
      const seconds = Number(src.pollTimeout);
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 60) throw bad('Telegram poll timeout must be between 0 and 60 seconds.');
      config.pollTimeout = seconds;
    }
    return config;
  }
  if (platform === 'email') {
    if (src.mailbox !== undefined) config.mailbox = clean(src.mailbox, 60) || 'INBOX';
    if (src.pollSeconds !== undefined) {
      const seconds = Number(src.pollSeconds);
      if (!Number.isFinite(seconds) || seconds < 3 || seconds > 300) throw bad('Email poll interval must be between 3 and 300 seconds.');
      config.pollSeconds = Math.round(seconds);
    }
    if (src.from !== undefined) {
      const from = clean(src.from, 180);
      if (from && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from)) throw bad('Sender address must be a single email address.');
      config.from = from;
    }
    return config;
  }
  return config;
}

function normaliseSecrets(platform, input, previous = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const prior = previous && typeof previous === 'object' ? previous : {};
  if (platform === 'telegram') {
    return { token: src.token !== undefined ? textSecret(src.token, 'Telegram bot token') : textSecret(prior.token, 'Telegram bot token') };
  }
  if (platform === 'discord') {
    return { token: src.token !== undefined ? textSecret(src.token, 'Discord bot token') : textSecret(prior.token, 'Discord bot token') };
  }
  if (platform === 'slack') {
    return {
      botToken: src.botToken !== undefined ? textSecret(src.botToken, 'Slack bot token') : textSecret(prior.botToken, 'Slack bot token'),
      appToken: src.appToken !== undefined ? textSecret(src.appToken, 'Slack app token') : textSecret(prior.appToken, 'Slack app token')
    };
  }
  if (platform === 'signal') {
    const number = src.number !== undefined ? clean(src.number, 24) : clean(prior.number, 24);
    if (!/^\+[1-9]\d{6,15}$/.test(number)) throw bad('Signal number must be in international format, for example +919876543210.');
    return { number };
  }
  if (platform === 'email') {
    const pick = (section, name, required) => {
      const next = src[section] !== undefined ? src[section] : prior[section];
      const base = next && typeof next === 'object' ? next : {};
      const port = Number(base.port ?? (name === 'imap' ? 993 : 465));
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad(name.toUpperCase() + ' port must be between 1 and 65535.');
      const host = clean(base.host, 200);
      if (!host || /\s/.test(host)) throw bad(name.toUpperCase() + ' host is required.');
      const result = { host, port, secure: base.secure !== false };
      const user = clean(base.user ?? (name === 'smtp' ? prior.imap?.user : ''), 200);
      const pass = typeof base.pass === 'string' ? base.pass : '';
      if (user) result.user = user;
      if (pass) result.pass = pass;
      else if (prior[section]?.pass && base.pass === undefined) result.pass = prior[section].pass;
      else if (required) throw bad(name.toUpperCase() + ' password is required.');
      if (name === 'imap' && (!result.user || !result.pass)) throw bad('IMAP username and password are required.');
      return result;
    };
    return { imap: pick('imap', 'imap', true), smtp: pick('smtp', 'smtp', false) };
  }
  return {};
}

// Replies go back to the channel a message came from. An answer must come from
// the same person in the same place.
const conversation = meta => String(meta?.channelId || meta?.channel || '');

export class GatewayManager {
  constructor({
    db, dataDir, protect, handler, adapterFactory = createAdapter, adapterOptions = {},
    now = () => Date.now(), startRetryMs = 60 * 1000, pairingTtlMs = 10 * 60 * 1000, createChat, randomCode
  } = {}) {
    if (!db) throw new Error('GatewayManager needs the agent database');
    this.db = db;
    this.dataDir = path.resolve(dataDir);
    this.credentials = name => credentials(this.dataDir, name, protect);
    this.handler = handler;
    this.adapterFactory = adapterFactory;
    this.adapterOptions = adapterOptions;
    this.now = now;
    this.pairingTtlMs = pairingTtlMs;
    this.startRetryMs = startRetryMs;
    this.startRetries = new Map();
    this.createChat = createChat;
    this.randomCode = randomCode || (() => {
      let raw = '';
      const bytes = randomBytes(8);
      for (let i = 0; i < 8; i++) raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      return raw.slice(0, 4) + '-' + raw.slice(4);
    });
    this.configFile = path.join(this.dataDir, 'gateways.json');
    this.config = { platforms: {} };
    this.adapters = new Map();
    this.states = new Map();
    this.queues = new Map();
    this.rate = new Map();
    this.runs = new Map();
    this.steps = new Map();
    this.changing = new Map();
    this.expired = new Map();
    this.started = false;
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const parsed = JSON.parse(await fs.readFile(this.configFile, 'utf8'));
      if (parsed?.platforms && typeof parsed.platforms === 'object') this.config = { platforms: parsed.platforms };
    } catch { /* defaults */ }
    for (const platform of Object.keys(GATEWAY_PLATFORMS)) {
      if (!this.config.platforms[platform]) this.config.platforms[platform] = { enabled: false, config: {} };
    }
  }

  async saveConfigFile() {
    const tmp = this.configFile + '.' + process.pid + '.' + Date.now() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(this.config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, this.configFile);
  }

  secretName(platform) { return 'gateway-' + platform; }

  audit(kind, platform, externalId, detail) {
    try {
      this.db.db.prepare('INSERT INTO gateway_audit(at,platform,externalId,kind,detail) VALUES (?,?,?,?,?)')
        .run(new Date(this.now()).toISOString(), platform || null, externalId ? String(externalId).slice(0, 160) : null, String(kind), detail === undefined ? null : JSON.stringify(detail).slice(0, 2000));
    } catch { /* audit failures must not break messages */ }
  }

  listAudit(limit = 50) {
    const rows = this.db.db.prepare('SELECT * FROM gateway_audit ORDER BY id DESC LIMIT ?').all(Math.max(1, Math.min(200, Number(limit) || 50)));
    return rows.map(row => {
      let detail = null;
      try { detail = row.detail ? JSON.parse(row.detail) : null; } catch { detail = null; }
      return { id: row.id, at: row.at, platform: row.platform || '', externalId: row.externalId || '', kind: row.kind, detail };
    });
  }

  identities(platform) {
    const rows = platform
      ? this.db.db.prepare('SELECT * FROM gateway_identities WHERE platform=? ORDER BY pairedAt DESC').all(platform)
      : this.db.db.prepare('SELECT * FROM gateway_identities ORDER BY pairedAt DESC').all();
    return rows.map(row => ({ platform: row.platform, externalId: row.externalId, userId: row.userId, displayName: row.displayName || '', pairedAt: row.pairedAt }));
  }

  isPaired(platform, externalId) {
    return Boolean(this.db.db.prepare('SELECT 1 AS ok FROM gateway_identities WHERE platform=? AND externalId=?').get(platform, String(externalId)));
  }

  async status() {
    const platforms = [];
    for (const [id, meta] of Object.entries(GATEWAY_PLATFORMS)) {
      const saved = this.config.platforms[id] || { enabled: false, config: {} };
      const secretsConfigured = await hasSecret(this.dataDir, this.secretName(id));
      const adapter = this.adapters.get(id);
      const state = this.states.get(id) || {};
      const paired = this.identities(id);
      platforms.push({
        id, label: meta.label, hint: meta.hint,
        enabled: saved.enabled === true,
        config: { ...(saved.config || {}) },
        secretsConfigured,
        running: Boolean(adapter && !adapter.failed),
        connected: Boolean(adapter && adapter.connected !== false),
        detail: adapter?.detail || '',
        error: adapter?.error || state.error || '',
        pairedCount: paired.length,
        paired
      });
    }
    return { platforms };
  }

  // A gateway that could not start, for example because the PC was offline,
  // tries again with growing waits of up to 15 minutes.
  retryStart(platform) {
    if (!this.started || this.startRetries.get(platform)?.timer) return;
    const tries = this.startRetries.get(platform)?.tries || 0;
    const timer = setTimeout(async () => {
      this.startRetries.set(platform, { tries: tries + 1, timer: null });
      if (this.started && !this.adapters.has(platform)) await this.startPlatform(platform).catch(() => {});
    }, Math.min(15 * 60 * 1000, this.startRetryMs * 2 ** tries));
    timer.unref?.();
    this.startRetries.set(platform, { tries, timer });
  }

  async stopPlatform(platform) {
    clearTimeout(this.startRetries.get(platform)?.timer);
    this.startRetries.delete(platform);
    const adapter = this.adapters.get(platform);
    this.adapters.delete(platform);
    if (adapter) {
      try { await adapter.stop?.(); } catch { /* already stopped */ }
    }
  }

  async startPlatform(platform) {
    const saved = this.config.platforms[platform];
    if (!saved?.enabled) return;
    const secrets = await this.credentials(this.secretName(platform)).read(null);
    if (!secrets) { this.states.set(platform, { error: 'Add credentials before enabling this gateway.', at: this.now() }); return; }
    let adapter;
    try {
      adapter = this.adapterFactory(platform, {
        config: saved.config || {}, secrets, ...this.adapterOptions,
        onMessage: message => this.handleInbound(message).catch(() => {})
      });
    } catch (error) {
      this.states.set(platform, { error: clean(error?.message || 'Could not create gateway adapter.', 300), at: this.now() });
      return;
    }
    this.adapters.set(platform, adapter);
    try {
      await Promise.race([
        Promise.resolve(adapter.start()),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Gateway did not start in time.')), 15000).unref?.())
      ]);
      if (this.adapters.get(platform) !== adapter) return;
      this.states.set(platform, { error: '', at: this.now() });
      this.startRetries.delete(platform);
      this.audit('started', platform, null, {});
    } catch (error) {
      // The gateway may have been saved or removed while this start was running.
      if (this.adapters.get(platform) !== adapter) { await Promise.resolve(adapter.stop?.()).catch(() => {}); return; }
      this.adapters.delete(platform);
      this.states.set(platform, { error: clean(error?.message || 'Gateway failed to start.', 300), at: this.now() });
      this.audit('start-failed', platform, null, { error: clean(error?.message || '', 200) });
      try { await adapter.stop?.(); } catch { /* ignore */ }
      this.retryStart(platform);
    }
  }

  async start() {
    this.started = true;
    for (const platform of Object.keys(GATEWAY_PLATFORMS)) {
      if (this.config.platforms[platform]?.enabled) await this.startPlatform(platform);
    }
  }

  async savePlatform(platform, input = {}) {
    const meta = GATEWAY_PLATFORMS[platform];
    if (!meta) throw new HttpError(404, 'Unknown gateway platform.');
    const body = input && typeof input === 'object' ? input : {};
    const current = this.config.platforms[platform] || { enabled: false, config: {} };
    const config = normaliseConfig(platform, body.config, current.config || {});
    const enabled = body.enabled !== undefined ? body.enabled === true : current.enabled === true;
    const previousSecrets = await this.credentials(this.secretName(platform)).read(null);
    const wantedSecrets = body.secrets && typeof body.secrets === 'object' ? body.secrets : null;
    let secrets = previousSecrets;
    if (wantedSecrets) {
      // Validate the merged credentials whenever any are supplied.
      secrets = normaliseSecrets(platform, wantedSecrets, previousSecrets || {});
      await this.credentials(this.secretName(platform)).write(secrets);
    } else if (enabled && !previousSecrets) {
      throw bad('Add the credentials for ' + meta.label + ' before enabling it.');
    }
    if (body.clearSecrets === true) {
      await deleteSecret(this.dataDir, this.secretName(platform));
      secrets = null;
    }
    if (enabled && !secrets) throw bad('Add the credentials for ' + meta.label + ' before enabling it.');
    this.config.platforms[platform] = { enabled, config };
    if (!enabled || config.tools !== true) this.denySteps(platform);
    await this.saveConfigFile();
    // Saving replaces the connection. A reply that finishes meanwhile waits.
    const change = (async () => {
      await this.stopPlatform(platform);
      if (enabled) await this.startPlatform(platform);
      else this.states.delete(platform);
    })();
    this.changing.set(platform, change);
    try { await change; } finally { if (this.changing.get(platform) === change) this.changing.delete(platform); }
    this.audit('configured', platform, null, { enabled });
    const status = await this.status();
    return status.platforms.find(item => item.id === platform);
  }

  async removePlatform(platform) {
    if (!GATEWAY_PLATFORMS[platform]) throw new HttpError(404, 'Unknown gateway platform.');
    this.abortRuns(platform);
    await this.stopPlatform(platform);
    this.config.platforms[platform] = { enabled: false, config: {} };
    this.states.delete(platform);
    await deleteSecret(this.dataDir, this.secretName(platform));
    await this.saveConfigFile();
    this.db.db.prepare('DELETE FROM gateway_identities WHERE platform=?').run(platform);
    this.db.db.prepare('DELETE FROM gateway_sessions WHERE platform=?').run(platform);
    this.db.db.prepare('DELETE FROM gateway_pairs WHERE platform=?').run(platform);
    this.audit('removed', platform, null, {});
    return { removed: true, platform };
  }

  async createPairing({ platform = null } = {}) {
    if (platform !== null && platform !== undefined && !GATEWAY_PLATFORMS[platform]) throw new HttpError(400, 'Choose a valid gateway platform for the pairing code.');
    const now = this.now();
    this.db.db.prepare('DELETE FROM gateway_pairs WHERE expiresAt < ? OR (usedAt IS NOT NULL AND usedAt < ?)').run(now - 60 * 60 * 1000, now - 24 * 60 * 60 * 1000);
    let code = '';
    for (let attempt = 0; attempt < 6; attempt++) {
      const candidate = this.randomCode();
      const hash = hashPairCode(candidate);
      if (!this.db.db.prepare('SELECT 1 AS ok FROM gateway_pairs WHERE code=?').get(hash)) { code = candidate; break; }
    }
    if (!code) throw new HttpError(503, 'Could not create a pairing code. Try again.');
    const expiresAt = now + this.pairingTtlMs;
    const hash = hashPairCode(code);
    this.db.db.prepare('INSERT INTO gateway_pairs(code,platform,expiresAt,usedAt,createdAt) VALUES (?,?,?,?,?)').run(hash, platform || null, expiresAt, null, now);
    this.audit('pair-code', platform || null, null, { expiresAt });
    return { code, platform: platform || null, expiresAt: new Date(expiresAt).toISOString(), expiresInSeconds: Math.round(this.pairingTtlMs / 1000), instructions: 'Send this code from the messaging app: /pair ' + code };
  }

  usePairing(code, platform, externalId, displayName) {
    const normalised = normaliseCode(code);
    if (normalised.length !== 8) return { ok: false };
    const hash = hashPairCode(code);
    const row = this.db.db.prepare('SELECT * FROM gateway_pairs WHERE code=?').get(hash);
    const now = this.now();
    if (!row || row.usedAt || row.expiresAt <= now) return { ok: false, expired: true };
    if (row.platform && row.platform !== platform) return { ok: false, wrongPlatform: true };
    this.db.db.prepare('UPDATE gateway_pairs SET usedAt=? WHERE code=? AND usedAt IS NULL').run(now, hash);
    this.db.db.prepare(`INSERT INTO gateway_identities(platform,externalId,userId,displayName,pairedAt) VALUES (?,?,?,?,?)
      ON CONFLICT(platform,externalId) DO UPDATE SET displayName=excluded.displayName, pairedAt=excluded.pairedAt`)
      .run(platform, String(externalId), 'owner', displayName || '', new Date(now).toISOString());
    this.audit('paired', platform, externalId, {});
    return { ok: true };
  }

  unpair(platform, externalId) {
    if (!GATEWAY_PLATFORMS[platform]) throw new HttpError(400, 'Choose a valid gateway platform.');
    const id = String(externalId ?? '');
    if (!id) throw new HttpError(400, 'Choose a paired sender.');
    this.db.db.prepare('DELETE FROM gateway_identities WHERE platform=? AND externalId=?').run(platform, id);
    this.db.db.prepare('DELETE FROM gateway_sessions WHERE platform=? AND externalId=?').run(platform, id);
    this.abortRuns(platform, id);
    this.audit('unpaired', platform, id, {});
    return { removed: true, platform, externalId: id };
  }

  // The person who should get results that nobody asked for in a chat, such as
  // a scheduled task. A name of an app is enough when one person is paired.
  destination(target) {
    const wanted = typeof target === 'string' ? { platform: target } : target || {};
    const meta = GATEWAY_PLATFORMS[wanted.platform];
    if (!meta) throw bad('Choose a messaging app for the results.');
    if (this.config.platforms[wanted.platform]?.enabled !== true) throw bad(meta.label + ' is off. Turn it on under Agent Hub > Gateways first.');
    const people = this.identities(wanted.platform).filter(person => !wanted.externalId || person.externalId === String(wanted.externalId));
    if (!people.length) throw bad('Pair a chat with ' + meta.label + ' under Agent Hub > Gateways first.');
    if (people.length > 1) throw bad('More than one person is paired with ' + meta.label + '. Choose one in Schedules.');
    return { platform: wanted.platform, externalId: people[0].externalId, label: meta.label + ' · ' + (people[0].displayName || people[0].externalId) };
  }

  async sendResult({ platform, externalId }, text) {
    // Unpairing or turning the app off must also stop saved deliveries.
    if (!this.isPaired(platform, externalId) || this.config.platforms[platform]?.enabled !== true) {
      throw Object.assign(bad('That chat is no longer paired or its messaging app is off.'), { final: true });
    }
    const adapter = this.adapters.get(platform);
    if (!adapter || adapter.connected === false) throw new HttpError(503, GATEWAY_PLATFORMS[platform].label + ' is not connected.');
    await this.send(platform, externalId, text, {});
  }

  async send(platform, externalId, text, meta) {
    if (!this.adapters.has(platform)) await this.changing.get(platform)?.catch(() => {});
    const adapter = this.adapters.get(platform);
    if (!adapter) throw new Error('The ' + platform + ' gateway is not connected.');
    await adapter.send(externalId, { text, meta });
    this.audit('outbound', platform, externalId, { chars: String(text).length });
  }

  allowedRate(key) {
    const now = this.now();
    const bucket = (this.rate.get(key) || []).filter(time => now - time < 60000);
    if (bucket.length >= 20) { this.rate.set(key, bucket); return false; }
    bucket.push(now);
    this.rate.set(key, bucket);
    if (this.rate.size > 500) this.rate.delete(this.rate.keys().next().value);
    return true;
  }

  abortRuns(platform, externalId) {
    for (const run of this.runs.values()) {
      if ((!platform || run.platform === platform) && (!externalId || run.externalId === externalId)) run.controller.abort();
    }
  }

  denySteps(platform) {
    for (const [key, step] of [...this.steps]) {
      if (!key.startsWith(platform + ':')) continue;
      this.steps.delete(key);
      step.decide(false);
    }
  }

  toolsAllowed(platform, externalId) {
    const saved = this.config.platforms[platform];
    return TOOL_PLATFORMS.includes(platform) && saved?.enabled === true && saved.config?.tools === true && this.isPaired(platform, externalId);
  }

  // One message can ask for several steps, one at a time. The desktop approval
  // id stays on this side. The chat only receives a code that works once.
  toolAccess(platform, externalId, meta) {
    if (!this.toolsAllowed(platform, externalId)) return null;
    const key = platform + ':' + externalId;
    const adapter = this.adapters.get(platform);
    return {
      platform, externalId,
      allowed: () => this.toolsAllowed(platform, externalId),
      writes: () => this.toolsAllowed(platform, externalId) && this.config.platforms[platform].config.write === true,
      ...(typeof adapter?.sendFile === 'function' && { sendFile: async (name, bytes) => {
        await adapter.sendFile(externalId, { name, bytes, meta });
        this.audit('file-sent', platform, externalId, { bytes: bytes.length });
      } }),
      ask: (approval, decide) => {
        const code = approvalCode();
        const step = { code, decide, name: approval.name, place: conversation(meta) };
        this.steps.set(key, step);
        this.expired.delete(key);
        this.audit('approval-requested', platform, externalId, { tool: approval.name });
        const seconds = (approval.expiresAt - Date.now()) / 1000;
        this.send(platform, externalId, approvalMessage(platform, { name: approval.name, args: approval.args, code, seconds }), meta)
          .catch(() => { this.audit('send-failed', platform, externalId, { tool: approval.name }); decide(false); });
        return true;
      },
      // Runs when the step was answered, expired or stopped.
      settled: () => {
        const step = this.steps.get(key);
        this.steps.delete(key);
        if (step) this.expired.set(key, step.code);
        if (this.expired.size > 200) this.expired.delete(this.expired.keys().next().value);
      }
    };
  }

  // An answer must skip the queue below, because the message that asked for
  // the step is still running at the head of it.
  answerStep(payload, platform, externalId) {
    const key = platform + ':' + externalId;
    const step = this.steps.get(key);
    const answer = approvalReply(payload.text);
    const late = !step && answer?.allow && this.expired.get(key) === answer.code;
    if (!late && (!step || step.place !== conversation(payload.meta)) || !this.isPaired(platform, externalId)) return null;
    this.audit('inbound', platform, externalId, { chars: String(payload.text ?? '').length });
    if (!this.allowedRate(key + ':in')) {
      this.audit('rate-limited', platform, externalId, {});
      return Promise.resolve({ replied: false, limited: true });
    }
    let text;
    if (late) text = 'That step is no longer waiting. Send your request again if you still need it.';
    else if (answer && (!answer.allow || answer.code === step.code)) {
      this.steps.delete(key);
      const { approved } = step.decide(answer.allow);
      this.audit(approved ? 'approval-allowed' : 'approval-denied', platform, externalId, { tool: step.name });
      text = approved ? 'Allowed. Working on it.' : answer.allow ? 'That step expired. Jarvis will answer without it.' : 'Denied. Jarvis will answer without it.';
    } else {
      text = 'Jarvis is waiting for your answer first. Reply "allow ' + step.code + '" or "deny". This message was not sent to the model.';
    }
    return this.send(platform, externalId, text, payload.meta).then(() => ({ replied: true, text }),
      error => ({ replied: false, error: clean(error?.message || 'Send failed.', 160) }));
  }

  handleInbound(payload = {}) {
    const platform = String(payload.platform || '');
    const externalId = clean(payload.externalId, 160);
    const key = platform + ':' + externalId;
    const answered = this.answerStep(payload, platform, externalId);
    if (answered) return answered;
    const run = async () => this.processInbound(payload);
    const next = (this.queues.get(key) || Promise.resolve()).then(run, run).finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    this.queues.set(key, next);
    return next;
  }

  async ensureSession(platform, externalId, displayName) {
    let row = this.db.db.prepare('SELECT * FROM gateway_sessions WHERE platform=? AND externalId=?').get(platform, externalId);
    if (row) return row.chatId;
    if (typeof this.createChat !== 'function') throw new Error('Chat creation is unavailable.');
    const label = GATEWAY_PLATFORMS[platform]?.label || platform;
    const chat = await this.createChat({ title: (label + ' · ' + (displayName || externalId)).slice(0, 80) });
    if (!chat?.id) throw new Error('Could not create a chat for this gateway.');
    this.db.db.prepare(`INSERT INTO gateway_sessions(id,platform,externalId,chatId,updatedAt) VALUES (?,?,?,?,?)
      ON CONFLICT(platform,externalId) DO UPDATE SET chatId=excluded.chatId, updatedAt=excluded.updatedAt`)
      .run(randomUUID(), platform, externalId, chat.id, new Date(this.now()).toISOString());
    this.audit('session', platform, externalId, { chatId: chat.id });
    return chat.id;
  }

  async processInbound(payload) {
    const platform = String(payload.platform || '');
    const externalId = clean(payload.externalId, 160);
    const displayName = clean(payload.displayName, 100);
    const text = String(payload.text ?? '').trim().slice(0, 4000);
    const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {};
    const files = Array.isArray(payload.files) ? payload.files.slice(0, 4) : [];
    if (!GATEWAY_PLATFORMS[platform] || !externalId || (!text && !files.length)) return { replied: false };
    this.audit('inbound', platform, externalId, { chars: text.length });
    if (!this.allowedRate(platform + ':' + externalId + ':in')) {
      this.audit('rate-limited', platform, externalId, {});
      return { replied: false, limited: true };
    }
    const reply = async (body, extra = {}) => {
      const content = String(body ?? '').trim().slice(0, 16000) || 'Jarvis has nothing to send.';
      try {
        await this.send(platform, externalId, content, { ...meta, ...extra });
        return { replied: true, text: content };
      } catch (error) {
        this.audit('send-failed', platform, externalId, { error: clean(error?.message || '', 160) });
        return { replied: false, error: clean(error?.message || 'Send failed.', 160) };
      }
    };
    const pairMatch = text.match(/^\/pair(?:\s+(\S+))?\s*$/i);
    if (pairMatch) {
      if (!pairMatch[1]) return reply('Send your pairing code like this: /pair ABCD-EFGH. Generate one in Jarvis under Agent Hub > Gateways.');
      if (this.isPaired(platform, externalId)) return reply('This chat is already paired with Jarvis.');
      const result = this.usePairing(pairMatch[1], platform, externalId, displayName);
      if (result.ok) return reply('Paired. This chat is now linked to Jarvis. Send /help for commands or just type a message.');
      this.audit('pair-failed', platform, externalId, {});
      if (result.wrongPlatform) return reply('That pairing code was created for a different messaging app. Generate a new code for this platform in Agent Hub > Gateways.');
      return reply('That pairing code is not valid or has expired. Generate a new code in Jarvis under Agent Hub > Gateways.');
    }
    if (!this.isPaired(platform, externalId)) {
      if (platform === 'email') return { replied: false, ignored: true };
      this.audit('unpaired', platform, externalId, {});
      const last = this.rate.get('notice:' + platform + ':' + externalId);
      const now = this.now();
      if (last && now - last < 60000) return { replied: false, ignored: true };
      this.rate.set('notice:' + platform + ':' + externalId, now);
      return reply('This Jarvis instance is private. Ask the owner for a pairing code, then send: /pair YOUR-CODE');
    }
    const command = text.toLowerCase();
    if (command === '/help' || command === '/start') {
      return reply('Jarvis commands:\n/new — start a fresh chat for this conversation\n/status — check that this chat is paired\n/help — show this list\n\nAny other message goes to Jarvis using the model selected on the desktop. ' +
        (this.toolsAllowed(platform, externalId)
          ? 'Jarvis can ask to use read-only tools: web search, web pages, workspace files, calculations and time zones. Reply "allow" with the code to run a step once, or "deny" to skip tools for that message. ' + (this.config.platforms[platform].config.write ? 'It can also ask to create new files and schedules. ' : '') + 'You can send photos, documents and voice messages. Desktop actions are not available here.'
          : 'Tools are off for this chat.'));
    }
    if (command === '/status') {
      const session = this.db.db.prepare('SELECT id FROM gateway_sessions WHERE platform=? AND externalId=?').get(platform, externalId);
      return reply('Paired and connected. ' + (displayName ? 'Hello ' + displayName + '. ' : '') + (session ? 'This conversation has an active chat.' : 'Your next message starts a new chat.') +
        (this.toolsAllowed(platform, externalId) ? ' Tools are on and ask here first.' : ' Tools are off.'));
    }
    if (command === '/new') {
      this.db.db.prepare('DELETE FROM gateway_sessions WHERE platform=? AND externalId=?').run(platform, externalId);
      this.audit('new-session', platform, externalId, {});
      return reply('Started a new chat. Your next message begins fresh.');
    }
    if (typeof this.handler !== 'function') return reply('Jarvis is not ready to answer messages yet.');
    const key = platform + ':' + externalId;
    const controller = new AbortController();
    this.runs.set(key, { platform, externalId, controller });
    const adapter = this.adapters.get(platform);
    const typing = () => { Promise.resolve(adapter?.typing?.(externalId, meta)).catch(() => {}); };
    typing();
    const shown = setInterval(typing, 5000);
    shown.unref?.();
    try {
      const chatId = await this.ensureSession(platform, externalId, displayName);
      const result = await this.handler({ platform, externalId, displayName, text, chatId, meta, files,
        signal: controller.signal, access: this.toolAccess(platform, externalId, meta) });
      if (controller.signal.aborted) return { replied: false };
      const answer = typeof result === 'string' ? result : result?.text;
      return reply(answer || 'Jarvis finished without a reply.');
    } catch (error) {
      if (controller.signal.aborted) return { replied: false };
      this.audit('handler-error', platform, externalId, { error: clean(error?.message || 'error', 200) });
      return reply('Jarvis could not complete that request right now. Check the desktop app or try again shortly.');
    } finally {
      clearInterval(shown);
      this.runs.delete(key);
    }
  }

  async close() {
    this.started = false;
    this.abortRuns();
    for (const platform of new Set([...this.adapters.keys(), ...this.startRetries.keys()])) await this.stopPlatform(platform);
    await Promise.allSettled([...this.queues.values()]);
  }
}
