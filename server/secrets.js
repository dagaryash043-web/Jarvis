import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Metadata containers with individually sealed payloads. Other integration
// credentials go through the whole-file encryption in credential-file.js.
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function secretPath(dataDir, name) {
  if (!NAME.test(String(name || ''))) throw new Error('Invalid secret name');
  return path.join(path.resolve(dataDir), 'secrets', name + '.json');
}

export async function readSecret(dataDir, name, fallback = null) {
  try {
    const raw = await fs.readFile(secretPath(dataDir, name), 'utf8');
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error('Cannot parse saved secure metadata.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid saved secure metadata.');
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

export async function writeSecret(dataDir, name, value) {
  const file = secretPath(dataDir, name);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const sealed = text => typeof text === 'string' && text.length > 0;
  const valid = name === 'providers'
    ? [...Object.values(value.connections), ...Object.values(value.custom)].every(item =>
      item.secret === undefined || (sealed(item.secret?.sealed) && Object.keys(item.secret).length === 1))
    : name === 'browser-signins' ? Object.values(value.sites).every(site => sealed(site.data))
    : name === 'whatsapp-linked' && sealed(value.encrypted);
  if (!valid) throw new Error('Expected sealed credentials.');
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
  return file;
}

export async function deleteSecret(dataDir, name) {
  await fs.rm(secretPath(dataDir, name), { force: true });
}

export async function hasSecret(dataDir, name) {
  return fs.access(secretPath(dataDir, name)).then(() => true, () => false);
}
