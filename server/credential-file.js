import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { secretPath } from './secrets.js';

function storageError(message) {
  return Object.assign(new Error(message), { status: 503, expose: true });
}
const locked = () => storageError('Secure storage is unavailable. Open Jarvis on the desktop and unlock your OS keychain.');
const unreadable = () => storageError('Saved credentials cannot be read. Use the original OS account and keychain. The file was left unchanged.');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function available(protect) {
  try { return protect?.available() === true; } catch { return false; }
}

// Verify the current OS key can read the result before replacing an older file.
export function sealText(protect, text) {
  if (!available(protect)) throw locked();
  try {
    const blob = protect.encrypt(text);
    if (typeof blob === 'string' && blob && blob !== text && protect.decrypt(blob) === text) return blob;
  } catch { /* Do not include provider errors or secret bytes in diagnostics. */ }
  throw locked();
}

export function credentialFile(file, protect) {
  const scope = path.basename(file);
  async function write(value) {
    if (!record(value)) throw unreadable();
    // Empty stores contain no secrets and must work in local-only Node sessions.
    const output = Object.keys(value).length
      ? { jarvisCredentialVersion: 1, ciphertext: sealText(protect, JSON.stringify({ scope, value })) }
      : {};
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(tmp, JSON.stringify(output) + '\n', { flag: 'wx', mode: 0o600 });
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
    return file;
  }

  async function read(fallback = {}) {
    let raw;
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
    let stored;
    try { stored = JSON.parse(raw); } catch { throw unreadable(); }
    if (!record(stored)) throw unreadable();
    if (!Object.hasOwn(stored, 'jarvisCredentialVersion') && !Object.hasOwn(stored, 'ciphertext')) {
      // Legacy JSON. Never return credentials until the encrypted replacement is committed.
      if (Object.keys(stored).length) await write(stored);
      return stored;
    }
    if (!available(protect)) throw locked();
    try {
      if (stored.jarvisCredentialVersion === 1 && typeof stored.ciphertext === 'string') {
        const decoded = JSON.parse(protect.decrypt(stored.ciphertext));
        if (decoded.scope === scope && record(decoded.value)) return decoded.value;
      }
    } catch { /* Malformed or locked data must never be reset to an empty object. */ }
    throw unreadable();
  }
  return { read, write };
}

export function credentials(dataDir, name, protect) {
  return credentialFile(secretPath(dataDir, name), protect);
}

// Migrate credentials for disabled integrations too, before starting any adapters.
export async function migrateIntegrations(dataDir, protect) {
  const dir = path.join(dataDir, 'secrets');
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (entry.isFile() && /^(?:(?:gateway|mcp)-[a-z0-9-]+|web-session)\.json$/.test(entry.name)) {
      await credentials(dataDir, entry.name.slice(0, -5), protect).read();
    }
  }
}
