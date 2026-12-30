import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { credentialFile, credentials } from '../server/credential-file.js';
import { Connections } from '../server/connections.js';
import { startServer } from '../server/index.js';
import { testProtection } from './test-protection.js';

const marker = 'fixture-' + randomUUID();
const locked = { available: () => false };
async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-storage-'));
  t.after(() => fs.rm(dir, { force: true, recursive: true, maxRetries: 5 }));
  return dir;
}
const start = (dataDir, protect) => startServer({ dataDir, protect, host: '127.0.0.1',
  port: 0, allowRemote: false, preloadModel: false,
  sandboxOptions: { execProbe: async () => ({ docker: { available: false }, wsl: { available: false } }) } });

test('Startup migrates legacy credentials, including disabled integrations, and reopens them', async t => {
  const dir = await folder(t), protect = testProtection(), id = randomUUID();
  await fs.mkdir(path.join(dir, 'secrets'));
  const files = {
    'secrets.json': { [id]: marker },
    'account-secrets.json': { chatgpt: { apiKey: marker } },
    'secrets/mcp-offline.json': { env: { TOKEN: marker }, headers: { Authorization: marker } },
    'secrets/gateway-telegram.json': { token: marker },
    'secrets/web-session.json': { key: marker },
    'secrets/providers.json': { connections: { groq: { secret: { plain: { key: marker } } } },
      custom: { example: { secret: { plain: { headers: { test: marker } } } } } }
  };
  for (const [file, value] of Object.entries(files)) await fs.writeFile(path.join(dir, file), JSON.stringify(value));
  for (let pass = 0; pass < 2; pass++) {
    const server = await start(dir, protect);
    try {
      for (const [name, value] of Object.entries(files)) {
        const file = path.join(dir, name);
        const raw = await fs.readFile(file, 'utf8');
        assert.ok(!raw.includes(marker), name);
        if (name.endsWith('providers.json')) {
          const vault = new Connections({ dataDir: dir, protect });
          await vault.load();
          assert.equal(vault.open(vault.own('connections', 'groq')).key, marker);
          assert.equal(vault.open(vault.own('custom', 'example')).headers.test, marker);
          assert.ok(!raw.includes('"plain"'));
        } else assert.deepEqual(await credentialFile(file, protect).read(), value);
      }
      assert.ok(!(await fs.readdir(dir, { recursive: true })).some(n => n.endsWith('.tmp')));
    } finally { await server.close(); }
  }
});

test('Fresh cloud, account, MCP and gateway secrets are encrypted and usable', async t => {
  const dir = await folder(t), protect = testProtection(), server = await start(dir, protect);
  try {
    const model = await server.store.addCloudModel({ name: 'Example', model: 'sample', baseUrl: 'https://example.test/v1', apiKey: marker });
    assert.equal((await server.store.getCloudModelWithKey(model.id)).apiKey, marker);
    await server.accounts.writeSecrets({ chatgpt: { apiKey: marker } });
    assert.equal((await server.accounts.readSecrets()).chatgpt.apiKey, marker);
    await server.agent.gateways.savePlatform('telegram', { enabled: false, secrets: { token: marker } });
    assert.equal((await credentials(dir, 'gateway-telegram', protect).read()).token, marker);
    const mcp = credentials(dir, 'mcp-test', protect);
    await mcp.write({ env: { TOKEN: marker } });
    assert.equal((await mcp.read()).env.TOKEN, marker);
    for (const name of await fs.readdir(dir, { recursive: true })) {
      if (name.endsWith('.json')) assert.ok(!(await fs.readFile(path.join(dir, name), 'utf8')).includes(marker), name);
    }
  } finally { await server.close(); }
});

test('Without secure storage local startup works but credential writes fail closed', async t => {
  const dir = await folder(t), server = await start(dir, locked);
  try {
    await assert.rejects(server.store.addCloudModel({ name: 'Test', model: 'm', baseUrl: 'https://example.test/v1', apiKey: marker }), /Secure storage/);
    assert.deepEqual(await server.store.getCloudModels(), []);
    await assert.rejects(server.accounts.writeSecrets({ chatgpt: { apiKey: marker } }), /Secure storage/);
    await assert.rejects(server.agent.gateways.savePlatform('telegram', { enabled: false, secrets: { token: marker } }), /Secure storage/);
    await assert.rejects(credentials(dir, 'mcp-test', locked).write({ env: { TOKEN: marker } }), /Secure storage/);
    assert.throws(() => server.store.providerModels.vault.seal({ key: marker }), /Secure storage/);
    for (const name of ['secrets.json', 'account-secrets.json']) assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, name))), {});
  } finally { await server.close(); }
});

test('Failed migration leaves the original intact and reports no credential bytes', async t => {
  const dir = await folder(t), file = path.join(dir, 'secrets.json'), raw = JSON.stringify({ key: marker });
  await fs.writeFile(file, raw);
  for (const protect of [undefined, locked, { available: () => true, encrypt() { throw Error(marker); } },
    { available: () => true, encrypt: () => 'bad', decrypt: () => 'different' }]) {
    await assert.rejects(credentialFile(file, protect).read(), e => e.status === 503 && !e.message.includes(marker));
    assert.equal(await fs.readFile(file, 'utf8'), raw);
  }
  const vault = new Connections({ dataDir: dir, protect: locked });
  await fs.mkdir(path.join(dir, 'secrets'));
  const provider = path.join(dir, 'secrets/providers.json');
  const old = JSON.stringify({ custom: { old: { secret: { plain: { key: marker } } } } });
  await fs.writeFile(provider, old);
  await assert.rejects(vault.load(), /Secure storage/);
  assert.equal(await fs.readFile(provider, 'utf8'), old);
});

test('Wrong account, changed file scope, corrupt data and unknown versions are rejected', async t => {
  const dir = await folder(t), file = path.join(dir, 'secrets.json'), protect = testProtection();
  const vault = credentialFile(file, protect);
  await vault.write({ key: marker });
  const raw = await fs.readFile(file, 'utf8');
  await assert.rejects(credentialFile(file, testProtection()).read(), /cannot be read/);
  assert.equal(await fs.readFile(file, 'utf8'), raw);
  const other = path.join(dir, 'account-secrets.json');
  await fs.copyFile(file, other);
  await assert.rejects(credentialFile(other, protect).read(), /cannot be read/);
  for (const broken of ['{"key":' + marker, '{"jarvisCredentialVersion":2}', '{"ciphertext":"bad","jarvisCredentialVersion":1}']) {
    await fs.writeFile(file, broken);
    await assert.rejects(vault.read(), e => e.status === 503 && !e.message.includes(marker));
    assert.equal(await fs.readFile(file, 'utf8'), broken);
  }
});
