// Installs, uses, updates and removes Jarvis in a temporary folder.
//   node test.mjs [installer.exe | --unpacked] [--model]
// Use --unpacked for a smoke test without changing shortcuts or installation state.
// The full installer test needs a disposable Windows account.
// "--model" also answers one message with the first local model on this PC.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile), here = path.dirname(fileURLToPath(import.meta.url)), root = path.dirname(here);
const { _electron } = createRequire(path.join(root, 'package.json'))('playwright');
const { version } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const unpacked = process.argv.includes('--unpacked');
const setup = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || path.join(here, 'output', `Jarvis-Setup-${version}.exe`));
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\';
const registry = async (key, ...rest) => (await run('reg', ['query', KEY + key, ...rest]).catch(() => ({ stdout: '' }))).stdout;
const entry = async () => (await registry('Uninstall', '/s', '/f', 'Jarvis ' + version, '/d')).match(/^HKEY.*$/m)?.[0];
if (!unpacked && await entry()) throw Error('Jarvis is already installed. Use --unpacked or a disposable Windows account.');

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis setup ü-'));
const program = unpacked ? path.join(here, 'output', 'win-unpacked') : path.join(base, 'Jarvis program');
const local = path.join(base, 'local'), profile = path.join(base, 'profile');
const exe = path.join(program, 'Jarvis.exe'), data = path.join(local, 'Jarvis', 'data');
const windows = process.env.SystemRoot;
// A bare PC: no Node, Git or other developer tools.
const env = { ...process.env, PATH: [path.join(windows, 'System32'), windows, path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0')].join(';'),
  LOCALAPPDATA: local, JARVIS_PORT: '0', JARVIS_SILENT: '1', JARVIS_DOWNLOADS_DIR: path.join(base, 'downloads') };
delete env.Path; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
for (const name of Object.keys(env)) if (/^JARVIS_(DATA_DIR|LLAMA_GPU|HOST|ALLOW_REMOTE)$/.test(name)) delete env[name];

const step = async (name, work) => { const from = Date.now(), note = await work(); console.log(`ok  ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)${note ? ' - ' + note : ''}`); };
// NSIS reads the folder as the unquoted rest of the command line.
const install = () => new Promise((resolve, reject) => spawn(setup, ['/S', '/D=' + program], { windowsVerbatimArguments: true, stdio: 'ignore' })
  .once('error', reject).once('exit', code => code ? reject(Error('The installer ended with ' + code)) : resolve()));
const list = async () => (await fs.readdir(program, { recursive: true })).sort();
const start = async () => {
  const app = await _electron.launch({ executablePath: exe, cwd: base, env, args: ['--user-data-dir=' + profile], timeout: 60000 });
  const page = await app.firstWindow({timeout:45000}), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForLoadState('load');
  return { app, page, errors };
};
const call = (url, body) => running.page.evaluate(async ({ url, body }) => {
  const response = await fetch(url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw Error(url + ': ' + await response.text());
  return response.json();
}, { url, body });
const links = () => [[process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs']].map(parts => path.join(...parts, 'Jarvis.lnk'));

let running, failed = false;
try {
  let files;
  if (unpacked) {
    assert(fsSync.existsSync(exe), 'Run node installer/build.mjs --folder first');
    files = await list();
  } else await step('installs without questions or administrator rights', async () => {
    await install();
    files = await list();
    assert(fsSync.existsSync(exe) && await entry());
    for (const link of links()) assert(fsSync.existsSync(link), link);
    return files.length + ' files';
  });
  await step('contains only the program', async () => {
    const app = await fs.readdir(path.join(program, 'resources', 'app'));
    assert.deepEqual(app.filter(name => !name.endsWith('.cjs')).sort(), ['LICENSE', 'THIRD_PARTY.md', 'node_modules', 'package.json', 'public', 'server']);
    for (const name of ['LICENSE', 'THIRD_PARTY.md', 'server/catalog-licence.txt']) {
      const packaged = await fs.readFile(path.join(program, 'resources', 'app', name));
      assert.deepEqual(packaged, await fs.readFile(path.join(root, name)), name + ' differs from the source');
    }
    const odd = files.filter(name => /\.(gguf|db|sqlite|jks|keystore|log|env)$/i.test(name) || /cuda.*\.(dll|node)$/i.test(name));
    assert.deepEqual(odd, []);
    // Nothing about the PC that built it.
    const own = files.filter(name => name.startsWith(path.join('resources', 'app') + path.sep) && !name.includes('node_modules') && /\.(c?js|mjs|json|html|css|ps1|txt|webmanifest)$/i.test(name));
    assert(own.length > 100);
    const secrets = [os.userInfo().username, os.hostname(), root].map(text => text.toLowerCase());
    for (const name of own) {
      const text = (await fs.readFile(path.join(program, name), 'utf8')).toLowerCase().replaceAll('\\\\', '\\');
      for (const secret of secrets) assert(!text.includes(secret), name + ' mentions this PC');
    }
  });
  await step('includes an isolated Python runtime and Magma without requiring a GPU', async () => {
    const backend=path.join(program,'resources','backend');
    const runtime=path.join(backend,'python','python.exe');
    const {stdout}=await run(runtime,['-IB','-c','import sys;sys.path.insert(0,sys.argv[1]);from magma import engine,server;print(engine.swa_capacity(262144,2048,512))',backend],{env});
    assert.equal(stdout.trim(),'4096');
    await run(runtime,['-IB',path.join(backend,'launch.py'),'--help'],{env});
    await fs.access(path.join(backend,'python','LICENSE.txt'));
    await fs.access(path.join(backend,'LICENSE'));
  });
  await step('starts and keeps its data outside the program folder', async () => {
    running = await start();
    const { app, page, errors } = running;
    const info = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion() }));
    assert.deepEqual(info, { packaged: true, version });
    await page.locator('textarea').first().waitFor({ timeout: 30000 });
    assert(fsSync.existsSync(data), 'data folder');
    // A separate local provider can already be serving the default endpoint.
    await page.locator('#tab-market').waitFor({state:'attached'});
    const {models}=await call('/api/models');
    if(models?.length){
      await page.waitForFunction(()=>document.querySelector('#user-name').textContent.length>0);
      assert.equal(await page.locator('#model-notice').isVisible(),false);
    }else{
      await page.locator('#model-notice.calm').waitFor({timeout:15000});
      assert.equal(await page.locator('#model-notice-text').textContent(),'Choose a model to get started');
    }
    await page.screenshot({ path: path.join(here, 'output', 'first-start.png') });
    assert.deepEqual(errors, []);
  });
  await step('health check finds the model engine and the browser', async () => {
    const report = await call('/api/doctor');
    const row = id => report.checks.find(check => check.id === id);
    for (const id of ['engine', 'browser', 'database']) assert.equal(row(id)?.state, 'ok', id + ': ' + row(id)?.text);
    return report.checks.map(check => check.id + ' ' + check.state).join(', ');
  });
  if (process.argv.includes('--model')) await step('answers with a local model', async () => {
    const { models } = await call('/api/local-models/scan', {});
    const model = models.find(entry => /muse/i.test(entry.name)) || models[0];
    assert(model, 'No local model on this PC');
    await call(`/api/local-models/${encodeURIComponent(model.id)}/use`, {});
    const chat = await call('/api/chats', {});
    const text = await running.page.evaluate(async ({ id, modelId }) => (await fetch(`/api/chat/${id}/stream`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '/ask What is 6 times 7? Answer with the number.', expectedModel: { type: 'gguf', id: modelId } }) })).text(),
    { id: chat.id ?? chat.chat.id, modelId: model.id });
    const events = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    const done = events.find(event => event.type === 'done');
    assert.match(done?.message.content || JSON.stringify(events.at(-1)), /42/);
    const gpu = await call('/api/doctor');
    return model.name + ', ' + gpu.checks.find(check => check.id === 'engine').text;
  });
  if (!unpacked) await step('updates while it is running and keeps the data', async () => {
    await fs.writeFile(path.join(data, 'keep-me.txt'), 'kept');
    const closed = running.app.waitForEvent('close', { timeout: 60000 });
    await install();
    await closed;
    running = null;
    assert.deepEqual(await list(), files);
    assert.equal(await fs.readFile(path.join(data, 'keep-me.txt'), 'utf8'), 'kept');
    running = await start();
    await running.page.locator('textarea').first().waitFor({ timeout: 30000 });
    assert.deepEqual(running.errors, []);
    await running.app.evaluate(({ app }) => app.quit()).catch(() => {});
    await running.app.close().catch(() => {});
    running = null;
  });
  await step('left the program folder unchanged while in use', async () => assert.deepEqual(await list(), files));
} catch (error) {
  failed = true;
  console.error('FAILED', error);
} finally {
  await running?.app.close().catch(() => {});
}
try {
  if (!unpacked) await step('uninstalls completely and keeps the chats', async () => {
    const remove = path.join(program, 'Uninstall Jarvis.exe');
    // It copies itself to a temporary folder first, so wait for the result.
    await run(remove, ['/S']);
    for (let i = 0; i < 120 && (fsSync.existsSync(exe) || await entry()); i++) await delay(500);
    assert(!fsSync.existsSync(exe) && !await entry());
    for (const link of links()) assert(!fsSync.existsSync(link), link);
    if (!failed) assert(fsSync.existsSync(path.join(data, 'keep-me.txt')));
  });
} catch (error) { failed = true; console.error('FAILED', error); }
await delay(500);
await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(error => console.error('Left behind: ' + base, error.message));
process.exitCode = failed ? 1 : 0;
