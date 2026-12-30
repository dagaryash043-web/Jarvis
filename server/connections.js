import { randomUUID } from 'node:crypto';
import { readSecret, writeSecret } from './secrets.js';
import { available, sealText } from './credential-file.js';

// Provider metadata stays readable. Every saved credential requires OS encryption.
const FILE = 'providers';
const empty = () => ({ connections: {}, custom: {}, registrations: [], hostId: 'urn:uuid:' + randomUUID() });

export class Connections {
  constructor({ dataDir, protect }) {
    Object.assign(this, { dataDir, protect, data: null, writes: Promise.resolve() });
  }

  // Names come from requests, so inherited properties must not count.
  own(kind, id) { return Object.hasOwn(this.data[kind], id) ? this.data[kind][id] : undefined; }

  get encrypts() { return available(this.protect); }

  load() {
    return this.loading ??= readSecret(this.dataDir, FILE, null).then(async saved => {
      this.data = { ...empty(), ...saved };
      const plain = [...Object.values(this.data.connections), ...Object.values(this.data.custom)].some(item => item.secret?.plain);
      if (plain) await this.update(() => {});
    }).catch(error => { this.data = null; this.loading = null; throw error; });
  }

  // Changes happen one after another and are on disk before they count.
  update(change) {
    const run = this.writes.then(async () => {
      const next = structuredClone(this.data);
      const result = await change(next);
      for (const item of [...Object.values(next.connections), ...Object.values(next.custom)])
        if (item.secret?.plain) item.secret = this.seal(item.secret.plain);
      await writeSecret(this.dataDir, FILE, next);
      this.data = next;
      return result;
    });
    this.writes = run.catch(() => {});
    return run;
  }

  seal(secret) { return { sealed: sealText(this.protect, JSON.stringify(secret)) }; }

  // null means that this Jarvis cannot read it, for example after the Windows
  // account changed. The owner has to connect again.
  open(item) {
    const saved = item?.secret;
    if (!saved) return {};
    try { return this.encrypts ? JSON.parse(this.protect.decrypt(saved.sealed)) : null; } catch { return null; }
  }
}
