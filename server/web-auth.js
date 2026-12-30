import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './store.js';
import { available, credentials } from './credential-file.js';

export const COOKIE_NAME = 'jarvis_session';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOKEN_PREFIX = 'jwl_';
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

const normaliseCode = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashCode = code => createHash('sha256').update('jarvis-web-pair:' + normaliseCode(code)).digest('hex');
const hashToken = token => createHash('sha256').update(String(token)).digest('hex');

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try { cookies[name] = decodeURIComponent(value); } catch { cookies[name] = value; }
  }
  return cookies;
}

export class WebAuth {
  constructor({ db, dataDir, protect, now = () => Date.now(), pairTtlMs = 10 * 60 * 1000, sessionTtlMs = 30 * 24 * 60 * 60 * 1000, randomCode } = {}) {
    if (!db) throw new Error('WebAuth needs the agent database');
    this.db = db;
    this.dataDir = path.resolve(dataDir);
    this.protect = protect;
    this.now = now;
    this.pairTtlMs = pairTtlMs;
    this.sessionTtlMs = sessionTtlMs;
    this.randomCode = randomCode || (() => {
      let raw = '';
      const bytes = randomBytes(8);
      for (let i = 0; i < 8; i++) raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      return raw.slice(0, 4) + '-' + raw.slice(4);
    });
    this.attempts = new Map();
  }

  async init() {
    // Local-only sessions use the token hashes in the database and need no new key.
    const session = credentials(this.dataDir, 'web-session', this.protect);
    const existing = await session.read(null);
    if (!existing?.key && available(this.protect)) await session.write( { key: randomBytes(32).toString('hex'), createdAt: new Date(this.now()).toISOString() });
  }

  audit(kind, detail) {
    try {
      this.db.db.prepare('INSERT INTO web_audit(at,kind,detail) VALUES (?,?,?)')
        .run(new Date(this.now()).toISOString(), String(kind), detail === undefined ? null : JSON.stringify(detail).slice(0, 2000));
    } catch { /* audit is best effort */ }
  }

  listAudit(limit = 40) {
    const rows = this.db.db.prepare('SELECT * FROM web_audit ORDER BY id DESC LIMIT ?').all(Math.max(1, Math.min(200, Number(limit) || 40)));
    return rows.map(row => {
      let detail = null;
      try { detail = row.detail ? JSON.parse(row.detail) : null; } catch { detail = null; }
      return { id: row.id, at: row.at, kind: row.kind, detail };
    });
  }

  createPairing() {
    const now = this.now();
    this.db.db.prepare('DELETE FROM web_pairs WHERE expiresAt < ? OR (usedAt IS NOT NULL AND usedAt < ?)').run(now - 3600000, now - 86400000);
    let code = '';
    for (let attempt = 0; attempt < 6; attempt++) {
      const candidate = this.randomCode();
      const hash = hashCode(candidate);
      if (!this.db.db.prepare('SELECT 1 AS ok FROM web_pairs WHERE code=?').get(hash)) { code = candidate; break; }
    }
    if (!code) throw new HttpError(503, 'Could not create a pairing code. Try again.');
    const expiresAt = now + this.pairTtlMs;
    this.db.db.prepare('INSERT INTO web_pairs(code,expiresAt,usedAt,createdAt) VALUES (?,?,?,?)').run(hashCode(code), expiresAt, null, now);
    this.audit('pair-code', { expiresAt });
    return { code, expiresAt: new Date(expiresAt).toISOString(), expiresInSeconds: Math.round(this.pairTtlMs / 1000) };
  }

  createToken(name, { kind = 'web' } = {}) {
    const label = clean(name, 60) || 'Web browser';
    const raw = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const id = randomUUID();
    const now = new Date(this.now()).toISOString();
    this.db.db.prepare('INSERT INTO web_tokens(id,name,tokenHash,createdAt,lastUsedAt,revokedAt) VALUES (?,?,?,?,?,?)')
      .run(id, label, hashToken(raw), now, null, null);
    this.audit('token-created', { id, name: label, kind });
    return { id, token: raw, name: label, createdAt: now };
  }

  rateLimited(ip) {
    const now = this.now();
    const bucket = (this.attempts.get(ip) || []).filter(time => now - time < 10 * 60 * 1000);
    if (bucket.length >= 12) { this.attempts.set(ip, bucket); return true; }
    bucket.push(now);
    this.attempts.set(ip, bucket);
    if (this.attempts.size > 200) this.attempts.delete(this.attempts.keys().next().value);
    return false;
  }

  claimPairing(code, deviceName, ip = 'local') {
    if (this.rateLimited(ip)) throw new HttpError(429, 'Too many pairing attempts. Wait a few minutes and try again.');
    const normalised = normaliseCode(code);
    if (normalised.length !== 8) throw new HttpError(400, 'Enter the 8-character pairing code from Jarvis.');
    const hash = hashCode(code);
    const row = this.db.db.prepare('SELECT * FROM web_pairs WHERE code=?').get(hash);
    const now = this.now();
    if (!row || row.usedAt || row.expiresAt <= now) {
      this.audit('pair-failed', {});
      throw new HttpError(400, 'That pairing code is invalid or expired. Generate a new one in Jarvis.');
    }
    const claimed = this.db.db.prepare('UPDATE web_pairs SET usedAt=? WHERE code=? AND usedAt IS NULL').run(now, hash);
    if (!claimed.changes) throw new HttpError(409, 'That pairing code was already used.');
    const name = clean(deviceName, 60) || 'Web browser';
    const created = this.createToken(name, { kind: 'pair' });
    this.audit('paired', { id: created.id, name });
    return created;
  }

  resolveToken(raw) {
    if (typeof raw !== 'string' || !raw.startsWith(TOKEN_PREFIX) || raw.length > 120) return null;
    const row = this.db.db.prepare('SELECT * FROM web_tokens WHERE tokenHash=?').get(hashToken(raw));
    if (!row || row.revokedAt || this.now()>=Date.parse(row.createdAt)+this.sessionTtlMs) return null;
    const now = this.now();
    const last = row.lastUsedAt ? Date.parse(row.lastUsedAt) : 0;
    if (!last || now - last > 60000) {
      try { this.db.db.prepare('UPDATE web_tokens SET lastUsedAt=? WHERE id=?').run(new Date(now).toISOString(), row.id); } catch { /* ignore */ }
    }
    return { id: row.id, name: row.name, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt };
  }

  tokenFromRequest(req) {
    const header = String(req.headers?.authorization || '');
    const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    if (bearer) {
      const record = this.resolveToken(bearer);
      if (record) return { token: bearer, record, via: 'bearer' };
    }
    const cookie = parseCookies(req.headers?.cookie)[COOKIE_NAME];
    if (cookie) {
      const record = this.resolveToken(cookie);
      if (record) return { token: cookie, record, via: 'cookie' };
    }
    return null;
  }

  authenticate(req) {
    return this.tokenFromRequest(req);
  }

  cookieHeader(token, { secure = false } = {}) {
    return COOKIE_NAME + '=' + encodeURIComponent(token) + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + Math.floor(this.sessionTtlMs / 1000) + (secure ? '; Secure' : '');
  }

  listDevices() {
    const rows = this.db.db.prepare('SELECT id,name,createdAt,lastUsedAt,revokedAt FROM web_tokens ORDER BY createdAt DESC').all();
    return rows.map(row => ({ id: row.id, name: row.name, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt || null, revokedAt: row.revokedAt || null, active: !row.revokedAt && this.now() < Date.parse(row.createdAt) + this.sessionTtlMs }));
  }

  revoke(id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'Choose a paired device.');
    const row = this.db.db.prepare('SELECT id FROM web_tokens WHERE id=?').get(id);
    if (!row) throw new HttpError(404, 'That device is no longer paired.');
    this.db.db.prepare('UPDATE web_tokens SET revokedAt=? WHERE id=? AND revokedAt IS NULL').run(new Date(this.now()).toISOString(), id);
    this.audit('token-revoked', { id });
    return { revoked: true, id };
  }
}
