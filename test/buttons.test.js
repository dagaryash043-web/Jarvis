import { dynamicActions as listDynamicActions } from '../list-dyn-actions.js';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import {renderFile,documentText as readOfficeText} from '../server/documents.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_DOWN_MESSAGE = 'Local model is not running - start it or choose another model in Settings';
const ORB_SHA256 = 'B65DABDBB4E201279A16D0117255DD5D7ADAB2E1606ED201A4BDB19E5BCC772F';

const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

// Playwright waits for stable frames before a click. Keep isolated Electron
// windows rendering when another Windows test covers them or takes focus.
function testWindowArgs(profile) {
  return ['.', '--user-data-dir=' + profile, '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion', '--disable-gpu-vsync'];
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([:\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = re.exec(raw))) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

// ---------------------------------------------------------------------------
// Static tests: every button, role-button, menu item and action is accounted for.
// ---------------------------------------------------------------------------

test('static: each app module parses before the wiring audit', () => {
  for (const dir of ['public', 'server']) {
    const folder = path.join(ROOT, dir);
    for (const file of fs.readdirSync(folder, { recursive: true }).map(String).filter(name => name.endsWith('.js'))) {
      execFileSync(process.execPath, ['--check', path.join(folder, file)], { windowsHide: true });
    }
  }
});

test('static: every button, role button, menu item and action is wired', () => {
  const html = read('public/index.html');
  const actionsSource = read('public/actions.js');
  const appSource = read('public/app.js');
  const markdownSource = read('public/markdown.js');
  const css = read('public/styles.css');
  const serverSource = read('server/index.js');

  const actionBlock = actionsSource.slice(actionsSource.indexOf('return {'), actionsSource.lastIndexOf('};'));
  const actionKeys = [...actionBlock.matchAll(/^\s*'([a-z0-9-]+)':/gm)].map((match) => match[1]);
  assert.ok(actionKeys.length >= 40, 'actions.js should register all UI actions');
  assert.equal(new Set(actionKeys).size, actionKeys.length, 'action keys must be unique');
  const actionSet = new Set(actionKeys);

  // Static buttons, role buttons, tabs, switches and menu items in index.html.
  const buttonTags = [...html.matchAll(/<button\b([^>]*)>/gi)];
  assert.ok(buttonTags.length > 20, 'expected static buttons in index.html');
  const staticActions = new Set();
  for (const match of buttonTags) {
    const attrs = parseAttrs(match[1]);
    assert.ok(attrs.type, 'every static <button> needs an explicit type: ' + match[0]);
    if (attrs['data-action']) {
      assert.ok(actionSet.has(attrs['data-action']), 'unknown static button action: ' + attrs['data-action']);
      staticActions.add(attrs['data-action']);
    } else {
      assert.equal(attrs.type, 'submit', 'non-action buttons must be form submit buttons: ' + match[0]);
    }
    if (attrs.role) {
      assert.ok(attrs['data-action'] || attrs.type === 'submit', 'role control needs an action: ' + match[0]);
    }
  }

  // Every button needs an accessible name (aria-label, title or visible text).
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attrs = parseAttrs(match[1]);
    const text = match[2].replace(/<[^>]*>/g, '').trim();
    assert.ok(attrs['aria-label'] || text || attrs.title, 'button has no accessible name: ' + match[0].slice(0, 120));
  }

  // Any non-button element with a button/menu/tab/switch role must carry data-action.
  const roleControls = new Set(['button', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'tab', 'switch']);
  for (const match of html.matchAll(/<([a-zA-Z][\w:-]*)\b([^>]*)>/g)) {
    const tag = match[1].toLowerCase();
    const attrs = parseAttrs(match[2]);
    if (!attrs.role || !roleControls.has(attrs.role)) continue;
    if (tag !== 'button') {
      assert.ok(actionSet.has(attrs['data-action']), 'role control without a wired action: ' + match[0]);
    }
    if (attrs['data-action']) {
      assert.ok(actionSet.has(attrs['data-action']), 'unknown role action: ' + attrs['data-action']);
      staticActions.add(attrs['data-action']);
    }
  }

  const dynamicActions = listDynamicActions();
  for (const action of dynamicActions) {
    assert.ok(actionSet.has(action), 'dynamic action missing from actions.js: ' + action);
  }

  assert.doesNotMatch(appSource, /createElement\(['"]button['"]\)\.dataset\.action/, 'Detached audit buttons are not UI');

  // Every registered action is referenced somewhere (static markup or dynamic code).
  const referenced = new Set([...staticActions, ...dynamicActions]);
  for (const action of actionKeys) {
    assert.ok(referenced.has(action), 'action is registered but never referenced: ' + action);
  }

  // Every ctx helper used by actions.js is provided by createActions() in app.js.
  const ctxNames = new Set([...actionsSource.matchAll(/ctx\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]));
  const createBlock = appSource.slice(appSource.indexOf('const actions = createActions({'));
  const createBody = createBlock.slice(0, createBlock.indexOf('});'));
  const provided = new Set([...createBody.matchAll(/^\s{2}([A-Za-z_$][\w$]*),?\s*$/gm)].map((match) => match[1]));
  for (const name of ctxNames) {
    assert.ok(provided.has(name), 'actions.js uses ctx.' + name + ' but app.js does not provide it');
  }

  // No inline scripts, inline styles or inline event handlers in the markup.
  assert.equal(/\sstyle\s*=/i.test(html), false, 'index.html must not contain inline style attributes');
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'index.html must not contain inline event handlers');
  assert.equal(/<style\b/i.test(html), false, 'index.html must not contain inline style blocks');
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.match(parseAttrs(match[1]).src || '', /^\//, 'every script must be an external local file');
    assert.equal(match[2].trim(), '', 'scripts must not contain inline code');
  }
  const cspMeta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/i);
  assert.ok(cspMeta, 'CSP meta tag is required');
  assert.equal(cspMeta[1], "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:");
  for (const directive of ["default-src 'self'", "style-src 'self'", "script-src 'self'", "img-src 'self' data:"]) {
    assert.ok(serverSource.includes(directive), 'server CSP must include ' + directive);
  }
  assert.equal(serverSource.includes('unsafe-inline'), false, 'CSP must not allow unsafe-inline');

  // Required screens and controls exist in the markup.
  for (const id of [
    'sidebar', 'sidebar-toggle', 'plugins-nav', 'chats-list', 'projects-list',
    'jarvis-orb', 'empty-state', 'messages', 'composer', 'prompt', 'send-button',
    'enabled-plugins', 'composer-menu', 'plugins-screen', 'plugins-grid', 'plugin-search',
    'settings-dialog', 'model-dialog',
    'confirm-dialog', 'rename-dialog', 'project-dialog', 'plugin-dialog'
  ]) {
    assert.ok(html.includes('id="' + id + '"'), 'index.html is missing #' + id);
  }

  // Theme requirements.
  for (const colour of ['#000000', '#0A0A0A', '#141414', '#222222', '#EDEDED', '#9A9A9A', '#E3BC6A', '#1A1408']) {
    assert.ok(css.toLowerCase().includes(colour.toLowerCase()), 'styles.css is missing theme colour ' + colour);
  }
  assert.ok(css.includes(':focus-visible'), 'focus rings are required');
  assert.ok(css.includes('min-height: 40px'), '40px targets are required');
  assert.ok(css.includes('@media'), 'responsive styles are required');
  assert.ok(css.includes('prefers-reduced-motion'), 'reduced motion support is expected');
  assert.equal(/@import\b/i.test(css), false, 'no external stylesheet imports');

  // Plugin catalog and copied icons.
  const plugins = JSON.parse(read('server/plugins.json'));
  assert.equal(plugins.length, 45);
  assert.equal(new Set(plugins.map((plugin) => plugin.id)).size, 45);
  const iconDir = path.join(ROOT, 'public', 'app-icons');
  const iconFiles = fs.readdirSync(iconDir);
  assert.equal(iconFiles.length, 47, 'all 47 files from app-icons must be copied');
  const referencedIcons = new Set();
  for (const plugin of plugins) {
    for (const key of ['id', 'name', 'description', 'category', 'icon', 'kind']) {
      assert.equal(typeof plugin[key], 'string', 'plugin field ' + key + ' missing for ' + plugin.id);
      assert.ok(plugin[key].trim().length > 0, 'plugin field ' + key + ' empty for ' + plugin.id);
    }
    assert.ok(plugin.icon.startsWith('/app-icons/'), 'plugin icon must live in app-icons: ' + plugin.id);
    const file = plugin.icon.slice('/app-icons/'.length);
    assert.ok(iconFiles.includes(file), 'plugin icon file is missing: ' + file);
    assert.ok(fs.statSync(path.join(iconDir, file)).size > 0, 'plugin icon is empty: ' + file);
    referencedIcons.add(file);
  }
  assert.equal(referencedIcons.size, 45, 'all 45 brand icons must be represented');
  assert.deepEqual(
    iconFiles.filter((file) => file !== 'sources.json' && !referencedIcons.has(file)),
    ['plugin.svg'],
    'only the generic plugin.svg fallback may be unreferenced'
  );
  assert.ok(iconFiles.includes('plugin.svg') && iconFiles.includes('sources.json'));
  JSON.parse(fs.readFileSync(path.join(iconDir, 'sources.json'), 'utf8'));

  const enabledBlock = read('server/store.js').match(/const DEFAULT_ENABLED = \[([^\]]+)\]/);
  assert.ok(enabledBlock, 'DEFAULT_ENABLED must be declared');
  const defaultEnabled = [...enabledBlock[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(defaultEnabled, ['github', 'context7', 'hugging-face']);
  for (const id of defaultEnabled) assert.ok(plugins.some((plugin) => plugin.id === id));

  // orb.js must be byte-identical to the approved copy.
  const orbHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'public', 'orb.js'))).digest('hex').toUpperCase();
  assert.equal(orbHash, ORB_SHA256, 'public/orb.js must be the unchanged reference file');
  assert.ok(html.includes('<canvas id="jarvis-orb"'), 'orb canvas must use the id orb.js expects');

  // Sanitised Markdown + Electron shell exist.
  assert.ok(read('public/markdown.js').includes("import DOMPurify from '/vendor/dompurify.js'"));
  assert.ok(markdownSource.includes('DOMPurify.sanitize'));
  assert.ok(markdownSource.includes("button('copy-code'"));
  const mainSource = read('main.cjs');
  assert.ok(mainSource.includes('contextIsolation: true'));
  assert.ok(mainSource.includes('nodeIntegration: false'));
  assert.ok(mainSource.includes('preload.cjs'));
  const preloadSource = read('preload.cjs');
  assert.ok(preloadSource.includes('contextBridge.exposeInMainWorld'));
  assert.equal(/nodeIntegration\s*:\s*true/.test(mainSource), false);

  // README documents the essentials.
  const readme = read('README.md');
  for (const needle of ['npm start', 'npm test', 'data/', 'secrets.json', 'Plugins', 'Settings', 'Decisions', '127.0.0.1:3215/v1']) {
    assert.ok(readme.includes(needle), 'README.md should document ' + needle);
  }
});

// ---------------------------------------------------------------------------
// Fake OpenAI-compatible upstream used by the Electron end-to-end test.
// ---------------------------------------------------------------------------

async function startFakeUpstream() {
  const state = { requests: [] };
  const slowChunks = ['SLOW ', 'STREAM '];
  for (let i = 1; i <= 24; i++) slowChunks.push('chunk ' + String(i).padStart(2, '0') + (i < 24 ? ' ' : ''));
  const slowFullText = slowChunks.join('').trim();

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if(pathname==='/side-a'||pathname==='/side-b'){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      res.end('<title>Page '+pathname.slice(-1).toUpperCase()+'</title><p>Local evidence '+pathname.slice(-1)+
        '</p><input id="draft"><a href="/side-b">Next</a><a href="/side-a" target="_blank">Another page</a><p>More evidence</p>');
      return;
    }
    if (req.method === 'GET' && pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-fast' }, { id: 'fake-slow' }, { id: 'fake-cloud' }] }));
      return;
    }
    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end('{"error":"invalid json"}');
          return;
        }
        state.requests.push({
          model: body.model,
          messages: body.messages,
          auth: req.headers.authorization || '',
          temperature: body.temperature,
          maxTokens: body.max_tokens,
          stream: body.stream
        });
        const last = Array.isArray(body.messages) ? String(body.messages[body.messages.length - 1]?.content || '') : '';
        if (last === 'REQUEST_APPROVAL' && body.tools?.length) {
          const tool_calls = [{ id: 'fixture-step', type: 'function',
            function: { name: 'web_search', arguments: '{"query":"do not run"}' } }];
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', tool_calls } }] }));
          return;
        }
        let chunks;
        let interval = 8;
        if (last.includes('SLOW_STREAM')) {
          chunks = slowChunks;
          interval = 140;
        } else if (last.includes('SHOW_CODE')) {
          chunks = ['Here is code:\n\n```js\n', 'const answer = 42;\n', 'console.log(answer);\n', '```\n'];
        } else if (body.model === 'fake-cloud') {
          chunks = ['Cloud says hello via ', '`fake-cloud`', '.'];
        } else {
          chunks = ['Echo from ', '**' + body.model + '**', ': received.'];
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        let index = 0;
        let timer = null;
        const finish = () => {
          if (res.writableEnded || res.destroyed) return;
          res.end('data: [DONE]\n\n');
        };
        const tick = () => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(timer);
            return;
          }
          // Hold the simulated reply open until the test presses Stop. Its
          // completion should not race against window scheduling under load.
          if (chunks === slowChunks && index === 2) {
            clearInterval(timer);
            return;
          }
          if (index >= chunks.length) {
            clearInterval(timer);
            finish();
            return;
          }
          const payload = { id: 'chatcmpl-fake', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: chunks[index++] }, finish_reason: null }] };
          res.write('data: ' + JSON.stringify(payload) + '\n\n');
        };
        timer = setInterval(tick, interval);
        res.on('close', () => {
          if (timer) clearInterval(timer);
        });
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"error":"not found"}');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    baseUrl: 'http://127.0.0.1:' + port + '/v1',
    state,
    slowFullText,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      })
  };
}

async function reserveClosedPort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function waitForFile(file, timeout = 8000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fs.existsSync(file)) {
        resolve();
        return;
      }
      if (Date.now() - started > timeout) {
        reject(new Error('Timed out waiting for file ' + file));
        return;
      }
      setTimeout(check, 100);
    };
    check();
  });
}

// ---------------------------------------------------------------------------
// Electron browser test: drives every visible button on Home, Plugins and Settings.
// ---------------------------------------------------------------------------

test('electron: side browser isolates pages and attaches text only to the draft', {timeout:90000}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-side-'));
  const fake=await startFakeUpstream();
  t.after(async()=>{await fake.close()});
  const env={...process.env,JARVIS_PORT:'0',JARVIS_SILENT:'1',JARVIS_DATA_DIR:root,JARVIS_MODELS_DIRS:root,JARVIS_OPENAI_BASE_URL:fake.baseUrl};
  delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:electronPath,cwd:ROOT,
    args:testWindowArgs(path.join(root,'profile')),env});
  t.after(async()=>{
    await app.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  });
  const page=await app.firstWindow({timeout:60000});
  page.setDefaultTimeout(10000);
  const addr=page.locator('#page-address');
  const click=name=>page.locator('#side-page [data-page="'+name+'"]').click();
  const loaded=name=>page.waitForFunction(name=>document.getElementById('page-title').textContent===name &&
    !document.querySelector('[data-page="excerpt"]').disabled,name,{timeout:10000});
  await page.locator('#prompt').fill('Unsent text');
  await page.locator('#browser-nav').click();
  assert.match((await page.evaluate(()=>window.jarvisDesktop.page('go',location.href))).error,/outside Jarvis/);
  await addr.fill(new URL('/side-a',fake.baseUrl).href);
  await addr.press('Enter');
  await loaded('Page A');
  const isolated=await app.evaluate(async({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0],view=win.contentView.children[0];
    const tab=view.webContents;
    const safe=await tab.executeJavaScript('!window.jarvisDesktop && !window.require');
    // The picture follows a moment after the text. Isolation holds at once.
    if(!safe || tab.session===win.webContents.session)return false;
    for(let i=0;i<40 && !(view.getVisible() && view.getBounds().width>100);i++)await new Promise(resolve=>setTimeout(resolve,50));
    return view.getVisible() && view.getBounds().width>100;
  });
  assert.ok(isolated);
  const visible=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0].getVisible());
  await page.locator('.settings-button').click();
  await page.locator('#settings-dialog[open]').waitFor();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.equal(await visible(),false);
  await page.locator('#settings-back').click();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.equal(await visible(),true);
  await app.evaluate(({BrowserWindow})=>{
    const tab=BrowserWindow.getAllWindows()[0].contentView.children[0].webContents;
    return tab.executeJavaScript('document.querySelector("a").click()',true);
  });
  await loaded('Page B');
  await click('back');await loaded('Page A');
  await click('forward');await loaded('Page B');
  await click('excerpt');
  await page.locator('#attachment-list .attachment-name').waitFor();
  assert.equal(await page.locator('#attachment-list .attachment-name').innerText(),'Page - 127.0.0.1.txt');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.executeJavaScript(
    'window.getSelection().selectAllChildren(document.querySelector("p"))'));
  await click('excerpt');
  await page.locator('#attachment-list .attachment-name').nth(1).waitFor();
  assert.equal(await page.locator('#attachment-list .attachment-name').last().innerText(),'Selection - 127.0.0.1.txt');
  assert.equal(await page.locator('#prompt').inputValue(),'Unsent text');
  assert.equal(fake.state.requests.length,0);
  const picker=page.locator('#page-picker');
  const pageTabs=page.locator('#page-tabs [data-page="switch"]');
  const native=(index,script)=>app.evaluate(({BrowserWindow},[i,code])=>
    BrowserWindow.getAllWindows()[0].contentView.children[i].webContents.executeJavaScript(code,true),[index,script]);
  const finder=page.locator('#page-find');
  const found=text=>page.waitForFunction(text=>document.querySelector('#page-matches').textContent===text,text,{timeout:4000});
  await addr.press('Control+f');
  await finder.fill('evidence');
  await found('1 of 2');
  await finder.press('Enter');
  await found('2 of 2');
  await finder.press('Shift+Enter');
  await found('1 of 2');
  await finder.fill('missing text');
  await found('No matches');
  await finder.press('Escape');
  assert.equal(await finder.isVisible(),false);
  await click('find');
  await finder.fill('Local');
  await found('1 of 1');
  await native(0,'document.querySelector("input").value="unsent form text";localStorage.setItem("fixture","present")');
  await click('new');
  await page.waitForFunction(()=>document.querySelector('#page-address').value==='');
  assert.equal(await pageTabs.count(),2);
  assert.equal(await finder.isVisible(),false);
  assert.equal(await finder.inputValue(),'');
  assert.equal(await visible(),false);
  await addr.fill(new URL('/side-a?excluded=private',fake.baseUrl).href);
  await addr.press('Enter');
  await loaded('Page A');
  assert.equal(await native(1,'localStorage.getItem("fixture")'),'present');
  await pageTabs.first().click();
  await loaded('Page B');
  assert.equal(await native(0,'document.querySelector("input").value'),'unsent form text');
  assert.equal(await page.locator('[data-page="back"]').isEnabled(),true);
  await click('choose-pages');
  const selectBoth=async()=>{
    await picker.locator('input').first().check();
    await picker.locator('input').last().check();
    await picker.locator('[data-page="review-pages"]').click();
  };
  await native(1,'location.hash="changed"');
  await selectBoth();
  await picker.getByText(/page changed/i).waitFor();
  assert.equal(await picker.locator('textarea').count(),0);
  await picker.locator('[data-page="choose-again"]').click();
  await selectBoth();
  const texts=picker.locator('textarea');
  await texts.first().waitFor();
  assert.equal(await texts.count(),2);
  assert.match(await texts.first().inputValue(),/Local evidence b/);
  assert.match(await texts.last().inputValue(),/Local evidence a/);
  assert.doesNotMatch(await texts.first().inputValue(),/unsent form text/);
  assert.doesNotMatch(await texts.last().inputValue(),/excluded=private/);
  assert.equal(await visible(),false);
  await texts.first().fill('');
  assert.equal(await picker.locator('[data-page="add-pages"]').isEnabled(),false);
  await texts.first().fill('Only this approved excerpt');
  await picker.locator('[data-page="add-pages"]').click();
  assert.deepEqual(await page.locator('#attachment-list .attachment-name').allTextContents(),[
    'Page - 127.0.0.1.txt','Selection - 127.0.0.1.txt','Page - 127.0.0.1 (2).txt','Page - 127.0.0.1 (3).txt']);
  await page.locator('#composer [data-action=preview-text]').click();
  assert.equal(await page.locator('.text-preview pre').nth(2).textContent(),'Only this approved excerpt');
  assert.match(await page.locator('.text-preview pre').nth(3).textContent(),/Local evidence a/);
  await page.locator('[data-action="close-result-dialog"]').click();
  assert.equal(await page.locator('#prompt').inputValue(),'Unsent text');
  assert.equal(fake.state.requests.length,0);
  await page.locator('#page-tabs [data-page="dismiss"]').first().click();
  await loaded('Page A');
  assert.equal(await pageTabs.count(),1);
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.length),1);
  await click('close');
  await page.locator('#browser-nav').click();
  assert.equal(await addr.inputValue(),'');
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.length),0);
  await click('close');
  for(let i=0;i<4;i++)await page.locator('#attachment-list .chip-remove').first().click();
  await page.evaluate(url=>{
    const original=window.fetch;
    window.fetch=async (target,init)=>{
      if(!String(target).endsWith('/stream'))return original(target,init);
      window.fetch=original;
      return new Response(new ReadableStream({start(controller){
        const emit=e=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(e)+'\n\n'));
        emit({type:'meta',title:'Steps',userMessage:{role:'user',content:'Find sources'}});
        const steps=['Search','Read'].map((name,i)=>({name,callId:'call-'+i,status:'done',summary:name+' complete'}));
        for(const step of steps){
          emit({type:'tool',name:step.name,callId:step.callId,status:'running'});
          emit({type:'tool',...step});
        }
        window.finishSteps=()=>{
          emit({type:'done',message:{role:'assistant',content:'[Open source]('+url+')',steps}});
          controller.close();
        };
      }}),{headers:{'Content-Type':'text/event-stream'}});
    };
  },new URL('/side-a',fake.baseUrl).href);
  await page.locator('#prompt').fill('Find sources');
  await page.locator('#send-button').click();
  const bar=page.locator('#messages .activity-bar');
  await bar.locator('.activity-count',{hasText:'2 steps'}).waitFor();
  assert.equal(await bar.locator('.activity-title').innerText(),'Thinking');
  assert.equal(await bar.locator('.tool-receipt').isVisible(),false);
  assert.equal(await bar.locator('li').count(),2);
  await page.evaluate(()=>window.finishSteps());
  await page.getByRole('link',{name:'Open source'}).click();
  await loaded('Page A');
  assert.equal(await native(0,'localStorage.getItem("fixture")'),null);
  await native(0,'document.querySelector("a").click()');
  await loaded('Page B');
  await page.getByRole('link',{name:'Open source'}).click();
  await loaded('Page A');
  assert.equal(await pageTabs.count(),2);
  await pageTabs.first().click();
  await loaded('Page B');
  await page.getByRole('link',{name:'Open source'}).click();
  await loaded('Page A');
  assert.equal(await pageTabs.count(),2);
  assert.equal(await bar.locator('.activity-title').innerText(),'2 steps');
  await bar.locator('summary').click();
  assert.match(await bar.locator('.tool-receipt').innerText(),/Read complete/);
  await page.locator('#assistants-nav').click();
  await page.locator('#assistant-prompt').fill('Compare the pages');
  await click('choose-pages');
  await selectBoth();
  await texts.first().waitFor();
  await picker.locator('[data-page="cancel-pages"]').click();
  assert.equal(await page.locator('#assistant-attachments .attachment-name').count(),0);
  await click('choose-pages');
  await selectBoth();
  await picker.locator('[data-page="add-pages"]').click();
  assert.deepEqual(await page.locator('#assistant-attachments .attachment-name').allTextContents(),
    ['Page - 127.0.0.1.txt','Page - 127.0.0.1 (2).txt']);
  assert.equal(await page.locator('#assistant-prompt').inputValue(),'Compare the pages');
  assert.equal(await page.locator('#attachment-list .attachment-name').count(),0);
  assert.equal(fake.state.requests.length,0);
  await click('close');
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.length),0);
});

test('electron: saved-file cancellation and failed batches never attach a partial selection', {timeout:90000}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-picker-'));
  const workspace=path.join(root,'workspace');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace,'alpha.txt'),'Synthetic A');
  fs.writeFileSync(path.join(workspace,'beta.txt'),'Synthetic B');
  const env={...process.env,JARVIS_PORT:'0',JARVIS_SILENT:'1',JARVIS_DATA_DIR:root,JARVIS_MODELS_DIRS:workspace};
  delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:electronPath,cwd:ROOT,
    args:testWindowArgs(path.join(root,'profile')),env});
  t.after(async()=>{
    await app.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  });
  const page=await app.firstWindow();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
  page.setDefaultTimeout(12000);
  const streams=[];
  page.on('request',req=>{if(req.url().endsWith('/stream'))streams.push(req.url())});
  const dialog=page.locator('#saved-files-dialog');
  await page.locator('#enabled-plugins .plugin-chip').first().waitFor({state:'attached'});
  await page.locator('#prompt').fill('Unsent text');
  const src={id:crypto.randomUUID(),title:'Earlier notes',messages:[
    {id:crypto.randomUUID(),role:'user',content:'Plan <b>alpha</b>',createdAt:'2026-04-01T10:00:00Z'},
    {id:crypto.randomUUID(),role:'assistant',content:'Bring a notebook',createdAt:'2026-04-01T10:00:01Z'},
    {id:crypto.randomUUID(),role:'user',privateTo:'local-command',content:'Private question',createdAt:'2026-04-01T10:01:00Z'}]};
  const sourcePath=path.join(root,'chats',src.id+'.json');
  fs.writeFileSync(sourcePath,JSON.stringify(src));
  const picker=page.locator('#excerpt-dialog');
  await page.locator('#composer-plus').click();
  await page.locator('#composer-menu [data-action=open-excerpts]').click();
  await picker.getByText('Bring a notebook').click();
  assert.equal(await picker.locator('#excerpt-list input').count(),2);
  assert.equal(await picker.locator('b').count(),0);
  await picker.locator('#excerpt-query').fill('alpha');
  await page.waitForFunction(()=>document.querySelectorAll('#excerpt-list input').length===1);
  await picker.locator('#excerpt-list input').check();
  await picker.locator('[data-action=review-excerpts]').click();
  assert.equal(await picker.locator('pre').textContent(),'You\nPlan <b>alpha</b>\n\nJarvis\nBring a notebook');
  src.messages[1].content='Changed since preview';
  fs.writeFileSync(sourcePath,JSON.stringify(src));
  await picker.locator('[data-action=attach-excerpts]').click();
  await picker.getByText(/message changed/i).waitFor();
  assert.equal(await page.locator('#composer .attachment-chip').count(),0);
  await picker.locator('[data-action=close-excerpts]').click();
  assert.equal(await page.locator('#prompt').inputValue(),'Unsent text');
  await page.locator('#prompt').fill('/excerpts alpha');
  await page.locator('#prompt').press('Enter');
  await picker.locator('#excerpt-list input').check();
  await picker.locator('[data-action=review-excerpts]').click();
  await picker.locator('[data-action=attach-excerpts]').click();
  await picker.waitFor({state:'hidden'});
  await page.locator('#composer [data-action=preview-text]').click();
  assert.equal(await page.locator('.text-preview pre').textContent(),'You\nPlan <b>alpha</b>');
  await page.locator('[data-action="close-result-dialog"]').click();
  await page.locator('#composer .chip-remove').click();
  await page.locator('#prompt').fill('Unsent text');
  await page.locator('#composer-plus').click();
  await page.locator('#composer-menu [data-action=open-saved-files]').click();
  await dialog.getByLabel('Select alpha.txt').check();
  await dialog.getByLabel('Select beta.txt').check();
  fs.writeFileSync(path.join(workspace,'beta.txt'),'Now a larger file');
  await dialog.locator('[data-action=attach-saved]').click();
  await dialog.getByText(/beta\.txt changed/).waitFor();
  assert.equal(await page.locator('.attachment-chip').count(),0);
  await dialog.getByLabel('Select beta.txt').uncheck();
  const pending=Promise.withResolvers();
  const release=Promise.withResolvers();
  await page.route('**/api/workspace/alpha.txt',async route=>{
    pending.resolve();
    await release.promise;
    await route.continue().catch(()=>{});
  },{times:1});
  await dialog.locator('[data-action=attach-saved]').click();
  await pending.promise;
  await dialog.locator('[data-action=close-saved-files]').click();
  await page.locator('#assistants-nav').click();
  release.resolve();
  await page.locator('#assistant-plus').click();
  await page.locator('.wa-composer [data-action=open-saved-files]').click();
  await dialog.getByLabel('Select beta.txt').check();
  await dialog.locator('[data-action=attach-saved]').click();
  await page.locator('#assistant-attachments .attachment-chip').waitFor();
  assert.deepEqual(await page.locator('#assistant-attachments .attachment-name').allTextContents(),['beta.txt']);
  await page.locator('#assistant-prompt').fill('Keep assistant draft');
  await page.locator('#assistant-plus').click();
  await page.locator('.wa-composer [data-action=open-excerpts]').click();
  await picker.getByText('Changed since preview').click();
  await picker.locator('[data-action=review-excerpts]').click();
  await picker.locator('[data-action=attach-excerpts]').click();
  await picker.waitFor({state:'hidden'});
  assert.deepEqual(await page.locator('#assistant-attachments .attachment-name').allTextContents(),['beta.txt','Chat excerpts.txt']);
  assert.equal(await page.locator('#assistant-prompt').inputValue(),'Keep assistant draft');
  assert.equal(await page.locator('#composer .attachment-chip').count(),0);
  assert.equal(await page.locator('#prompt').inputValue(),'Unsent text');
  assert.deepEqual(streams,[]);
});

test('electron: chat, assistants, plugins, commands and model settings with no unexpected console errors', { timeout: 240000 }, async t => {
  const fake = await startFakeUpstream();
  const deadPort = await reserveClosedPort();
  const deadUrl = 'http://127.0.0.1:' + deadPort + '/v1';
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-e2e-'));
  const folderFixture=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-code-e2e-'));
  const downloadsDir = path.join(dataDir, 'downloads');
  fs.mkdirSync(downloadsDir, { recursive: true });
  const plugins = JSON.parse(read('server/plugins.json'));
  const iconFiles = fs.readdirSync(path.join(ROOT, 'public', 'app-icons'));
  const defaultEnabled = ['github', 'context7', 'hugging-face'];

  let electronApp = null;
  // Node reports timeouts without cancelling pending Playwright actions.
  // Close only this test's window so a cancelled run releases its profile.
  const onCancel = () => { void electronApp?.close().catch(() => {}); };
  t.signal.addEventListener('abort', onCancel, { once: true });
  let page = null;
  const consoleProblems = [];
  const watched = new WeakSet();

  try {
    const env = { ...process.env, JARVIS_PORT: '0', JARVIS_SILENT: '1', JARVIS_CODEX_BIN: process.execPath, JARVIS_DATA_DIR: dataDir, JARVIS_DOWNLOADS_DIR: downloadsDir, JARVIS_MODELS_DIRS: downloadsDir, JARVIS_OPENAI_BASE_URL: fake.baseUrl };
    delete env.ELECTRON_RUN_AS_NODE;
    electronApp = await electron.launch({
      executablePath: electronPath,
      args: testWindowArgs(path.join(dataDir, 'electron-profile')),
      cwd: ROOT,
      env,
      timeout: 30000
    });
    // Exercise renderer -> preload -> main copy requests without replacing
    // anything the user has on the Windows clipboard.
    await electronApp.evaluate(({clipboard}) => {
      clipboard.writeText = value => { globalThis.jarvisCopiedText = value; };
    });

    const watchPage = (target) => {
      if (watched.has(target)) return;
      watched.add(target);
      target.on('console', (message) => {
        const type = message.type();
        if (type === 'error' || type === 'warning') {
          const source=message.location().url;
          consoleProblems.push(type + ': ' + message.text() + (source ? ' at ' + source.split('?')[0] : ''));
        }
      });
      target.on('pageerror', (error) => consoleProblems.push('pageerror: ' + error.message));
    };
    electronApp.on('window', watchPage);
    page = await electronApp.firstWindow({ timeout: 30000 });
    await electronApp.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
    watchPage(page);
    page.setDefaultTimeout(12000);
    await page.waitForLoadState('domcontentloaded');

    const waitFor = (fn, arg, timeout = 12000) => page.waitForFunction(fn, arg, { timeout });
    const clickAction = async selector => {
      if (['#plugins-nav','#desktop-nav','#schedules-nav','#model-chip'].includes(selector)) {
        await page.locator('#more-options').click();
      }
      if (/^#composer \.choice-(model|plugins|folder)/.test(selector)) await page.locator('#composer-plus').click();
      if (/^\.wa-composer (\.choice-(model|plugins|folder)|\[data-action="(attach-files|open-saved-files)")/.test(selector)) await page.locator('#assistant-plus').click();
      await page.locator(selector).click();
    };
    const api = (pathname, method = 'GET', body) =>
      page.evaluate(async ({ pathname: target, method: verb, body: payload }) => {
        const response = await fetch(target, {
          method: verb,
          headers: payload === undefined ? {} : { 'Content-Type': 'application/json' },
          body: payload === undefined ? undefined : JSON.stringify(payload)
        });
        const text = await response.text();
        let data = null;
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
        return { status: response.status, data, text };
      }, { pathname, method, body });

    async function waitForAppReady() {
      await waitFor(() => {
        const orb = document.getElementById('jarvis-orb');
        return (
          document.querySelectorAll('#enabled-plugins .plugin-chip').length === 3 &&
          !!orb &&
          orb.hasAttribute('data-rendered') &&
          orb.dataset.loaded === 'true'
        );
      }, undefined, 20000);
    }

    async function orbFingerprint() {
      const snapshot = await page.evaluate(() => {
        const canvas = document.getElementById('jarvis-orb');
        return {
          dataUrl: canvas.toDataURL('image/png'),
          width: canvas.width,
          height: canvas.height,
          activity: canvas.dataset.activity
        };
      });
      return {
        hash: crypto.createHash('sha256').update(snapshot.dataUrl).digest('hex'),
        width: snapshot.width,
        height: snapshot.height,
        activity: snapshot.activity
      };
    }

    await waitForAppReady();

    // ---------------------------------------------------------------------
    // Home: shell, orb, sidebar, search, new chat, projects
    // ---------------------------------------------------------------------
    assert.equal(await page.title(), 'Jarvis');
    assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const cspHeader = await page.evaluate(async () => (await fetch('/')).headers.get('content-security-policy'));
    for (const directive of ["default-src 'self'", "style-src 'self'", "script-src 'self'", "img-src 'self' data:"]) {
      assert.ok(cspHeader.includes(directive), 'response CSP should include ' + directive);
    }
    assert.equal(cspHeader.includes('unsafe-inline'), false);

    assert.deepEqual(await page.locator('#enabled-plugins .plugin-chip-name').allInnerTexts(), ['GitHub', 'Context7', 'Hugging Face Hub']);
    assert.equal(await page.locator('#empty-state').isVisible(), true);
    assert.equal(await page.locator('#orb-status').innerText(), 'What can I help with?');
    assert.equal(await page.locator('.topbar').isVisible(),false);
    assert.equal(await page.locator('#enabled-plugins').isVisible(),false);
    assert.equal(await page.locator('.composer-area .plugin-chip,.wa-composer-area .plugin-chip').count(),0);
    assert.equal(await page.locator('.choice-plugins:visible').count(),0);
    const orbWidth = await page.locator('#jarvis-orb').evaluate((canvas) => canvas.width);
    assert.ok(orbWidth > 100, 'orb canvas should be sized to its stage');
    const orbBefore = await orbFingerprint();
    await page.waitForTimeout(650);
    const orbAfter = await orbFingerprint();
    assert.notEqual(orbBefore.hash, orbAfter.hash, 'the golden globe should animate continuously');

    // Test manual Windows controls using a synthetic listing. Native access
    // is tested separately against a fixture scoped to one test process.
    const actionsSeen=[];
    const desk='**/api/desktop';
    await page.route(desk,async route=>{
      const body=route.request().postDataJSON();
      actionsSeen.push(body);
      if(body.action==='close')return route.fulfill({json:{closed:true}});
      if(body.action==='find_app')return route.fulfill({json:{session:'test',apps:[{choice:1,name:'Demo Editor'}]}});
      if(body.action==='start_app')return route.fulfill({json:{text:'Requested Demo Editor from Windows.'}});
      if(body.action==='windows')return route.fulfill({json:{session:'test',windows:[{window:1,title:'Sample form',pid:50,process:'Fixture'}]}});
      if(body.action==='inspect')return route.fulfill({json:{summary:'Two controls',controls:[
        {control:1,role:'Edit',label:'Note',enabled:true,actions:['set']},
        {control:2,role:'Button',label:'Save file',enabled:true,actions:['invoke']}
      ]}});
      return route.fulfill({json:{approval:{id:'fixture-desktop',expiresAt:Date.now()+30000,name:'computer_control',
        args:{window:'Sample form',operation:body.operation,replace_entire_field_with:body.text}}}});
    });
    await page.route('**/api/tool-approvals/fixture-desktop',route=>route.fulfill({json:{
      approved:route.request().postDataJSON().approved,result:{text:'Sample action confirmed'}
    }}));
    await clickAction('#desktop-nav');
    assert.equal(actionsSeen.length,0);
    await page.locator('#desktop-app-query').fill('Demo');
    await clickAction('[data-kind="find_app"]');
    await clickAction('[data-kind="start_app"][data-choice="1"]');
    await waitFor(()=>document.querySelector('#desktop-status').textContent.includes('Requested Demo Editor'));
    assert.deepEqual(actionsSeen.find(s=>s.action==='start_app'),{action:'start_app',session:'test',choice:1});
    await clickAction('#desktop-refresh');
    await waitFor(()=>document.querySelector('#desktop-window').options.length===1);
    await clickAction('#desktop-window-bar button');
    await waitFor(()=>document.querySelectorAll('.desktop-row').length===2);
    await page.locator('#desktop-filter').fill('Note');
    assert.equal(await page.locator('.desktop-row:visible').count(),1);
    await page.locator('.desktop-row textarea').fill('Reviewed text');
    await clickAction('[data-kind="control"][data-operation="set"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.ok(await page.locator('#approval-update').isHidden());
    assert.match(await page.locator('#approval-args').innerText(),/Reviewed text/);
    assert.deepEqual(actionsSeen.at(-1),{action:'control',window:1,session:'test',control:1,operation:'set',text:'Reviewed text'});
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#desktop-status').textContent==='Sample action confirmed');
    assert.equal(await page.locator('.desktop-row').count(),0);
    // Keep the mock in place until the closing dialog releases its last
    // inspection. Removing it mid-request can trigger net::ERR_FAILED.
    const desktopClosed=page.waitForResponse(r=>r.url().endsWith('/api/desktop') &&
      r.request().postDataJSON()?.action==='close');
    await clickAction('[data-action="close-desktop"]');
    assert.deepEqual(await (await desktopClosed).json(),{closed:true});
    await page.unroute(desk);
    await page.unroute('**/api/tool-approvals/fixture-desktop');

    // Mock only app availability and execution. No personal service is touched.
    const basePlugins=(await api('/api/plugins')).data.plugins;
    const appTest={id:'gmail',name:'Gmail',count:1,linked:false};
    const appRoute='**/api/connected-apps/**';
    await page.route(appRoute, async route=>{
      const request=route.request();
      const name=new URL(request.url()).pathname.split('/').at(-1);
      if (name==='refresh') return route.fulfill({json:{apps:[appTest]}});
      if (name==='gmail') {
        appTest.linked=request.postDataJSON().linked;
        const plugins=basePlugins.map(p=>p.id==='gmail'?{...p,enabled:appTest.linked,linked:appTest.linked}:p);
        return route.fulfill({json:{apps:[appTest],plugins}});
      }
      if (name==='actions') return route.fulfill({json:{actions:[
        {action:'search_emails',scope:'Read only',description:'Fixture',required:['query'],properties:{query:{type:'string'}}}
      ]}});
      if (name==='use') {
        const {app,action,arguments_json}=request.postDataJSON();
        return route.fulfill({json:{approval:{id:'fixture-app',name:'call_app_action',args:{app,action,inputs:JSON.parse(arguments_json)},expiresAt:Date.now()+120000}}});
      }
      return route.abort();
    });
    await page.route('**/api/tool-approvals/fixture-app',route=>route.fulfill({json:{approved:true,result:{summary:'Fixture',text:'Sample result'}}}));
    await clickAction('#composer .choice-plugins');
    await clickAction('#choice-apps');
    await clickAction('#find-apps');
    await clickAction('#linked-list [data-operation="link"]');
    await clickAction('#linked-list [data-operation="actions"]');
    await page.locator('#app-action-search').fill('search');
    await page.locator('#app-action-inputs textarea').fill('fixture query');
    await clickAction('#review-app-action');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/fixture query/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#app-action-result').textContent==='Sample result');
    await clickAction('[data-action="close-app-actions"]');
    await clickAction('#linked-list [data-operation="unlink"]');
    await waitFor(()=>!!document.querySelector('#linked-list [data-operation="link"]'));
    await clickAction('[data-action="close-connected-apps"]');
    await page.unroute(appRoute);
    await page.unroute('**/api/tool-approvals/fixture-app');

    // Create, review, edit, run, read and remove a task in an isolated profile.
    await clickAction('#schedules-nav');
    await clickAction('[data-action="new-schedule"]');
    await page.locator('#schedule-text').fill('Stretch');
    await page.locator('#schedule-zone').selectOption('America/New_York');
    await page.locator('#schedule-when').fill('2090-06-12T09:30');
    await page.locator('#schedule-repeat').selectOption('daily');
    await clickAction('#schedule-review');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/daily/);
    assert.match(await page.locator('#approval-args').innerText(),/America\/New_York/);
    await clickAction('[data-action="deny-step"]');
    await waitFor(()=>document.querySelector('#schedule-error').textContent.includes('denied'));
    assert.equal((await api('/api/schedules')).data.tasks.length,0);
    await clickAction('#schedule-review');
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#schedule-list').textContent.includes('Stretch'));
    await clickAction('[data-operation="pause"]');
    await clickAction('[data-operation="resume"]');
    await waitFor(()=>!!document.querySelector('[data-operation="pause"]'));
    await clickAction('[data-operation="edit"]');
    assert.equal(await page.locator('#schedule-zone').inputValue(),'America/New_York');
    assert.equal(await page.locator('#schedule-when').inputValue(),'2090-06-12T09:30');
    await page.locator('#schedule-text').fill('A revised reminder');
    await clickAction('#schedule-review');
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#schedule-list').textContent.includes('revised reminder'));
    await clickAction('[data-operation="run"]');
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>!!document.querySelector('#schedule-list .unread'));
    await clickAction('[data-operation="history"]');
    await waitFor(()=>document.querySelector('#schedule-results').open);
    assert.match(await page.locator('#schedule-history').innerText(),/revised reminder/);
    await clickAction('[data-action="close-schedule-results"]');
    await clickAction('[data-operation="remove"]');
    await clickAction('#confirm-button');
    await waitFor(()=>document.querySelector('#schedule-list').textContent.includes('No scheduled tasks'));
    await clickAction('[data-action="close-schedules"]');
    assert.equal((await api('/api/schedules')).data.tasks.length,0);

    // Both composers share the model, plugin selection and server-enforced permissions.
    await page.locator('#prompt').fill('Unsent draft');
    await clickAction('#composer .choice-plugins');
    await page.locator('#choice-search').fill('GitHub');
    const quickGit = '#choice-list [data-id="github"]';
    for (const expected of ['false', 'true']) {
      await clickAction(quickGit);
      await waitFor(({ selector, value }) => document.querySelector(selector)?.getAttribute('aria-checked') === value,
        { selector: quickGit, value: expected });
      assert.equal((await api('/api/plugins')).data.plugins.find(p => p.id === 'github').enabled, expected === 'true');
    }
    await page.keyboard.press('Escape');
    await clickAction('#composer .choice-permissions');
    assert.equal(await page.locator('[data-policy="auto"]').count(),0);
    await clickAction('[data-policy="off"]');
    await waitFor(() => document.querySelector('#composer .choice-permissions').textContent.includes('Chat only'));
    assert.equal((await api('/api/settings')).data.toolPolicy, 'off');
    assert.equal(await page.locator('#prompt').inputValue(), 'Unsent draft');
    await page.reload();
    await waitForAppReady();
    await clickAction('#assistants-nav');
    await clickAction('.wa-composer .choice-permissions');
    assert.equal(await page.locator('[data-policy="off"]').getAttribute('aria-pressed'), 'true');
    await clickAction('[data-policy="web"]');
    await waitFor(() => document.querySelector('.wa-composer .choice-permissions').textContent.includes('Web only'));
    await clickAction('.wa-composer .choice-permissions');
    await clickAction('[data-policy="ask"]');
    await waitFor(() => document.querySelector('.wa-composer .choice-permissions').textContent.includes('Ask first'));
    await page.locator('.wa-composer').evaluate(box=>{
      const dataTransfer=new DataTransfer();
      dataTransfer.items.add(new File(['Draft evidence'], 'Proof.txt',{type:'text/plain'}));
      box.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}));
    });
    await clickAction('.wa-composer [data-action="preview-text"]');
    await waitFor(()=>document.querySelector('.text-preview pre')?.textContent==='Draft evidence');
    await clickAction('[data-action="close-result-dialog"]');
    await clickAction('.wa-composer [data-action="remove-attachment"]');
    await clickAction('.wa-composer .choice-model');
    await clickAction('[data-action="close-model-dialog"]');
    await clickAction('.wa-composer .choice-plugins');
    assert.equal(await page.locator('#choice-list [data-group="tool"]').count(), JSON.parse(read('server/tools.json')).length);
    await page.keyboard.press('Escape');
    await page.locator('#assistant-prompt').fill('/search approval fixture');
    await clickAction('#assistant-send-button');
    await waitFor(() => document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').textContent(), /approval fixture/);
    await clickAction('[data-action="deny-step"]');
    await waitFor(() => !document.querySelector('#approval-dialog').open);
    // Mock both network responses for an Allow click. No external request or desktop action runs.
    await page.route('**/api/search?*', route => route.fulfill({ json: { approval: {
      id: 'test-allow', expiresAt: Date.now() + 30000, name: 'web_search', args: { query: 'fixture' }
    } } }));
    await page.route('**/api/tool-approvals/test-allow', route => {
      const { approved } = route.request().postDataJSON();
      return route.fulfill({ json: { approved, result: { text: 'Approved fixture' } } });
    });
    await page.locator('#assistant-prompt').fill('/search fixture');
    await clickAction('#assistant-send-button');
    await clickAction('[data-action="approve-step"]');
    await waitFor(() => document.querySelector('#result-body').textContent.includes('Approved fixture'));
    await clickAction('[data-action="close-result-dialog"]');
    await page.unroute('**/api/search?*');
    await page.unroute('**/api/tool-approvals/test-allow');
    await page.locator('#assistant-prompt').fill('');
    await clickAction('#plugins-nav');
    await clickAction('[data-action="close-plugins"]');

    // Sidebar collapse / expand.
    await clickAction('#sidebar-toggle');
    await waitFor(() => document.getElementById('app').classList.contains('sidebar-collapsed') && document.getElementById('sidebar-toggle').getAttribute('aria-expanded') === 'false');
    await clickAction('#sidebar-toggle');
    await waitFor(() => !document.getElementById('app').classList.contains('sidebar-collapsed') && document.getElementById('sidebar-toggle').getAttribute('aria-expanded') === 'true');

    // Chat search toggle.
    await clickAction('#search-chats-button');
    await waitFor(() => !document.getElementById('chat-search-wrap').hidden && document.getElementById('search-chats-button').getAttribute('aria-expanded') === 'true');
    await page.locator('#chat-search').fill('anything');
    await waitFor(() => document.getElementById('chats-empty').textContent === 'No matching chats');
    await clickAction('#search-chats-button');
    await waitFor(() => document.getElementById('chat-search-wrap').hidden && document.getElementById('chat-search').value === '');

    // New chat.
    await clickAction('[data-action="new-chat"]');
    await waitFor(() => document.querySelectorAll('.chat-item').length === 1);
    assert.equal(await page.locator('.chat-item-title').innerText(), 'New chat');
    assert.equal(await page.locator('#empty-state').isVisible(), true);
    assert.equal(await page.locator('#chat-title').innerText(), 'New chat');

    // Project dialog: both close buttons, validation, create and select.
    await clickAction('[data-action="open-project-dialog"]');
    await waitFor(() => document.getElementById('project-dialog').open === true);
    await clickAction('#project-dialog .dialog-head [data-action="close-project-dialog"]');
    await waitFor(() => document.getElementById('project-dialog').open === false);
    await clickAction('[data-action="open-project-dialog"]');
    await waitFor(() => document.getElementById('project-dialog').open === true);
    await clickAction('#project-dialog .secondary-button[data-action="close-project-dialog"]');
    await waitFor(() => document.getElementById('project-dialog').open === false);
    await clickAction('[data-action="open-project-dialog"]');
    await waitFor(() => document.getElementById('project-dialog').open === true);
    await clickAction('#project-form button[type="submit"]');
    assert.equal(await page.locator('#project-status').innerText(), 'Enter a project name.');
    await page.locator('#project-name').fill('Research');
    await clickAction('#project-form button[type="submit"]');
    await waitFor(() => document.getElementById('project-dialog').open === false && document.querySelectorAll('.project-item').length === 1);
    assert.equal(await page.locator('.project-name').innerText(), 'Research');
    assert.equal(await page.locator('.project-item').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.chat-item').count(), 0, 'active project filters the chat list');
    await clickAction('.project-item');
    await waitFor(() => document.querySelectorAll('.chat-item').length === 1);
    assert.equal(await page.locator('#projects-empty').isVisible(), false);

    // ---------------------------------------------------------------------
    // Plugins screen: every icon, filter, search, toggle and Connect dialog
    // ---------------------------------------------------------------------
    await clickAction('#plugins-nav');
    await waitFor(() => !document.getElementById('plugins-screen').hidden && document.getElementById('chat-screen').hidden && document.querySelectorAll('.plugin-card').length === 45);
    assert.equal(await page.locator('#chat-title').innerText(), 'Plugins');
    assert.equal(await page.locator('#plugins-nav').getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('.plugin-card.is-enabled').count(), 3);
    assert.equal(await page.locator('.plugin-card .switch[aria-checked="true"]').count(), 3);
    await waitFor(() => [...document.querySelectorAll('#plugins-grid img')].every((img) => img.complete && img.naturalWidth > 0));
    assert.equal(await page.locator('#plugins-grid img').count(), 45);

    // All 47 copied files load: 46 images decode, sources.json is valid JSON.
    const iconReport = await page.evaluate(async (names) => {
      const report = [];
      for (const name of names) {
        if (name.endsWith('.json')) {
          const response = await fetch('/app-icons/' + name);
          let ok = false;
          try {
            const data = await response.json();
            ok = response.ok && data !== null;
          } catch {
            ok = false;
          }
          report.push({ name, ok, kind: 'json' });
          continue;
        }
        const img = new Image();
        img.src = '/app-icons/' + name;
        try {
          await img.decode();
          report.push({ name, ok: img.naturalWidth > 0 && img.naturalHeight > 0, w: img.naturalWidth, h: img.naturalHeight, kind: 'image' });
        } catch (error) {
          report.push({ name, ok: false, error: String(error), kind: 'image' });
        }
      }
      return report;
    }, iconFiles);
    assert.equal(iconReport.length, 47);
    assert.equal(iconReport.filter((entry) => entry.kind === 'image').length, 46);
    for (const entry of iconReport) assert.equal(entry.ok, true, 'app-icons asset failed to display: ' + entry.name + ' ' + (entry.error || ''));

    // Category filter chips.
    const categories = [...new Set(plugins.map((plugin) => plugin.category))];
    assert.equal(await page.locator('#plugin-filters [data-action="filter-plugins"]').count(), categories.length + 1);
    for (const category of categories) {
      const expected = plugins.filter((plugin) => plugin.category === category).length;
      await page.locator('#plugin-filters [data-action="filter-plugins"][data-category="' + category + '"]').click();
      await waitFor(({ category: cat, count }) => {
        const active = document.querySelector('#plugin-filters .chip.is-active');
        const cards = [...document.querySelectorAll('#plugins-grid .plugin-card')];
        return active?.dataset.category === cat && cards.length === count;
      }, { category, count: expected });
      const shownIds = await page.locator('#plugins-grid .plugin-card').evaluateAll((cards) => cards.map((card) => card.dataset.pluginId));
      for (const id of shownIds) {
        assert.equal(plugins.find((plugin) => plugin.id === id).category, category, 'filter mismatch for ' + id);
      }
    }
    await page.locator('#plugin-filters [data-action="filter-plugins"][data-category="All"]').click();
    await waitFor(() => document.querySelectorAll('#plugins-grid .plugin-card').length === 45);

    // Plugin search.
    const gitMatches = plugins.filter((plugin) => (plugin.name + ' ' + plugin.description + ' ' + plugin.category).toLowerCase().includes('git'));
    assert.ok(gitMatches.length > 0);
    await page.locator('#plugin-search').fill('git');
    await waitFor((count) => document.querySelectorAll('#plugins-grid .plugin-card').length === count, gitMatches.length);
    const gitShown = await page.locator('#plugins-grid .plugin-card').evaluateAll((cards) => cards.map((card) => card.dataset.pluginId));
    assert.deepEqual(new Set(gitShown), new Set(gitMatches.map((plugin) => plugin.id)));
    await page.locator('#plugin-search').fill('zzzz-no-such-plugin');
    await waitFor(() => document.querySelectorAll('#plugins-grid .plugin-card').length === 0 && !document.getElementById('plugins-no-results').hidden);
    await page.locator('#plugin-search').fill('');
    await waitFor(() => document.querySelectorAll('#plugins-grid .plugin-card').length === 45 && document.getElementById('plugins-no-results').hidden);

    // Every plugin toggle: flip it and flip it back, waiting for the server round-trip.
    for (const plugin of plugins) {
      const toggle = page.locator('.plugin-card[data-plugin-id="' + plugin.id + '"] .switch');
      const before = await toggle.getAttribute('aria-checked');
      const after = before === 'true' ? 'false' : 'true';
      await toggle.click();
      await waitFor(({ id, expected }) => {
        const card = [...document.querySelectorAll('.plugin-card')].find((node) => node.dataset.pluginId === id);
        const control = card?.querySelector('.switch');
        return !!control && control.getAttribute('aria-checked') === expected && !control.disabled;
      }, { id: plugin.id, expected: after });
      await toggle.click();
      await waitFor(({ id, expected }) => {
        const card = [...document.querySelectorAll('.plugin-card')].find((node) => node.dataset.pluginId === id);
        const control = card?.querySelector('.switch');
        return !!control && control.getAttribute('aria-checked') === expected && !control.disabled;
      }, { id: plugin.id, expected: before });
    }
    const pluginsAfterToggles = (await api('/api/plugins')).data.plugins;
    for (const plugin of pluginsAfterToggles) {
      assert.equal(plugin.enabled, defaultEnabled.includes(plugin.id), 'plugin state should be restored for ' + plugin.id);
    }
    assert.equal(await page.locator('.plugin-card.is-enabled').count(), 3);
    assert.deepEqual(await page.locator('#enabled-plugins .plugin-chip-name').allInnerTexts(), ['GitHub', 'Context7', 'Hugging Face Hub']);

    // Every Connect button opens a complete dialog; close both ways on the first.
    const connectPlugins = plugins.filter((plugin) => plugin.kind === 'connect-account');
    assert.equal(connectPlugins.length, 21);
    for (let index = 0; index < connectPlugins.length; index++) {
      const plugin = connectPlugins[index];
      const connectButton = page.locator('.plugin-card[data-plugin-id="' + plugin.id + '"] [data-action="connect-plugin"]');
      await connectButton.click();
      await waitFor(() => document.getElementById('plugin-dialog').open === true);
      assert.equal(await page.locator('#plugin-dialog-title').innerText(), 'Connect ' + plugin.name);
      assert.equal(await page.locator('#plugin-dialog-name').innerText(), plugin.name);
      assert.equal(await page.locator('#plugin-dialog-kind').innerText(), 'Account plugin');
      assert.ok((await page.locator('#plugin-dialog-message').innerText()).length > 30);
      await waitFor((icon) => {
        const img = document.getElementById('plugin-dialog-icon');
        return !!img && img.complete && img.naturalWidth > 0 && img.getAttribute('src') === icon;
      }, plugin.icon);
      if (index === 0) {
        await clickAction('#plugin-dialog .primary-button[data-action="close-plugin-dialog"]');
        await waitFor(() => document.getElementById('plugin-dialog').open === false);
        await connectButton.click();
        await waitFor(() => document.getElementById('plugin-dialog').open === true);
        await clickAction('#plugin-dialog .dialog-head [data-action="close-plugin-dialog"]');
        await waitFor(() => document.getElementById('plugin-dialog').open === false);
      } else if (index % 2 === 0) {
        await clickAction('#plugin-dialog .primary-button[data-action="close-plugin-dialog"]');
        await waitFor(() => document.getElementById('plugin-dialog').open === false);
      } else {
        await clickAction('#plugin-dialog .dialog-head [data-action="close-plugin-dialog"]');
        await waitFor(() => document.getElementById('plugin-dialog').open === false);
      }
    }

    await clickAction('#plugins-screen [data-action="close-plugins"]');
    await waitFor(() => document.getElementById('plugins-screen').hidden && !document.getElementById('chat-screen').hidden);
    assert.equal(await page.locator('#chat-title').innerText(), 'New chat');

    // ---------------------------------------------------------------------
    // Home: model picker, composer menu, attachments
    // ---------------------------------------------------------------------
    await clickAction('#model-chip');
    await waitFor(() => document.getElementById('model-dialog').open === true);
    assert.equal(await page.locator('#model-list [data-type="local"]').count(), 1);
    assert.ok((await page.locator('#model-list .pick-row.is-active').innerText()).includes('Local model'));
    assert.equal(await page.locator('#model-list .set-badge.is-on').innerText(), 'Active');
    await clickAction('#model-dialog [data-action="close-model-dialog"]');
    await waitFor(() => document.getElementById('model-dialog').open === false);
    await clickAction('#model-chip');
    await waitFor(() => document.getElementById('model-dialog').open === true);
    await clickAction('#model-list [data-type="local"]');
    await waitFor(() => document.getElementById('model-dialog').open === false);
    assert.equal(await page.locator('#model-chip-label').innerText(), 'Local model');

    // Simulate only the connection check, never send a cloud prompt.
    await page.route('**/api/agent/check', route => route.fulfill({json:{model:'mock-agent'}}));
    await clickAction('#model-chip');
    await clickAction('#model-list [data-type="agent"]');
    await waitFor(() => document.querySelector('#composer .choice-model').textContent.includes('Codex agent'));
    assert.deepEqual((await api('/api/settings')).data.activeModel,{type:'agent'});
    await clickAction('#model-chip');
    await clickAction('#model-list [data-type="local"]');
    await waitFor(() => !document.querySelector('#model-dialog').open);
    await page.unroute('**/api/agent/check');

    // Composer menu: Choose model.
    await clickAction('#composer-plus');
    await waitFor(() => !document.getElementById('composer-menu').hidden && document.getElementById('composer-plus').getAttribute('aria-expanded') === 'true');
    assert.equal(await page.locator('#composer-menu .menu-item').count(), 7);
    await clickAction('#composer-menu [data-action="open-model-dialog"]');
    await waitFor(() => document.getElementById('model-dialog').open === true && document.getElementById('composer-menu').hidden);
    await clickAction('#model-dialog [data-action="close-model-dialog"]');
    await waitFor(() => document.getElementById('model-dialog').open === false);

    // Outside click closes a menu.
    await clickAction('#composer-plus');
    await waitFor(() => !document.getElementById('composer-menu').hidden);
    await clickAction('#orb-status');
    await waitFor(() => document.getElementById('composer-menu').hidden);

    // Saved files are a user choice. Merely selecting files never sends a message.
    const beforeSaved=fake.state.requests.length;
    const savedRoot=path.join(dataDir,'workspace');
    fs.mkdirSync(savedRoot,{recursive:true});
    fs.writeFileSync(path.join(savedRoot,'North.txt'),'Verified northern record');
    fs.writeFileSync(path.join(savedRoot,'South.csv'),'Item,Count\nTea,9');
    fs.writeFileSync(path.join(savedRoot,'Ignore.exe'),'unsupported');
    await page.locator('#prompt').fill('My unsent note');
    await clickAction('#composer-plus');
    await clickAction('#composer-menu [data-action="open-saved-files"]');
    const savedPicker=page.locator('#saved-files-dialog');
    const savedQuery=savedPicker.locator('input[type=search]');
    await savedQuery.fill('north');
    await savedPicker.getByLabel('Select North.txt').check();
    assert.equal(await savedPicker.locator('.saved-row').count(),1);
    await savedQuery.fill('.csv');
    await savedPicker.getByLabel('Select South.csv').check();
    assert.match(await savedPicker.locator('[role=status]').innerText(),/2 selected/);
    await clickAction('[data-action="attach-saved"]');
    await waitFor(()=>!document.querySelector('#saved-files-dialog').open);
    assert.deepEqual(await page.locator('#composer .attachment-name').allTextContents(),['North.txt','South.csv']);
    assert.equal(await page.locator('#prompt').inputValue(),'My unsent note');
    await clickAction('#composer [data-action="preview-text"]');
    await waitFor(()=>document.querySelector('#result-body').textContent.includes('Verified northern record'));
    await clickAction('[data-action="close-result-dialog"]');
    await clickAction('#composer-plus');
    await clickAction('#composer-menu [data-action="open-saved-files"]');
    await savedPicker.getByLabel('Select North.txt').waitFor();
    assert.equal(await savedPicker.getByLabel('Select North.txt').isDisabled(),true);
    assert.doesNotMatch(await savedPicker.innerText(),/Ignore.exe/);
    await clickAction('[data-action="close-saved-files"]');
    await page.locator('#composer .chip-remove').first().click();
    await page.locator('#composer .chip-remove').first().click();
    await page.locator('#prompt').fill('');
    assert.equal(fake.state.requests.length,beforeSaved);

    // Attach, remove, attach again and keep the file for the next message.
    async function attachNotes() {
      await clickAction('#composer-plus');
      await waitFor(() => !document.getElementById('composer-menu').hidden);
      const chooserPromise = page.waitForEvent('filechooser');
      await clickAction('#composer-menu [data-action="attach-files"]');
      const chooser = await chooserPromise;
      await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes for Jarvis') });
      await waitFor(() => document.querySelectorAll('#attachment-list .attachment-chip').length === 1);
    }
    await attachNotes();
    assert.equal(await page.locator('.attachment-name').innerText(), 'notes.txt');
    assert.equal(await page.locator('#composer-menu').isVisible(), false);
    await clickAction('.chip-remove[data-action="remove-attachment"]');
    await waitFor(() => document.querySelectorAll('#attachment-list .attachment-chip').length === 0 && document.getElementById('attachment-list').hidden);
    await attachNotes();

    // Composer menu: Plugins opens the Plugins screen.
    await clickAction('#composer-plus');
    await waitFor(() => !document.getElementById('composer-menu').hidden);
    await clickAction('#composer-menu [data-action="composer-plugins"]');
    await waitFor(() => !document.getElementById('plugins-screen').hidden && document.getElementById('composer-menu').hidden);
    await clickAction('#plugins-screen [data-action="close-plugins"]');
    await waitFor(() => document.getElementById('plugins-screen').hidden && !document.getElementById('chat-screen').hidden);

    // ---------------------------------------------------------------------
    // Settings: Model, Cloud models, Appearance, Data
    // ---------------------------------------------------------------------
    await clickAction('.settings-button[data-action="open-settings"]');
    await waitFor(() => document.getElementById('settings-dialog').open === true);
    assert.equal(await page.locator('#tab-general').getAttribute('aria-selected'), 'true');
    await clickAction('#tab-local');
    // Let the automatic model refresh settle so later assertions are deterministic.
    await waitFor(() => document.getElementById('model-status') && !document.getElementById('model-status').textContent.startsWith('Loading'));
    await page.locator('#settings-base-url').fill('ftp://bad');
    await clickAction('#settings-dialog [data-action="test-connection"]');
    assert.equal(await page.locator('#model-status').innerText(), 'Base URL must start with http:// or https://');
    await page.locator('#settings-base-url').fill(fake.baseUrl);
    await page.keyboard.press('Tab');
    await waitFor(() => document.getElementById('model-status').textContent === 'Found 3 models.');
    await clickAction('#settings-dialog [data-action="test-connection"]');
    await waitFor(() => document.getElementById('model-status').textContent === 'Connected. 3 models available.');
    await clickAction('#settings-dialog [data-action="refresh-models"]');
    await waitFor(() => document.getElementById('model-status').textContent === 'Found 3 models.');
    assert.deepEqual(await page.locator('#settings-model option').allTextContents(), ['Automatic', 'fake-fast', 'fake-slow', 'fake-cloud']);
    await page.locator('#settings-model').selectOption('fake-fast');
    await waitFor(() => document.getElementById('model-chip-label').textContent === 'fake-fast');
    await clickAction('#tab-answers');
    await page.locator('#settings-temperature').fill('5');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('[data-row="temperature"] [role="alert"]').innerText(), 'Temperature must be between 0 and 2.');
    await page.locator('#settings-temperature').fill('0.4');
    await page.keyboard.press('Tab');
    await page.locator('#settings-max-tokens').fill('1024');
    const lengthSaved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.request().postData()?.includes('maxTokens'));
    await page.keyboard.press('Tab');
    await lengthSaved;
    let settingsNow = (await api('/api/settings')).data;
    assert.equal(settingsNow.baseUrl, fake.baseUrl);
    assert.equal(settingsNow.model, 'fake-fast');
    assert.equal(settingsNow.temperature, 0.4);
    assert.equal(settingsNow.maxTokens, 1024);

    // A saved connection. New ones come from Add your own provider, see test/settings.test.js.
    await api('/api/cloud-models', 'POST', { name: 'Test Cloud', baseUrl: fake.baseUrl, model: 'fake-cloud', apiKey: 'sk-test-secret-123' });
    await clickAction('#tab-providers');
    const cloudRow = page.locator('#settings-page .set-row', { hasText: 'Test Cloud' });
    await cloudRow.waitFor();
    assert.match(await cloudRow.innerText(), /API key[\s\S]*Your own[\s\S]*1 model/);
    const secretsOnDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'secrets.json'), 'utf8'));
    assert.equal(secretsOnDisk.jarvisCredentialVersion, 1);
    assert.ok(secretsOnDisk.ciphertext);
    assert.ok(!JSON.stringify(secretsOnDisk).includes('sk-test-secret-123'));
    const settingsText = (await api('/api/settings')).text;
    assert.equal(settingsText.includes('sk-test-secret-123'), false, 'API keys must never be returned by the settings API');
    assert.equal(settingsText.includes('apiKey'), false);
    assert.equal(await cloudRow.count(), 1, 'the connection is listed once');

    // Remove confirmation: close with the X this time (Cancel is used later).
    await cloudRow.locator('[data-press="disconnect"]').click();
    await waitFor(() => document.getElementById('confirm-dialog').open === true);
    assert.equal(await page.locator('#confirm-title').innerText(), 'Remove Test Cloud?');
    assert.match(await page.locator('#confirm-message').innerText(), /goes back to the local model/);
    await clickAction('#confirm-dialog .dialog-head [data-action="close-confirm"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === false);
    assert.equal(await cloudRow.count(), 1);
    await cloudRow.locator('[data-press="choose-model"]').click();
    await clickAction('#connect-dialog [data-press="use-model"]');
    await waitFor(() => document.getElementById('model-chip-label').textContent === 'Test Cloud');
    await cloudRow.locator('.set-badge.is-on').waitFor();

    // Appearance tab: all four accents, ending back on gold.
    await clickAction('#tab-appearance');
    await waitFor(() => document.getElementById('tab-appearance').getAttribute('aria-selected') === 'true' && !!document.querySelector('.swatch'));
    const accentChecks = [
      ['sky', '#7CC7FF'],
      ['mint', '#7FE0B0'],
      ['rose', '#F29AB2'],
      ['gold', '#E3BC6A']
    ];
    for (const [accent, expectedVariable] of accentChecks) {
      const responsePromise = page.waitForResponse((response) => response.url().endsWith('/api/settings') && response.request().method() === 'PUT');
      await clickAction('[data-action="set-accent"][data-accent="' + accent + '"]');
      const response = await responsePromise;
      assert.equal(response.status(), 200);
      await waitFor((name) => document.body.classList.contains('accent-' + name), accent);
      assert.equal(await page.locator('.swatch.is-selected').getAttribute('data-accent'), accent);
      const cssVariable = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent').trim().toUpperCase());
      assert.equal(cssVariable, expectedVariable);
    }
    assert.equal(await page.locator('.swatch[aria-pressed="true"]').count(), 1);
    assert.equal((await api('/api/settings')).data.accent, 'gold');

    // Data tab: export downloads a JSON file.
    await clickAction('#tab-data');
    await waitFor(() => document.getElementById('tab-data').getAttribute('aria-selected') === 'true' && !document.querySelector('.swatch'));
    const exportFile = path.join(downloadsDir, 'jarvis-chats.json');
    await clickAction('[data-action="export-chats"]');
    await waitForFile(exportFile);
    const exported = JSON.parse(fs.readFileSync(exportFile, 'utf8'));
    assert.equal(exported.app, 'Jarvis');
    assert.equal(Array.isArray(exported.chats), true);
    assert.equal(exported.chats.length, 1);
    await waitFor(() => document.getElementById('toast').textContent.startsWith('Downloaded to '));

    // Delete all chats: cancel first, the real delete happens at the end.
    await clickAction('[data-action="delete-all-chats"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === true);
    assert.equal(await page.locator('#confirm-title').innerText(), 'Delete all chats?');
    await clickAction('#confirm-dialog .secondary-button[data-action="close-confirm"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === false);
    assert.equal((await api('/api/chats')).data.chats.length, 1);

    await clickAction('#settings-back');
    await waitFor(() => document.getElementById('settings-dialog').open === false);

    // ---------------------------------------------------------------------
    // Chat: cloud model, model picker, cloud removal
    // ---------------------------------------------------------------------
    await page.locator('#prompt').fill('Hello from cloud');
    await clickAction('#send-button');
    await waitFor(() => document.querySelectorAll('.message.user').length === 1 && document.querySelectorAll('.message.assistant.is-done').length === 1, undefined, 12000);
    assert.equal(await page.locator('.user-bubble').last().innerText(), 'Hello from cloud\n\n[Attached files: notes.txt]');
    assert.equal(await page.locator('.message.assistant.is-done .message-content').last().innerText(), 'Cloud says hello via fake-cloud.');
    assert.equal(await page.locator('#attachment-list').isVisible(), false);
    assert.equal(await page.locator('.attachment-chip').count(), 0);
    assert.equal(await page.locator('#chat-title').innerText(), 'Hello from cloud');
    assert.equal(await page.locator('.chat-item-title').innerText(), 'Hello from cloud');
    const cloudRequest = fake.state.requests.at(-1);
    assert.equal(cloudRequest.model, 'fake-cloud');
    assert.equal(cloudRequest.auth, 'Bearer sk-test-secret-123');
    assert.equal(cloudRequest.stream, true);
    assert.ok(cloudRequest.messages.at(-1).content.includes('[Attached files: notes.txt]'));
    assert.ok(cloudRequest.messages.at(-1).content.includes('notes for Jarvis'));

    // The simulated model proposes a search. Denial must reach the model without contacting a search engine.
    await clickAction('#composer .choice-model');
    await clickAction('#browse-endpoint');
    await clickAction('#model-list [data-type="endpoint"][data-id="fake-fast"]');
    await waitFor(() => document.querySelector('#composer .choice-model').textContent.includes('fake-fast'));
    await clickAction('#composer .choice-model');
    await clickAction('#model-list [data-type="cloud"]');
    await waitFor(() => document.querySelector('#composer .choice-model').textContent.includes('Test Cloud'));
    await clickAction('#assistants-nav');
    const assistantChooser = page.waitForEvent('filechooser');
    await clickAction('.wa-composer [data-action="attach-files"]');
    await (await assistantChooser).setFiles({ name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('Assistant attachment') });
    await waitFor(() => !!document.querySelector('#assistant-attachments .attachment-chip'));
    await clickAction('#assistant-attachments .chip-remove');
    await clickAction('.wa-composer [data-action="open-saved-files"]');
    await savedPicker.getByLabel('Select North.txt').check();
    await clickAction('[data-action="attach-saved"]');
    await waitFor(()=>!document.querySelector('#saved-files-dialog').open);
    assert.equal(await page.locator('#assistant-attachments .attachment-name').innerText(),'North.txt');
    await clickAction('#assistant-attachments .chip-remove');
    await page.locator('#assistant-prompt').fill('/image a square illustration');
    await clickAction('#assistant-send-button');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').textContent(),/square illustration/);
    assert.match(await page.locator('#approval-notice').textContent(),/cloud/);
    await clickAction('[data-action="deny-step"]');
    await waitFor(()=>document.querySelector('#assistant-messages .assistant.is-done')?.textContent.includes('Step skipped') &&
      document.querySelector('#assistant-send-button').dataset.action==='send-assistant-message');
    await page.locator('#assistant-prompt').fill('REQUEST_APPROVAL');
    await clickAction('#assistant-send-button');
    await waitFor(() => document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').textContent(), /do not run/);
    await clickAction('[data-action="deny-step"]');
    await waitFor(() => document.querySelectorAll('#assistant-messages .assistant.is-done').length===2);
    assert.match(fake.state.requests.at(-1).messages.at(-1).content, /Permission denied/);
    await clickAction('#assistant-chat-delete');
    await clickAction('#confirm-button');
    await waitFor(() => !document.querySelector('#confirm-dialog').open);
    await clickAction('.chat-item .chat-open');
    await waitFor(() => !document.querySelector('#chat-screen').hidden);

    // Model picker now lists both Local and the cloud model; switch back to Local.
    await clickAction('#model-chip');
    await waitFor(() => document.getElementById('model-dialog').open === true);
    assert.equal(await page.locator('#model-list :is([data-type="local"],[data-type="cloud"])').count(), 2);
    assert.ok((await page.locator('#model-list .pick-row.is-active').innerText()).includes('Test Cloud'));
    await clickAction('#model-list [data-type="local"]');
    await waitFor(() => document.getElementById('model-dialog').open === false && document.getElementById('model-chip-label').textContent === 'fake-fast');
    settingsNow = (await api('/api/settings')).data;
    assert.deepEqual(settingsNow.activeModel, { type: 'local' });

    // Remove the cloud model for real; its secret must be deleted too.
    await clickAction('.settings-button[data-action="open-settings"]');
    await waitFor(() => document.getElementById('settings-dialog').open === true);
    await clickAction('#tab-providers');
    await cloudRow.locator('[data-press="disconnect"]').click();
    await waitFor(() => document.getElementById('confirm-dialog').open === true);
    await clickAction('#confirm-button');
    await waitFor(() => document.getElementById('confirm-dialog').open === false);
    await cloudRow.waitFor({ state: 'detached' });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'secrets.json'), 'utf8')), {});
    assert.deepEqual((await api('/api/settings')).data.cloudModels, []);
    await clickAction('#settings-back');
    await waitFor(() => document.getElementById('settings-dialog').open === false);

    // ---------------------------------------------------------------------
    // Chat: local streaming, Markdown code + Copy, Stop, persistence
    // ---------------------------------------------------------------------
    await page.locator('#prompt').fill('Hello from local');
    await clickAction('#send-button');
    await waitFor(() => document.querySelectorAll('.message.assistant:not(.is-error):not(.is-streaming)').length === 2, undefined, 12000);
    assert.equal(await page.locator('.message.assistant:not(.is-error):not(.is-streaming) .message-content').last().innerText(), 'Echo from fake-fast: received.');
    assert.deepEqual(await page.locator('#messages .message-model').allTextContents(), ['fake-cloud', 'fake-fast']);
    assert.equal(await page.locator('.message.user').count(), 2);
    const localRequest = fake.state.requests.at(-1);
    assert.equal(localRequest.model, 'fake-fast');
    assert.equal(localRequest.auth, '');
    assert.equal(localRequest.messages.at(-1).role, 'user');
    assert.equal(localRequest.messages.at(-1).content, 'Hello from local');

    // Enter sends; Markdown code block gets a working Copy button.
    await page.locator('#prompt').fill('SHOW_CODE please');
    await page.locator('#prompt').press('Enter');
    await waitFor(() => document.querySelectorAll('.message.assistant:not(.is-error):not(.is-streaming)').length === 3, undefined, 12000);
    const lastAssistant = page.locator('.message.assistant:not(.is-error):not(.is-streaming)').last();
    const codeText = await lastAssistant.locator('.code-block pre code').evaluate((node) => node.textContent);
    assert.ok(codeText.includes('const answer = 42;'));
    assert.ok((await lastAssistant.locator('.markdown p').count()) >= 1);
    const copyButton = lastAssistant.locator('.code-copy[data-action="copy-code"]');
    assert.equal(await copyButton.innerText(), 'Copy');
    await copyButton.click();
    await waitFor(() => document.querySelector('.code-copy')?.textContent === 'Copied');
    assert.equal(await electronApp.evaluate(()=>globalThis.jarvisCopiedText), codeText);
    assert.ok((await page.locator('#toast').innerText()).includes('Code copied'));
    await waitFor(() => document.querySelector('.code-copy')?.textContent === 'Copy', undefined, 6000);
    assert.equal(await page.locator('.message.user').count(), 3);

    // Exercise the feature controllers with fake credentials and no live providers.
    const command = async text => {
      await page.locator('#prompt').fill(text);
      await page.locator('#prompt').press('Enter');
    };
    const callsBeforePreview=fake.state.requests.length;
    await page.locator('#prompt').evaluate(input=>{
      const clipboardData=new DataTransfer();
      clipboardData.items.add(new File(['<b>Local preview</b>'], 'Sample.txt',{type:'text/plain'}));
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
    });
    await command('/ocr');
    await waitFor(()=>document.querySelector('.text-preview pre')?.textContent==='<b>Local preview</b>');
    assert.equal(await page.locator('.text-preview pre b').count(),0);
    await clickAction('[data-action="copy-preview"]');
    await waitFor(()=>document.querySelector('#toast').textContent==='Text copied');
    assert.equal(await electronApp.evaluate(()=>globalThis.jarvisCopiedText),'<b>Local preview</b>');
    await clickAction('[data-action="close-result-dialog"]');
    await command('/time 9 am London to Delhi on 2090-01-20');
    const slotButton=page.locator('#messages [data-action="clock-reminder"]');
    await slotButton.waitFor({timeout:6000});
    assert.match(await page.locator('#messages .message.assistant').last().innerText(),/2:30 PM/);
    await page.locator('#prompt').fill('Keep my draft');
    await slotButton.click();
    assert.equal(await page.locator('#schedule-zone').inputValue(),'Europe/London');
    assert.equal(await page.locator('#schedule-when').inputValue(),'2090-01-20T09:00');
    await clickAction('#schedule-editor .secondary-button[data-action="close-schedule-editor"]');
    assert.equal(await page.locator('#prompt').inputValue(),'Keep my draft');
    assert.equal(await page.locator('#composer [data-action="remove-attachment"]').count(),1);
    assert.equal((await api('/api/schedules')).data.tasks.length,0);
    await command('/calc 15% off 200\n24 GiB to GB');
    await waitFor(()=>document.querySelector('#messages')?.textContent.includes('25.769803776 GB'));
    assert.match(await page.locator('#messages .message.assistant').last().innerText(),/170/);
    assert.equal(await page.locator('#composer [data-action="remove-attachment"]').count(),1);
    assert.equal(fake.state.requests.length,callsBeforePreview);
    await clickAction('#composer [data-action="remove-attachment"]');
    if(process.platform==='win32'){
      await page.locator('#prompt').evaluate(async input=>{
        const canvas=document.createElement('canvas');
        canvas.width=840;
        canvas.height=180;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='white';ctx.fillRect(0,0,840,180);
        ctx.fillStyle='black';ctx.font='56px Arial';ctx.fillText('Order 58347',40,110);
        const image=await new Promise(resolve=>canvas.toBlob(resolve));
        const clipboardData=new DataTransfer();
        clipboardData.items.add(new File([image],'screen.png',{type:'image/png'}));
        input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
      });
      await clickAction('#composer [data-action="preview-text"]');
      await waitFor(()=>document.querySelector('#result-body').textContent.includes('58347') ||
        document.querySelector('#result-body').textContent.includes('installed OCR language'), undefined, 40000);
      await clickAction('[data-action="close-result-dialog"]');
      await clickAction('#composer [data-action="remove-attachment"]');
      assert.equal(fake.state.requests.length,callsBeforePreview);
    }
    await page.locator('#prompt').fill('/go');
    await clickAction('#command-menu [data-action="pick-command"][data-command="goal"]');
    assert.equal(await page.locator('#prompt').inputValue(), '/goal ');
    await command('/goal Review the draft');
    await waitFor(() => document.querySelector('#goal-text').textContent === 'Review the draft');
    await clickAction('[data-action="clear-goal"]');
    await waitFor(() => document.querySelector('#goal-banner').hidden);
    await command('/help');
    await waitFor(() => document.querySelector('#result-dialog').open);
    assert.match(await page.locator('#result-body').innerText(), /\/debug/);
    await clickAction('[data-action="close-result-dialog"]');
    const gallery=path.join(dataDir,'generated');
    fs.mkdirSync(gallery,{recursive:true});
    const sample='Jarvis-'+crypto.randomUUID()+'.png';
    fs.writeFileSync(path.join(gallery,sample),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'));
    await command('/images');
    await waitFor(()=>document.querySelector('#result-dialog').open && document.querySelector('#result-body img')?.naturalWidth===1);
    await clickAction('#result-body .file-result');
    await waitForFile(path.join(downloadsDir,sample));
    assert.ok(fs.readFileSync(path.join(downloadsDir,sample)).equals(fs.readFileSync(path.join(gallery,sample))));
    await clickAction('[data-action="close-result-dialog"]');
    await command('/files');
    await savedPicker.getByLabel('Select '+sample).check();
    await clickAction('[data-action="attach-saved"]');
    await waitFor(()=>!document.querySelector('#saved-files-dialog').open);
    assert.equal(await page.locator('#composer .attachment-name').innerText(),sample);
    await page.locator('#composer .chip-remove').click();
    await command('/abilities');
    await waitFor(() => document.querySelector('#result-dialog').open);
    assert.match(await page.locator('#result-body').innerText(), /PDF/);
    await clickAction('[data-action="close-result-dialog"]');
    await command('/debug');
    await clickAction('[data-action="refresh-debug"]');
    await waitFor(() => document.querySelector('#debug-body').textContent.includes('fake-fast'));
    await clickAction('[data-action="close-debug-dialog"]');

    await clickAction('#plugins-nav');
    const tool = '#tools-grid [data-action="toggle-tool"][data-id="web-search"]';
    await clickAction(tool);
    await waitFor(s => document.querySelector(s)?.getAttribute('aria-checked') === 'false', tool);
    await clickAction(tool);
    await waitFor(s => document.querySelector(s)?.getAttribute('aria-checked') === 'true', tool);
    await clickAction('[data-action="close-plugins"]');

    await clickAction('#assistants-nav');
    await clickAction('#assistant-new-button');
    await page.locator('#assistant-name').fill('Review helper');
    await page.locator('#assistant-instructions').fill('Make a checklist.');
    await clickAction('[data-action="pick-assistant-avatar"][data-avatar="fox"]');
    await clickAction('#assistant-form [type="submit"]');
    await waitFor(() => document.querySelector('#assistant-chat-name').textContent === 'Review helper');
    assert.match(await page.locator('#assistant-chat-avatar').getAttribute('src'), /fox\.svg/);
    const assistantId = (await api('/api/assistants')).data.assistants.find(a => a.name === 'Review helper').id;
    await clickAction('[data-action="assistant-edit"][data-id="' + assistantId + '"]');
    await page.locator('#assistant-tagline').fill('Read the draft');
    await clickAction('#assistant-form [type="submit"]');
    await waitFor(() => document.querySelector('#assistant-chat-tagline').textContent === 'Read the draft');
    await clickAction('#assistant-new-chat');
    await waitFor(() => !document.querySelector('#assistant-chat-rename').disabled);
    await page.locator('[data-action="assistant-suggestion"]').first().click();
    await clickAction('#assistant-send-button');
    await waitFor(() => !!document.querySelector('#assistant-messages .assistant.is-done'));
    assert.ok(fake.state.requests.at(-1).messages[0].content.includes('Make a checklist.'));
    assert.equal(await page.locator('#assistant-messages .message-model').last().textContent(), 'fake-fast');
    await clickAction('#assistant-chat-rename');
    await page.locator('#rename-input').fill('Review thread');
    await clickAction('#rename-form [type="submit"]');
    await waitFor(() => document.querySelector('#assistant-chat-tagline').textContent === 'Review thread');
    await page.locator('#assistant-prompt').fill('For this assistant only');
    await page.locator('#file-input').setInputFiles({name:'assistant-private.txt',mimeType:'text/plain',buffer:Buffer.from('Private')});
    await page.locator('[data-action="select-assistant"]').first().click();
    assert.equal(await page.locator('#assistant-prompt').inputValue(),'');
    assert.equal(await page.locator('#assistant-attachments .attachment-chip').count(),0);
    assert.match(await page.locator('[data-action="open-assistant-chat"]').innerText(),/Draft · Review thread/);
    await clickAction('[data-action="open-assistant-chat"]');
    await waitFor(() => document.querySelector('#assistant-chat-name').textContent === 'Review helper');
    await waitFor(()=>document.querySelector('#assistant-prompt').value==='For this assistant only');
    assert.equal(await page.locator('#assistant-attachments .attachment-name').innerText(),'assistant-private.txt');
    await clickAction('#assistant-attachments .chip-remove');
    await page.locator('#assistant-prompt').fill('SLOW_STREAM stop test');
    await clickAction('#assistant-send-button');
    await waitFor(() => !!document.querySelector('#assistant-messages .is-streaming .message-content')?.textContent);
    assert.equal(await page.locator('#assistant-messages .is-streaming .message-model').textContent(), 'fake-fast');
    await clickAction('#assistant-send-button');
    await waitFor(() => !!document.querySelector('#assistant-messages .stopped-badge'));
    await clickAction('#assistant-chat-delete');
    await clickAction('#confirm-button');
    await waitFor(() => document.querySelector('#assistant-chats-empty').hidden === false);
    await clickAction('[data-action="assistant-delete"][data-id="' + assistantId + '"]');
    await clickAction('#confirm-button');
    await waitFor(() => !document.querySelector('[data-action="assistant-delete"]'));
    await clickAction('.chat-item .chat-open');

    const modelsDir = path.join(dataDir, 'models');
    fs.mkdirSync(modelsDir, { recursive: true });
    fs.writeFileSync(path.join(modelsDir, 'fixture.gguf'), 'catalog fixture only');
    await clickAction('.settings-button');
    await clickAction('#tab-local');
    await clickAction('#rescan-local-models');
    await clickAction('[data-action="use-local-model"]');
    await waitFor(() => document.querySelector('#model-chip-label').textContent.includes('fixture'));
    const activeFile = (await api('/api/settings')).data.activeModel;
    assert.equal(activeFile.type, 'gguf');
    await waitFor(() => document.querySelector('#gpu-label').textContent === 'Load failed');
    assert.match(await page.locator('#model-notice').innerText(),/Model not loaded/);
    await page.route('**/api/gpu', route => route.fulfill({ json: {
      id: activeFile.id, phase: 'ready', backend: 'vulkan', devices: ['Test GPU'], gpuLayers: 53,
      museReady:true, museAuto:route.request().headers()['x-jarvis-muse']==='test-key',
      utilization: 37, vram: { used: 16 * 2 ** 30, total: 24 * 2 ** 30 },
      contextSize:50176,
      generation: { running:false, contextUsed:47123, outputTokens:98, firstTokenMs:6200, toolMs:3300, wallFirstTokenMs:9500, tokensPerSecond:32.1 }
    } }));
    await waitFor(() => document.querySelector('#gpu-label').textContent === 'GPU 37%');
    assert.equal(await page.locator('#model-notice').isVisible(),false);
    assert.equal(await page.locator('#gpu-memory').textContent(), '16.0 / 24.0 GiB');
    assert.match(await page.locator('#gpu-context.near-limit').textContent(),/Last context · 47.123 \/ 50.176/);
    assert.match(await page.locator('#gpu-panel').getAttribute('title'),/3.053 free at the end/);
    assert.match(await page.locator('#gpu-panel').getAttribute('title'), /Last reply 32.1 tokens\/s · 6.2 s model time to first token · 3.3 s on tools and approvals · 9.5 s to first token including waits · 98 output tokens/);
    assert.match(await page.locator('#local-runtime-info').textContent(), /Test GPU · Vulkan · 53 GPU layers/);
    const museSettings=(await api('/api/settings')).data;
    await page.route('**/api/muse-auto',route=>route.fulfill({json:{key:'test-key',settings:museSettings}}));
    await clickAction('#settings-back');
    await clickAction('#composer .choice-permissions');
    await clickAction('[data-policy="auto"]');
    await waitFor(()=>document.querySelector('#confirm-dialog').open);
    assert.match(await page.locator('#confirm-message').innerText(),/control your PC/);
    await clickAction('#confirm-dialog .secondary-button[data-action="close-confirm"]');
    assert.equal(await page.locator('.choice-permissions[data-auto]').count(),0);
    await clickAction('#composer .choice-permissions');
    await clickAction('[data-policy="auto"]');
    await clickAction('#confirm-button');
    await waitFor(()=>document.querySelectorAll('.choice-permissions[data-auto]').length===2);
    await page.route('**/api/search?*',route=>route.fulfill({json:{text:route.request().headers()['x-jarvis-muse']==='test-key'?'Automatic':'Missing'}}));
    await page.locator('#prompt').fill('/search synthetic');
    await clickAction('#send-button');
    await waitFor(()=>document.querySelector('#result-body').textContent.includes('Automatic'));
    await page.keyboard.press('Escape');
    await page.unroute('**/api/search?*');
    // Simulate the trust event for the fixture model. The picker and
    // revocation still go through the real desktop folder bridge.
    await electronApp.evaluate(({dialog},folder)=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{
        dialog.showOpenDialog=original;
        return {canceled:false,filePaths:[folder]};
      };
    },folderFixture);
    await clickAction('#composer .choice-folder');
    await clickAction('[data-action="choose-folder"]');
    await waitFor(()=>document.querySelectorAll('.choice-folder[data-selected]').length===2);
    await clickAction('[data-action="close-folder"]');
    await page.route('**/api/chat/*/stream',route=>{
      const {folderId}=route.request().postDataJSON();
      const events=[{type:'command-trust',folderId},{type:'done',message:{content:'Synthetic status'}}];
      return route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});
    },{times:1});
    await command('/run node --version');
    await waitFor(()=>document.querySelectorAll('.choice-folder[data-trusted]').length===2);
    await clickAction('#composer .choice-folder');
    await clickAction('[data-action="revoke-commands"]');
    await waitFor(()=>document.querySelector('#command-trust').hidden && !document.querySelector('.choice-folder[data-trusted]'));
    await clickAction('[data-action="detach-folder"]');
    await clickAction('[data-action="close-folder"]');
    await page.locator('#prompt').fill('');
    await clickAction('#composer .choice-permissions');
    await clickAction('[data-policy="ask"]');
    await waitFor(()=>!document.querySelector('.choice-permissions[data-auto]'));
    await page.unroute('**/api/muse-auto');
    await page.unroute('**/api/gpu');
    const continueRequests=[];
    const cutId=crypto.randomUUID();
    await page.route('**/api/chat/*/stream',route=>{
      const request=route.request().postDataJSON();
      continueRequests.push(request);
      const first=continueRequests.length===1;
      const localUsage={modelId:activeFile.id,contextSize:50176,contextUsed:1245,outputTokens:10,limited:first,canContinue:first};
      const events=[
        {type:'meta',title:'Story',...(first?{userMessage:{role:'user',content:request.message}}:{continueId:cutId})},
        {type:'delta',content:first?'A boat':' sailed.'},
        continueRequests.length===2?{type:'error',error:'Could not continue'}:
          {type:'done',message:{id:first?cutId:crypto.randomUUID(),role:'assistant',localUsage,content:first?'A boat':'A boat sailed.'}}
      ];
      return route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});
    },{times:3});
    await page.locator('#prompt').fill('/ask A story please');
    await clickAction('#send-button');
    await waitFor(()=>document.querySelector('[data-action="continue-reply"]'));
    await page.locator('#prompt').fill('Draft for the next message');
    const lastAnswer=page.locator('#messages .message.assistant').last();
    const rowCount=await page.locator('#messages .message').count();
    assert.equal(continueRequests[0].message,'/ask A story please');
    assert.equal(continueRequests[0].expectedModel.id,activeFile.id);
    await clickAction('[data-action="continue-reply"]');
    await waitFor(()=>document.querySelector('[data-action="continue-reply"]'));
    assert.equal(await lastAnswer.locator('.message-content').innerText(),'A boat');
    await clickAction('[data-action="continue-reply"]');
    await waitFor(()=>!document.querySelector('[data-action="continue-reply"]') && !document.querySelector('.is-streaming'));
    assert.equal(await lastAnswer.locator('.message-content').innerText(),'A boat sailed.');
    assert.equal(await page.locator('#messages .message').count(),rowCount);
    assert.equal(await page.locator('#prompt').inputValue(),'Draft for the next message');
    assert.deepEqual(continueRequests.slice(1).map(r=>[r.message,r.continueId,r.files]),[['/continue',cutId,[]],['/continue',cutId,[]]]);
    await lastAnswer.locator('.reply-usage summary').click();
    assert.match(await lastAnswer.locator('.reply-usage').innerText(),/48.931 tokens free/);
    await page.locator('#prompt').fill('');
    // A synthetic local task asks a question and resumes in the same chat.
    const workRequests=[];
    const taskId=crypto.randomUUID();
    await page.route('**/api/chat/*/stream',route=>{
      const request=route.request().postDataJSON();
      workRequests.push(request);
      const first=workRequests.length===1;
      const work={id:first?taskId:crypto.randomUUID(),objective:'Review the report',state:first?'input':'review',
        testRuns:[{status:first?'stale':'passed',label:'Preview · mobile · index.html'}],
        editedFiles:[{path:'src/total.js',status:first?'changed':'verified'}],
        actionChecks:[{label:'Search online for rainfall',done:true,search:{query:'rainfall <b>data</b>',sources:[
          {url:'https://example.org/rainfall',title:'Rainfall'},{url:'javascript:alert(1)'},{url:'https://user@example.org/'}
        ]}},{label:'Read example.org',done:true,page:{url:'https://example.org/read',title:'Example',readAt:new Date().toISOString(),
          passages:['Literal <b>words</b> from the page.']}},{label:'Create <b>summary</b>',done:!first}],
        note:first?'Which format?':'The report was checked.',rounds:[{summary:'Read <b>report</b>.'}]};
      const events=[
        {type:'meta',title:'Task',userMessage:{role:'user',content:request.message}},
        {type:'work',work:{...work,state:'running'},steps:[]},
        {type:'done',message:{role:'assistant',work,content:first?'Choose a format.':'Plain text report'}}
      ];
      return route.fulfill({contentType:'text/event-stream',body:events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});
    },{times:2});
    await command('/goal Review the report');
    await waitFor(()=>!document.querySelector('#goal-banner').hidden);
    assert.equal(await page.locator('#assistant-goal-banner .goal-text').textContent(),'Review the report');
    await page.locator('#prompt').fill('Keep this unsent draft');
    await clickAction('#goal-banner [data-action="start-work"]');
    await waitFor(()=>document.querySelector('.work-card[data-status="input"] textarea'));
    assert.match(await page.locator('.work-card .work-tests').innerText(),/Rerun after edit · Preview · mobile/);
    assert.equal(await page.locator('.work-card .work-files li').textContent(),'Changed or unavailable · src/total.js');
    const checklist=page.locator('.work-card[data-status="input"] .work-actions');
    assert.equal(await checklist.locator('[data-status="pending"]').textContent(),'Pending · Create <b>summary</b>');
    assert.equal(await checklist.locator('b').count(),0);
    assert.equal(await checklist.locator('a').count(),2);
    assert.equal(await checklist.locator('a').first().getAttribute('href'),'https://example.org/rainfall');
    assert.equal(await checklist.locator('a').last().getAttribute('href'),'https://example.org/read');
    assert.equal(await checklist.locator('blockquote').textContent(),'Literal <b>words</b> from the page.');
    await page.locator('.work-card textarea').fill('Plain text');
    await clickAction('[data-action="resume-work"]');
    await waitFor(()=>document.querySelector('.work-card[data-status="review"]'));
    await page.locator('.work-card[data-status="review"] > summary').click();
    assert.match(await page.locator('.work-card[data-status="review"] .work-tests').innerText(),/Passed · Preview · mobile/);
    assert.equal(await page.locator('.work-card[data-status="review"] .work-actions [data-status="passed"]').count(),3);
    assert.equal(await page.locator('.work-card[data-status="review"] .work-files li').textContent(),'Verified · src/total.js');
    assert.deepEqual(workRequests.map(r=>r.message),['/work Review the report','/resume Plain text']);
    assert.equal(workRequests[1].resumeId,taskId);
    assert.equal(await page.locator('#prompt').inputValue(),'Keep this unsent draft');
    assert.equal(await page.locator('.work-card b').count(),0);
    assert.equal(await page.locator('[data-action="resume-work"]').count(),0);
    await clickAction('[data-action="clear-goal"]');
    await waitFor(()=>document.querySelector('#goal-banner').hidden);
    // Hold the synthetic stream open so progress can arrive during typing.
    const liveId=crypto.randomUUID(),liveKey=crypto.randomUUID();
    await page.evaluate(({id,key})=>{
      const original=window.fetch,encode=new TextEncoder();
      const work={id,objective:'Check the figures',state:'running',rounds:[],guidance:[],note:'Starting'};
      let stream;
      const emit=event=>stream.enqueue(encode.encode('data: '+JSON.stringify(event)+'\n\n'));
      window.fetch=async (url,init)=>{
        if (/^\/api\/chat\/[^/]+\/stream$/.test(url)) {
          return new Response(new ReadableStream({start(controller){
            stream=controller;
            emit({type:'meta',title:'Task',userMessage:{role:'user',content:JSON.parse(init.body).message}});
            emit({type:'work-control',id,key});
            emit({type:'work',work,steps:[]});
          }}),{headers:{'Content-Type':'text/event-stream'}});
        }
        if (url==='/api/work/'+id+'/guidance') {
          const {text}=JSON.parse(init.body);
          const valid=init.headers['X-Jarvis-Work']===key && init.method==='POST' && init.redirect==='error';
          work.guidance.push(text);
          if (valid && work.guidance.length===1) {
            emit({type:'work',work,steps:[]});
            emit({type:'approval',callId:'test-call',approval:{
              name:'create_file',id:'test-approval',expiresAt:Date.now()+120000,args:{name:'results.txt'}
            }});
            return Response.json({accepted:true});
          }
          window.fetch=original;
          emit({type:'withdraw-approval',callId:'test-call'});
          work.state='review';
          work.note=valid?'Checked the new numbers':'Invalid update';
          emit({type:'done',message:{role:'assistant',work,content:'Done'}});
          stream.close();
          return Response.json({accepted:valid});
        }
        return original(url,init);
      };
      window.taskProgress=()=>{
        emit({type:'progress',text:'Calculating…'});
        work.note='Calculating';
        emit({type:'work',work,steps:[]});
        delete window.taskProgress;
      };
    },{id:liveId,key:liveKey});
    await command('/work Check the figures');
    const thinking=page.locator('#messages .work-card.thinking').last();
    await thinking.waitFor();
    assert.equal(await thinking.evaluate(el=>el.open),false);
    await thinking.locator(':scope > summary').click();
    const correction=page.locator('[aria-label="Update the running task"]');
    await correction.fill('Use <b>new</b> numbers');
    await page.evaluate(()=>window.taskProgress());
    await waitFor(()=>document.querySelector('.work-card[data-status="running"] .work-note')?.textContent==='Calculating');
    assert.ok(await correction.evaluate(el=>el===document.activeElement));
    assert.equal(await correction.inputValue(),'Use <b>new</b> numbers');
    assert.ok(!(await page.locator('#messages').innerHTML()).includes(liveKey));
    await clickAction('[data-action="update-work"]');
    await page.locator('#approval-update summary').click();
    await page.locator('#approval-guidance').fill('Keep the results in chat.');
    await clickAction('[data-action="correct-step"]');
    await waitFor(()=>!document.querySelector('#approval-dialog').open);
    await waitFor(()=>document.querySelector('#messages').textContent.includes('Checked the new numbers'));
    assert.deepEqual(await page.locator('.work-card').last().locator('details li').allTextContents(),
      ['Use <b>new</b> numbers','Keep the results in chat.']);
    assert.equal(await page.locator('.work-card b').count(),0);
    assert.equal(await page.locator('[data-action="update-work"]').count(),0);
    await page.locator('#prompt').fill('');
    await clickAction('.settings-button');
    // An account key from an earlier version is an ordinary provider row and stays usable.
    await api('/api/accounts/chatgpt/connect', 'POST', { method: 'apiKey', apiKey: 'temporary-fixture-key', model: 'fake-fast' });
    await clickAction('#tab-providers');
    await page.locator('[data-press="disconnect"][data-id="openai"]').waitFor();
    assert.equal((await api('/api/accounts')).data.accounts[0].model, 'fake-fast');
    await api('/api/accounts/chatgpt/use', 'POST');
    await page.reload();
    await waitForAppReady();
    await waitFor(() => document.querySelector('#model-chip-label').textContent === 'ChatGPT');
    await waitFor(() => document.querySelector('#gpu-panel').hidden);
    await clickAction('#model-chip');
    assert.ok((await page.locator('#model-list .pick-row.is-active').innerText()).includes('ChatGPT'));
    await clickAction('#model-list [data-type="gguf"]');
    await waitFor(()=>document.querySelector('#agent-check').textContent.includes('not a valid GGUF'));
    assert.equal((await api('/api/settings')).data.activeModel.type,'account');
    // A valid v3 container header passes preflight. The empty model still
    // cannot run inference, which exercises the local lookup fallback below.
    const header=Buffer.alloc(24);
    header.write('GGUF');
    header.writeUInt32LE(3,4);
    fs.writeFileSync(path.join(modelsDir,'fixture.gguf'),header);
    await clickAction('#picker-scan');
    await waitFor(()=>document.querySelector('#agent-check').textContent.includes('GGUF file'));
    const selectedResponse=page.waitForResponse(r=>r.url().includes('/api/local-models/') && r.url().endsWith('/use'));
    await clickAction('#model-list [data-type="gguf"]');
    const selectedFile=await selectedResponse;
    assert.ok(selectedFile.ok(),await selectedFile.text());
    await waitFor(() => !document.querySelector('#model-dialog').open);
    await page.reload();
    await waitForAppReady();
    await waitFor(() => document.querySelector('#model-chip-label').textContent.includes('fixture'));
    // An explicit local lookup must ask even if the GGUF cannot call tools.
    const newSearch = page.waitForResponse(r => r.url().endsWith('/api/chats') && r.request().method() === 'POST');
    await clickAction('[data-action="new-chat"]');
    const searchChat = await (await newSearch).json();
    await page.locator('#prompt').fill('search online and tell me todays aqi');
    await clickAction('#send-button');
    await waitFor(() => document.querySelector('#messages .assistant.is-done')?.textContent.includes('postal code'));
    await page.locator('#prompt').fill('London');
    await clickAction('#send-button');
    await waitFor(() => document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').textContent(), /todays aqi London/);
    await clickAction('[data-action="deny-step"]');
    // Streamed text can appear before the recorded reply finishes saving.
    await waitFor(() => document.querySelector('#messages').textContent.includes('No query was sent') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    await command('/weather');
    await waitFor(()=>document.querySelector('#messages .weather-options input') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    await page.locator('#prompt').fill('Keep this unsent draft');
    await page.locator('#messages .weather-options input').fill('Berlin, Germany');
    await clickAction('#messages [data-action="check-conditions"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').textContent(),/Berlin, Germany/);
    assert.match(await page.locator('#approval-args').textContent(),/Open-Meteo/);
    await clickAction('[data-action="deny-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('Weather lookup declined') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(await page.locator('#prompt').inputValue(),'Keep this unsent draft');
    await page.locator('#prompt').fill('What is 17.5% of 2460?');
    await clickAction('#send-button');
    await waitFor(() => document.querySelector('#messages').textContent.includes('430.5') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    await page.locator('#prompt').fill('Create a file called verification.txt containing a saved result');
    await clickAction('#send-button');
    await waitFor(() => document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').textContent(), /verification.txt/);
    assert.match(await page.locator('#approval-args').textContent(), /a saved result/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(() => !!document.querySelector('#messages .file-result'));
    await page.locator('#messages .activity-bar > summary').last().click();
    assert.match(await page.locator('#messages .tool-receipt').last().innerText(), /Created verification.txt/);
    await page.locator('#messages .file-result').click();
    const received = path.join(downloadsDir,'verification.txt');
    await waitForFile(received);
    assert.equal(fs.readFileSync(received,'utf8'),'a saved result');
    fs.writeFileSync(received,'keep my changes');
    await page.locator('#messages .file-result').click();
    const duplicate = path.join(downloadsDir,'verification (1).txt');
    await waitForFile(duplicate);
    assert.equal(fs.readFileSync(duplicate,'utf8'),'a saved result');
    assert.equal(fs.readFileSync(received,'utf8'),'keep my changes');
    const savedPath=path.join(dataDir,'workspace','verification.txt');
    const savedLink=page.locator('#messages .file-result');
    assert.match(await savedLink.getAttribute('href'),/\?version=[a-f0-9]{64}$/);
    // Chromium logs the two deliberate HTTP conflicts even when the UI
    // handles them. Match the exact fixture URL and count at the end.
    const staleUrl=new URL('/api/workspace/verification.txt',page.url()).href;
    const conflictLog='error: Failed to load resource: the server responded with a status of 409 (Conflict) at '+staleUrl;
    fs.writeFileSync(savedPath,'a stale result');
    await page.locator('#prompt').fill('Unsent draft');
    await savedLink.click();
    await waitFor(()=>document.querySelector('#toast').textContent.includes('changed after it was saved'));
    assert.ok(!fs.existsSync(path.join(downloadsDir,'verification (2).txt')));
    const refused=page.waitForResponse(r=>r.url().includes('/api/workspace/verification.txt?version=') && r.status()===409);
    await clickAction('#messages [data-action="reuse-file"][data-name="verification.txt"]');
    await refused;
    assert.equal(await page.locator('#composer .attachment-name').count(),0);
    assert.equal(await page.locator('#prompt').inputValue(),'Unsent draft');
    fs.writeFileSync(savedPath,'a saved result');
    await page.locator('#prompt').fill('Read file verification.txt');
    await clickAction('#send-button');
    await waitFor(() => document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="approve-step"]');
    await waitFor(() => document.querySelector('#messages .assistant.is-done:last-child code')?.textContent.includes('a saved result'));
    await page.locator('#prompt').fill('Run JS: [20,22].reduce((a,b)=>a+b)');
    await clickAction('#send-button');
    await waitFor(() => document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/reduce/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(() => document.querySelector('#messages .assistant.is-done:last-child code')?.textContent.trim() === '42');
    const scheduleMessage=async (message,detail)=>{
      await command(message);
      await waitFor(()=>document.querySelector('#approval-dialog').open);
      if(detail)assert.match(await page.locator('#approval-args').innerText(),detail);
      await clickAction('[data-action="approve-step"]');
      await waitFor(()=>document.querySelector('#messages .assistant.is-done:last-child .schedule-receipt'));
    };
    await scheduleMessage('Remind me on 2090-06-10 at 9 am in Tokyo to check sales',/check sales/);
    await scheduleMessage('Move it to 4 pm',/Change the scheduled time/);
    await scheduleMessage('Remind me on 2090-06-09 at 4 pm in Tokyo to check inventory',/inventory/);
    await scheduleMessage('Show my reminders');
    const receipts=page.locator('#messages .schedule-receipt');
    await receipts.last().locator('select').selectOption({index:1});
    await page.locator('#prompt').fill('Keep this reminder draft');
    await receipts.last().getByRole('button',{name:'Edit schedule'}).click();
    await waitFor(()=>document.querySelector('#schedule-editor').open);
    assert.equal(await page.locator('#schedule-text').inputValue(),'check sales');
    assert.equal(await page.locator('#schedule-when').inputValue(),'2090-06-10T16:00');
    assert.equal(await page.locator('#schedule-zone').inputValue(),'Asia/Tokyo');
    await clickAction('#schedule-editor .secondary-button[data-action="close-schedule-editor"]');
    await receipts.last().getByRole('button',{name:'Results'}).click();
    await waitFor(()=>document.querySelector('#schedule-results').open);
    await clickAction('[data-action="close-schedule-results"]');
    assert.equal(await page.locator('#prompt').inputValue(),'Keep this reminder draft');
    await scheduleMessage('Pause reminder 2',/check sales/);
    const savedTasks=(await api('/api/schedules')).data.tasks;
    assert.deepEqual(savedTasks.map(t=>[t.text,t.paused]),[['check inventory',false],['check sales',true]]);
    await receipts.first().getByRole('button',{name:'Edit schedule'}).click();
    await waitFor(()=>document.querySelector('#toast').textContent.includes('schedule changed'));
    assert.equal(await page.locator('#schedule-editor').isVisible(),false);
    const streamUrl = '**/api/chat/' + searchChat.id + '/stream';
    // Run a real failed preview. Only the repair generation is simulated.
    fs.writeFileSync(path.join(folderFixture,'fault.html'),'<h1>Page</h1><script>throw Error("test error")</script>');
    await electronApp.evaluate(({dialog},folder)=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{
        dialog.showOpenDialog=original;
        return {canceled:false,filePaths:[folder]};
      };
    },folderFixture);
    await page.locator('#prompt').fill('Private draft waiting');
    await page.locator('#prompt').evaluate(input=>{
      const clipboardData=new DataTransfer();
      clipboardData.items.add(new File(['Attachment stays here'],'Keep.txt',{type:'text/plain'}));
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
    });
    await clickAction('#composer .choice-folder');
    await clickAction('[data-action="choose-folder"]');
    await waitFor(()=>document.querySelectorAll('.choice-folder[data-selected]').length===2);
    await page.locator('#code-question').fill('qzvmissingkeyword');
    await page.locator('#code-question').press('Enter');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/qzvmissingkeyword/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('0 matching excerpts') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(await page.locator('#prompt').inputValue(),'Private draft waiting');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'Keep.txt');
    await command('/code qzvotherkeyword');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="deny-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('Code search was skipped') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    fs.writeFileSync(path.join(folderFixture,'trace.ts'),'function saveRow(id:number){}\nfunction submitRow(){saveRow(1)}'+'\nsaveRow(2);'.repeat(40));
    await command('/definition saveRow');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/Find definitions of saveRow/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('trace.ts:1:10') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    await command('What calls that function?');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/Find calls to saveRow/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('in submitRow') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    const nav=page.locator('#messages .symbol-controls').last();
    await nav.locator('select').selectOption('submitRow');
    await page.locator('#prompt').fill('Retain this code draft');
    await nav.locator('[data-mode=definition]').click();
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/Find definitions of submitRow/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('trace.ts:2:10') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(await page.locator('#prompt').inputValue(),'Retain this code draft');
    await page.locator('#messages .symbol-controls [data-more="saveRow"]').click();
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/Next page/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('trace.ts:42:1') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    await page.locator('#messages .symbol-controls [data-mode=calls]').first().click();
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="deny-step"]');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'Keep.txt');
    await page.locator('#composer .chip-remove').click();
    await command('/preview fault.html');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="approve-step"]');
    const repairButton=page.locator('#messages .project-preview [data-repair]');
    await repairButton.waitFor({timeout:40000});
    const repairId=await repairButton.getAttribute('data-repair');
    assert.ok((await page.locator('#messages .project-preview img').getAttribute('src')).endsWith(repairId+'.jpg'));
    assert.match(await page.locator('#messages .preview-error').last().textContent(),/test error|Page issues/);
    let repairRequest;
    await page.route(streamUrl,route=>{
      repairRequest=route.request().postDataJSON();
      return route.fulfill({contentType:'text/event-stream',body:[
        {type:'meta',title:'Repair',userMessage:{role:'user',content:repairRequest.message}},
        {type:'done',message:{role:'assistant',content:'Test repair received.'}}
      ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')});
    },{times:1});
    await page.locator('#prompt').fill('Keep my draft');
    await page.locator('#messages .project-preview textarea').fill('expect Page');
    await repairButton.click();
    await waitFor(()=>document.querySelector('#toast').textContent.includes('Run the edited steps'));
    assert.equal(repairRequest,undefined);
    await page.locator('#messages .project-preview textarea').fill('');
    await repairButton.click();
    await waitFor(()=>document.querySelector('#messages').textContent.includes('Test repair received.'));
    assert.equal(repairRequest.previewId,repairId);
    assert.match(repairRequest.message,/^\/work Fix and retest/);
    assert.equal(await page.locator('#prompt').inputValue(),'Keep my draft');
    fs.writeFileSync(path.join(folderFixture,'broken.test.cjs'),'require("node:assert").strictEqual(1+1,3)');
    await electronApp.evaluate(({dialog})=>{
      const original=dialog.showMessageBox;
      dialog.showMessageBox=async(window,options)=>{
        if(options.title!=='Run project command?')return original.call(dialog,window,options);
        dialog.showMessageBox=original;
        return {response:options.detail.includes('node --test broken.test.cjs')?1:0,checkboxChecked:false};
      };
    });
    await command('/run node --test broken.test.cjs');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="approve-step"]');
    const testRepair=page.locator('#messages [data-test-id]');
    await testRepair.waitFor({timeout:12000});
    const testId=await testRepair.getAttribute('data-test-id');
    assert.match(testId,/^[a-f0-9-]{36}$/);
    let testRepairRequest;
    await page.route(streamUrl,route=>{
      testRepairRequest=route.request().postDataJSON();
      return route.fulfill({contentType:'text/event-stream',body:[
        {type:'meta',title:'Retest',userMessage:{role:'user',content:testRepairRequest.message}},
        {type:'done',message:{role:'assistant',content:'Test case received.'}}
      ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')});
    },{times:1});
    await page.locator('#prompt').fill('Leave this unsent');
    await testRepair.click();
    await waitFor(()=>document.querySelector('#messages').textContent.includes('Test case received.'));
    assert.equal(testRepairRequest.testId,testId);
    assert.equal(testRepairRequest.folderId,repairRequest.folderId);
    assert.equal(testRepairRequest.previewId,undefined);
    assert.match(testRepairRequest.message,/^\/work Fix and retest/);
    assert.equal(await page.locator('#prompt').inputValue(),'Leave this unsent');
    await clickAction('#composer .choice-folder');
    await clickAction('[data-action="detach-folder"]');
    await clickAction('[data-action="close-folder"]');
    const savedSearchId=crypto.randomUUID();
    await page.route(streamUrl, route => route.fulfill({
      contentType: 'text/event-stream',
      body: [
        { type: 'meta', title: 'Fixture', userMessage: { role: 'user', content: 'Sample' } },
        { type: 'done', message: { id:savedSearchId,lookup:{query:'Sample'},role: 'assistant', content: 'Example [1]', model: 'fixture.gguf',
          sources: [{ title: 'Example', url: 'https://station.example/now' }] } }
      ].map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')
    }));
    await page.locator('#prompt').fill('Sample');
    await clickAction('#send-button');
    assert.equal(await page.locator('#messages .web-sources a').getAttribute('href'), 'https://station.example/now');
    assert.equal(await page.locator('[data-action="download-research"]').count(),0);
    await page.unroute(streamUrl);
    const researchPosts=[];
    const savedReport={role:'assistant',content:'From the page [1]',model:'fixture.gguf',id:crypto.randomUUID(),
      lookup:{query:'Sample',modelId:'fixture'},sources:[{title:'Site <b>report</b>',url:'https://station.example/article',
        readAt:new Date().toISOString(),quotes:['The <i>visible</i> result.']}]};
    // The stream is simulated here, so seed its saved reply for the real
    // download routes, which accept only a message already in this chat.
    const reportChatFile=path.join(dataDir,'chats',searchChat.id+'.json');
    const reportChat=JSON.parse(fs.readFileSync(reportChatFile,'utf8'));
    reportChat.messages.push(savedReport);
    fs.writeFileSync(reportChatFile,JSON.stringify(reportChat));
    await page.route(streamUrl,route=>{
      const post=route.request().postDataJSON();
      researchPosts.push(post);
      return route.fulfill({contentType:'text/event-stream',body:[
        {type:'meta',title:'Research',userMessage:{role:'user',content:post.message}},
        {type:'progress',text:'Comparing the pages…'},
        {type:'done',message:savedReport}
      ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')});
    });
    await page.locator('#prompt').fill('My unsent draft');
    await page.locator('#file-input').setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('Keep private')});
    await clickAction('[data-action="read-sources"]');
    await page.locator('#messages .source-passages summary').click();
    assert.equal(researchPosts[0].message,'/research');
    assert.equal(researchPosts[0].sourceMessageId,savedSearchId);
    assert.deepEqual(researchPosts[0].files,[]);
    assert.equal(await page.locator('#messages .source-passages blockquote').textContent(),'The <i>visible</i> result.');
    for(const format of ['pdf','docx']){
      await clickAction('[data-action="download-research"][data-format="'+format+'"]');
      const reportPath=path.join(downloadsDir,'Jarvis-research.'+format);
      await waitForFile(reportPath);
      assert.ok(fs.statSync(reportPath).size>1000);
    }
    assert.equal(researchPosts.length,1);
    assert.equal(await page.locator('#prompt').inputValue(),'My unsent draft');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    assert.equal(await page.locator('#messages .source-passages b, #messages .source-passages i').count(),0);
    assert.equal(await page.locator('#messages .assistant:last-child .message-content a').getAttribute('href'),'https://station.example/article');
    assert.equal(await page.locator('#prompt').inputValue(),'My unsent draft');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    await command('/research New question');
    await waitFor(()=>document.querySelectorAll('#messages .source-passages').length===2);
    assert.equal(researchPosts[1].message,'/research New question');
    assert.deepEqual(researchPosts[1].files,[]);
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    const questionBox=page.locator('#messages .source-question').last();
    await questionBox.locator('summary').click();
    assert.equal(await questionBox.locator('select').inputValue(),'saved');
    await questionBox.locator('textarea').fill('What is the reported result?');
    await questionBox.locator('input').uncheck();
    assert.ok(await questionBox.locator('button').isDisabled());
    await questionBox.locator('input').check();
    await questionBox.locator('button').click();
    await waitFor(()=>document.querySelectorAll('#messages .source-passages').length===3);
    assert.deepEqual(researchPosts[2].sourceQuery,{question:'What is the reported result?',mode:'saved',numbers:[1]});
    assert.equal(researchPosts[2].sourceMessageId,savedReport.id);
    assert.deepEqual(researchPosts[2].files,[]);
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    await command('Using source 1, what did it say?');
    await waitFor(()=>document.querySelectorAll('#messages .source-passages').length===4);
    assert.deepEqual(researchPosts[3].sourceQuery,{question:'what did it say?',mode:'saved',numbers:[1]});
    assert.equal(researchPosts[3].sourceMessageId,savedReport.id);
    assert.deepEqual(researchPosts[3].files,[]);
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    await page.unroute(streamUrl);
    await api('/api/chats/' + searchChat.id, 'DELETE');
    await page.reload();
    await waitForAppReady();
    await api('/api/accounts/chatgpt/use', 'POST');
    await page.reload();
    await waitForAppReady();
    await clickAction('.chat-item .chat-open');
    await waitFor(() => document.querySelectorAll('#messages .message.user').length === 5);
    assert.equal(await page.locator('#messages [data-action="clock-reminder"]').count(),1);
    assert.match(await page.locator('#messages .message.assistant').last().innerText(),/25\.769803776 GB/);
    await waitFor(() => document.querySelector('#model-chip-label').textContent === 'ChatGPT');
    await clickAction('.settings-button');
    await clickAction('#tab-providers');
    await clickAction('[data-press="disconnect"][data-id="openai"]');
    await clickAction('#confirm-button');
    await waitFor(() => document.querySelector('#model-chip-label').textContent === 'fake-fast');
    await clickAction('#tab-local');
    await clickAction('[data-action="remove-local-model"]');
    await clickAction('#confirm-button');
    await waitFor(() => !document.querySelector('[data-action="remove-local-model"]'));
    await clickAction('#settings-back');
    assert.equal(fs.existsSync(path.join(modelsDir, 'fixture.gguf')), false);

    // Switch to fake-slow, then stop mid-stream.
    await clickAction('.settings-button[data-action="open-settings"]');
    await waitFor(() => document.getElementById('settings-dialog').open === true);
    await clickAction('#tab-local');
    await waitFor(() => document.querySelector('#settings-model [value="fake-slow"]'));
    await page.locator('#settings-model').selectOption('fake-slow');
    await waitFor(() => document.getElementById('model-chip-label').textContent === 'fake-slow');
    await clickAction('#settings-back');
    await waitFor(() => document.getElementById('settings-dialog').open === false);

    await page.locator('#prompt').fill('SLOW_STREAM now');
    await clickAction('#send-button');
    await waitFor(() => {
      const streaming = document.querySelector('.message.assistant.is-streaming .message-content');
      return !!streaming && streaming.textContent.trim().length > 0 && document.getElementById('send-button').dataset.action === 'stop-message';
    });
    assert.equal(await page.locator('#send-button').getAttribute('aria-label'), 'Stop generating');
    assert.equal(await page.locator('#stop-icon').isVisible(), true);
    assert.equal(await page.locator('#send-icon').isVisible(), false);
    await clickAction('#send-button');
    await waitFor(() => !document.querySelector('.message.assistant.is-streaming') && !!document.querySelector('.message.assistant .stopped-badge'));
    const stoppedMessage = page.locator('.message.assistant').last();
    const stoppedText = (await stoppedMessage.locator('.message-content').innerText()).trim();
    assert.ok(stoppedText.length > 0, 'partial reply should be kept');
    assert.ok(fake.slowFullText.startsWith(stoppedText), 'stopped reply should be a prefix of the full reply');
    assert.ok(stoppedText.length < fake.slowFullText.length, 'stopped reply should not be the complete reply');
    assert.equal(await stoppedMessage.locator('.stopped-badge').textContent(), 'Stopped');
    assert.equal(await stoppedMessage.locator('.stopped-badge').innerText(), 'STOPPED');
    assert.equal(await page.locator('#send-button').getAttribute('data-action'), 'send-message');
    assert.equal(await page.locator('#stop-icon').isVisible(), false);
    assert.equal(await page.locator('#send-icon').isVisible(), true);
    await page.waitForTimeout(500);
    const chatsBeforeReload = (await api('/api/chats')).data.chats;
    assert.equal(chatsBeforeReload.length, 1);
    const persistedChat = (await api('/api/chats/' + chatsBeforeReload[0].id)).data;
    assert.equal(persistedChat.messages.length, 12);
    assert.equal(persistedChat.messages[6].privateTo,'local-command');
    assert.equal(persistedChat.messages[7].privateTo,'local-command');
    assert.equal(persistedChat.messages[7].artifacts[0].clock.zone,'Europe/London');
    assert.equal(persistedChat.messages[8].privateTo,'local-command');
    assert.equal(persistedChat.messages[9].privateTo,'local-command');
    const persistedStopped = persistedChat.messages.at(-1);
    assert.equal(persistedStopped.role, 'assistant');
    assert.equal(persistedStopped.stopped, true);
    assert.ok(persistedStopped.content.trim().length > 0 && persistedStopped.content.trim().length < fake.slowFullText.length);
    assert.equal(persistedChat.messages.at(-2).role, 'user');
    assert.equal(persistedChat.messages.at(-2).content, 'SLOW_STREAM now');

    // Reload the whole app and reopen the chat: history and stopped partial persist.
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await waitForAppReady();
    assert.equal(await page.locator('.chat-item').count(), 1);
    await clickAction('.chat-item .chat-open');
    await waitFor(() => document.querySelectorAll('#messages .message.user').length === 6 && !document.getElementById('messages').hidden);
    assert.equal(await page.locator('#chat-title').innerText(), 'Hello from cloud');
    assert.equal(await page.locator('#messages .message.assistant').count(), 6);
    assert.equal(await page.locator('#messages .stopped-badge').count(), 1);
    assert.equal(await page.locator('#messages .code-block .code-copy').count(), 1);
    assert.ok((await page.locator('#messages .message.assistant').last().innerText()).includes(stoppedText));

    // Chat search with real chats.
    await clickAction('#search-chats-button');
    await waitFor(() => !document.getElementById('chat-search-wrap').hidden);
    const owner=(await api('/api/assistants')).data.assistants[0].id;
    const saved=(await api('/api/assistant-chats','POST',{assistantId:owner})).data;
    await api('/api/assistant-chats/'+saved.id+'/messages','POST',{user:'intro',assistant:'<b>rare-needle</b>'});
    await page.locator('#chat-search').fill('rare-needle');
    await page.locator('#chat-search').press('Enter');
    await waitFor(()=>document.querySelector('#assistant-messages .history-match')?.textContent.includes('rare-needle'));
    assert.equal(await page.locator('.history-excerpt b').count(),0);
    const beforeFind=fake.state.requests.length;
    await page.locator('#file-input').setInputFiles({name:'large.txt',mimeType:'text/plain',buffer:Buffer.from('placeholder\n'.repeat(10000)+'<b>needle-987</b>')});
    await page.locator('#assistant-prompt').fill('/find needle-987');
    await clickAction('#assistant-send-button');
    await waitFor(()=>document.querySelector('#assistant-messages .code-block')?.textContent.includes('Line 10001'));
    assert.match(await page.locator('#assistant-messages .code-block').last().innerText(),/<b>needle-987<\/b>/);
    assert.equal(await page.locator('#assistant-attachments .attachment-chip').count(),0);
    await page.locator('#file-input').setInputFiles({name:'new.txt',mimeType:'text/plain',buffer:Buffer.from('other record')});
    await page.locator('#assistant-prompt').fill('/find other');
    await clickAction('#assistant-send-button');
    await waitFor(()=>document.querySelectorAll('#assistant-messages .code-block').length===2);
    await page.locator('#assistant-prompt').fill('Unsent question');
    await page.locator('#file-input').setInputFiles({name:'hold.txt',mimeType:'text/plain',buffer:Buffer.from('draft only')});
    await page.locator('#assistant-messages [data-action="open-chat-documents"]').first().click();
    const documents=page.locator('#chat-documents');
    assert.equal(await documents.getByLabel('Select large.txt').isChecked(),true);
    assert.equal(await documents.getByLabel('Select new.txt').isChecked(),false);
    await documents.getByLabel('Filter documents').fill('new.txt');
    assert.equal(await documents.getByLabel('Select large.txt').isVisible(),false);
    await documents.getByLabel('Phrase or question').fill('needle-987');
    await documents.locator('[data-mode="find"]').click();
    await waitFor(()=>document.querySelectorAll('#assistant-messages .code-block').length===3);
    assert.match(await page.locator('#assistant-messages .code-block').last().innerText(),/File 1 · large.txt/);
    assert.equal(await page.locator('#assistant-prompt').inputValue(),'Unsent question');
    assert.equal(await page.locator('#assistant-attachments .attachment-name').innerText(),'hold.txt');
    await page.locator('#assistant-attachments .chip-remove').click();
    await page.locator('#assistant-prompt').fill('');
    assert.equal(fake.state.requests.length,beforeFind);
    await api('/api/assistant-chats/'+saved.id,'DELETE');
    await page.locator('#chat-search').fill('GB');
    await page.locator('.history-item .chat-open[data-assistant="false"]').click();
    await waitFor(()=>document.querySelector('#messages .history-match.assistant')?.textContent.includes('25.769803776'));
    await clickAction('.history-nav:not([hidden]) [data-step="-1"]');
    await waitFor(()=>document.querySelector('#messages .history-match.user')?.textContent.includes('24 GiB'));
    await clickAction('.history-nav:not([hidden]) [data-step="1"]');
    await waitFor(()=>document.querySelector('#messages .history-match.assistant')?.textContent.includes('25.769803776'));
    await page.locator('#chat-search').fill('no-such-chat-title');
    await waitFor(() => document.querySelectorAll('.chat-item').length === 0 && !document.getElementById('chats-empty').hidden && document.getElementById('chats-empty').textContent === 'No matching chats');
    await clickAction('#search-chats-button');
    await waitFor(() => document.getElementById('chat-search-wrap').hidden && document.querySelectorAll('.chat-item').length === 1);

    const editQuestion=page.locator('#messages .message.user').filter({hasText:'24 GiB'}).locator('.branch-chat');
    await page.locator('#prompt').fill('Keep this draft');
    await page.locator('#file-input').setInputFiles({name:'parked.txt',mimeType:'text/plain',buffer:Buffer.from('Private')});
    await editQuestion.click();
    await waitFor(()=>document.querySelector('#prompt').value.includes('24 GiB') && document.querySelectorAll('.chat-item').length===2);
    assert.equal(await page.locator('#prompt').inputValue(),'/calc 15% off 200\n24 GiB to GB');
    assert.equal(await page.locator('#messages').getByText('25.769803776',{exact:false}).count(),0);
    assert.match(await page.locator('#chat-title').innerText(),/^Branch/);
    assert.equal(await page.locator('#attachment-list .attachment-chip').count(),0);
    assert.match(await page.locator('.chat-item-title').last().innerText(),/^Draft · Hello from cloud/);
    await page.locator('#prompt').fill('');
    const branchItem=page.locator('.chat-item').filter({hasText:'Branch ·'});
    await branchItem.hover();
    await branchItem.locator('.chat-more').click();
    await clickAction('#chat-menu [data-action="delete-chat"]');
    await clickAction('#confirm-button');
    await waitFor(()=>document.querySelectorAll('.chat-item').length===1);
    await clickAction('.chat-item .chat-open');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('25.769803776'));
    assert.equal(await page.locator('#prompt').inputValue(),'Keep this draft');
    assert.equal(await page.locator('#attachment-list .attachment-name').innerText(),'parked.txt');
    await clickAction('#attachment-list .chip-remove');
    await page.locator('#prompt').fill('');

    // Chat menu: Rename (validation, cancel, X, save).
    await page.locator('.chat-item').hover();
    await clickAction('.chat-item .chat-more[data-action="toggle-chat-menu"]');
    await waitFor(() => !document.getElementById('chat-menu').hidden && document.querySelectorAll('#chat-menu [role="menuitem"]').length === 4);
    assert.deepEqual(await page.locator('#chat-menu [role="menuitem"]').allInnerTexts(), ['Pin to top', 'Export as Markdown', 'Rename', 'Delete']);
    await clickAction('#chat-menu [data-action="rename-chat"]');
    await waitFor(() => document.getElementById('rename-dialog').open === true && document.getElementById('rename-input').value === 'Hello from cloud');
    await clickAction('#rename-dialog .secondary-button[data-action="close-rename-dialog"]');
    await waitFor(() => document.getElementById('rename-dialog').open === false);
    assert.equal(await page.locator('#chat-title').innerText(), 'Hello from cloud');
    await page.locator('.chat-item').hover();
    await clickAction('.chat-item .chat-more[data-action="toggle-chat-menu"]');
    await waitFor(() => !document.getElementById('chat-menu').hidden);
    await clickAction('#chat-menu [data-action="rename-chat"]');
    await waitFor(() => document.getElementById('rename-dialog').open === true);
    await clickAction('#rename-dialog .dialog-head [data-action="close-rename-dialog"]');
    await waitFor(() => document.getElementById('rename-dialog').open === false);
    await page.locator('.chat-item').hover();
    await clickAction('.chat-item .chat-more[data-action="toggle-chat-menu"]');
    await waitFor(() => !document.getElementById('chat-menu').hidden);
    await clickAction('#chat-menu [data-action="rename-chat"]');
    await waitFor(() => document.getElementById('rename-dialog').open === true);
    await page.locator('#rename-input').fill('   ');
    await clickAction('#rename-form button[type="submit"]');
    assert.equal(await page.locator('#rename-status').innerText(), 'Enter a chat title.');
    await page.locator('#rename-input').fill('Renamed research chat');
    await clickAction('#rename-form button[type="submit"]');
    await waitFor(() => document.getElementById('rename-dialog').open === false && document.querySelector('#chat-title').textContent === 'Renamed research chat');
    assert.equal(await page.locator('.chat-item-title').innerText(), 'Renamed research chat');
    assert.equal((await api('/api/chats/' + chatsBeforeReload[0].id)).data.title, 'Renamed research chat');

    // Chat menu: Delete (cancel, then confirm).
    await page.locator('.chat-item').hover();
    await clickAction('.chat-item .chat-more[data-action="toggle-chat-menu"]');
    await waitFor(() => !document.getElementById('chat-menu').hidden);
    await clickAction('#chat-menu [data-action="delete-chat"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === true);
    assert.equal(await page.locator('#confirm-title').innerText(), 'Delete chat?');
    assert.ok((await page.locator('#confirm-message').innerText()).includes('Renamed research chat'));
    await clickAction('#confirm-dialog .secondary-button[data-action="close-confirm"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === false);
    assert.equal(await page.locator('.chat-item').count(), 1);
    await page.locator('.chat-item').hover();
    await clickAction('.chat-item .chat-more[data-action="toggle-chat-menu"]');
    await waitFor(() => !document.getElementById('chat-menu').hidden);
    await clickAction('#chat-menu [data-action="delete-chat"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === true);
    await clickAction('#confirm-button');
    await waitFor(() => document.getElementById('confirm-dialog').open === false && document.querySelectorAll('.chat-item').length === 0);
    assert.equal(await page.locator('#empty-state').isVisible(), true);
    assert.equal(await page.locator('#chat-title').innerText(), 'New chat');
    assert.equal((await api('/api/chats')).data.chats.length, 0);

    // ---------------------------------------------------------------------
    // Exact local-model-down message and persistence
    // ---------------------------------------------------------------------
    await clickAction('[data-action="new-chat"]');
    await waitFor(() => document.querySelectorAll('.chat-item').length === 1);

    await clickAction('.settings-button[data-action="open-settings"]');
    await waitFor(() => document.getElementById('settings-dialog').open === true);
    await clickAction('#tab-local');
    await waitFor(() => !document.getElementById('model-status').textContent.startsWith('Loading'));
    await page.locator('#settings-model').selectOption('');
    await waitFor(() => document.getElementById('model-chip-label').textContent === 'Local model');
    await page.locator('#settings-base-url').fill(deadUrl);
    const addressSaved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.request().postData()?.includes('baseUrl'));
    await page.keyboard.press('Tab');
    await addressSaved;
    await waitFor(() => document.getElementById('model-chip-label').textContent === 'Local model');
    await clickAction('#settings-back');
    await waitFor(() => document.getElementById('settings-dialog').open === false);

    await page.locator('#prompt').fill('Is the local model running?');
    await clickAction('#send-button');
    await waitFor(() => !!document.querySelector('.message-error'), undefined, 12000);
    assert.equal(await page.locator('.message-error').count(), 1);
    assert.equal(await page.locator('.message-error > span:last-child').innerText(), LOCAL_DOWN_MESSAGE);
    assert.equal((await page.locator('.message-error').textContent()).replace(/^!/, ''), LOCAL_DOWN_MESSAGE);
    assert.equal(await page.locator('.message.assistant.is-error').count(), 1);
    assert.equal(await page.locator('#messages .message.user:visible').count(), 1);
    assert.equal(await page.locator('#send-button').getAttribute('data-action'), 'send-message');
    assert.equal(await page.locator('#send-button').isDisabled(), true);
    assert.equal(await page.locator('#chat-title').innerText(), 'Is the local model running?');
    const failedChats = (await api('/api/chats')).data.chats;
    assert.equal(failedChats.length, 1);
    const failedChat = (await api('/api/chats/' + failedChats[0].id)).data;
    assert.equal(failedChat.messages.length, 1, 'the domain error is shown, not saved as an assistant message');
    assert.equal(failedChat.messages[0].role, 'user');
    assert.equal(failedChat.messages[0].content, 'Is the local model running?');

    // ---------------------------------------------------------------------
    // Delete all chats from Settings > Data
    // ---------------------------------------------------------------------
    await clickAction('.settings-button[data-action="open-settings"]');
    await waitFor(() => document.getElementById('settings-dialog').open === true);
    await clickAction('#tab-data');
    await clickAction('[data-action="delete-all-chats"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === true);
    await clickAction('#confirm-dialog .secondary-button[data-action="close-confirm"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === false);
    assert.equal(await page.locator('.chat-item').count(), 1);
    await clickAction('[data-action="delete-all-chats"]');
    await waitFor(() => document.getElementById('confirm-dialog').open === true);
    await clickAction('#confirm-button');
    await waitFor(() => document.getElementById('confirm-dialog').open === false && document.querySelectorAll('.chat-item').length === 0);
    assert.equal(await page.locator('#empty-state').isVisible(), true);
    assert.equal(await page.locator('#chat-title').innerText(), 'New chat');
    assert.equal((await api('/api/chats')).data.chats.length, 0);
    await waitFor(() => document.getElementById('toast').textContent === 'Deleted 1 chat');
    await clickAction('#settings-back');
    await waitFor(() => document.getElementById('settings-dialog').open === false);

    // Use the real desktop bridge and capability. Only the OS directory selection is simulated.
    fs.writeFileSync(path.join(folderFixture,'example.js'),'const value=1;');
    await electronApp.evaluate(({dialog},folder)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});
    },folderFixture);
    await clickAction('#composer .choice-folder');
    await clickAction('[data-action="choose-folder"]');
    await waitFor(()=>document.querySelectorAll('.choice-folder[data-selected]').length===2);
    assert.match(await page.locator('#folder-path').innerText(),/jarvis-code-e2e-/);
    await clickAction('[data-action="close-folder"]');
    await page.locator('#prompt').fill('Replace "value=1" with "value=2" in project file example.js');
    await clickAction('#send-button');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/value=2/);
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=1;');
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').innerText.includes('Updated and verified'));
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=2;');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    await command('/patch\n--- a/example.js\n+++ b/example.js\n@@ -1 +1 @@\n-const value=2;\n\\ No newline at end of file\n+const value=3;\n\\ No newline at end of file');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/@@ -1 \+1 @@/);
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=2;');
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message' &&
      document.querySelectorAll('#messages .assistant.is-done').length>=2);
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=3;');
    await page.locator('#prompt').fill('Preserve this draft');
    await clickAction('#composer .choice-folder');
    await waitFor(()=>!document.querySelector('#folder-changes').hidden);
    assert.match(await page.locator('#folder-diff .added').innerText(),/value=3/);
    assert.equal(await page.locator('#folder-range option').count(),2);
    await page.locator('#folder-range').selectOption({index:1});
    await waitFor(()=>document.querySelector('#folder-diff').textContent.includes('Edit 2 of 2'));
    assert.match(await page.locator('#folder-diff .added').first().innerText(),/value=2/);
    assert.match(await page.locator('#folder-diff .removed').first().innerText(),/value=1/);
    await clickAction('[data-action="preview-patch"]');
    await waitFor(()=>!document.querySelector('[data-action="download-patch"]').hidden);
    const patchPreview=await page.locator('#folder-diff').textContent();
    assert.match(patchPreview,/-const value=1;/);
    assert.match(patchPreview,/\+const value=3;/);
    assert.doesNotMatch(patchPreview,/value=2/);
    assert.equal(await page.locator('[data-action="undo-project-edit"]').isVisible(),false);
    await clickAction('[data-action="download-patch"]');
    const exportedPatch=path.join(downloadsDir,'Jarvis-changes.patch');
    await waitForFile(exportedPatch);
    assert.equal(fs.readFileSync(exportedPatch,'utf8'),patchPreview);
    assert.equal(await page.locator('#prompt').inputValue(),'Preserve this draft');
    await clickAction('[data-action="preview-patch"]');
    await waitFor(()=>document.querySelector('#folder-diff').textContent.includes('Edit 2 of 2'));
    assert.equal(await page.locator('[data-action="download-patch"]').isVisible(),false);
    await clickAction('[data-action="undo-project-edit"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/Undo 2 consecutive edits/);
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=3;');
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').innerText.includes('Undid changes'));
    assert.equal(await page.locator('#prompt').inputValue(),'Preserve this draft');
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=1;');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    const requestsBeforeImport=fake.state.requests.length;
    await clickAction('#composer .choice-folder');
    await page.locator('#patch-import summary').click();
    await page.locator('#patch-file').setInputFiles({name:'bad.patch',mimeType:'text/plain',buffer:Buffer.from('Run project tests')});
    await clickAction('[data-action="import-patch"]');
    // Import reads the bytes asynchronously before reporting a malformed diff.
    await waitFor(()=>document.querySelector('#patch-file').validity.customError);
    assert.match(await page.locator('#patch-file').evaluate(el=>el.validationMessage),/UTF-8 unified diff/);
    await page.locator('#patch-file').setInputFiles(exportedPatch);
    await clickAction('[data-action="import-patch"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/example\.js[\s\S]*value=3/);
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=1;');
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=3;');
    assert.equal(await page.locator('#prompt').inputValue(),'Preserve this draft');
    assert.equal(fake.state.requests.length,requestsBeforeImport);
    // An imported multi-edit patch becomes one new undoable batch.
    await clickAction('#composer .choice-folder');
    await waitFor(()=>!document.querySelector('#folder-changes').hidden);
    assert.equal(await page.locator('#folder-range option').count(),1);
    await clickAction('[data-action="undo-project-edit"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(fs.readFileSync(path.join(folderFixture,'example.js'),'utf8'),'const value=1;');
    assert.equal(await page.locator('#prompt').inputValue(),'Preserve this draft');
    assert.equal(fake.state.requests.length,requestsBeforeImport);
    // Simulate only the model reply. Parse and review the displayed diff
    // through the real project server and verify that declining is final.
    const fence=String.fromCharCode(96).repeat(3);
    const proposal=[fence+'diff','--- /dev/null','+++ b/demo.js','@@ -0,0 +1 @@','+let x=5;',fence].join('\n');
    await page.route('**/api/chat/*/stream',route=>route.fulfill({contentType:'text/event-stream',body:[
      {type:'meta',title:'Suggestion',userMessage:{role:'user',content:'Suggest a change'}},
      {type:'done',message:{role:'assistant',content:proposal}}
    ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')}),{times:1});
    await command('Suggest a change');
    await waitFor(()=>document.querySelector('#messages [data-action="review-patch"]'));
    await page.locator('#prompt').fill('Unsaved while reviewing');
    await clickAction('#messages [data-action="review-patch"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/Create demo.js[\s\S]*let x=5;/);
    assert.ok(!fs.existsSync(path.join(folderFixture,'demo.js')));
    await clickAction('[data-action="deny-step"]');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(await page.locator('#prompt').inputValue(),'Unsaved while reviewing');
    assert.ok(!fs.existsSync(path.join(folderFixture,'demo.js')));
    fs.writeFileSync(path.join(folderFixture,'counter.html'),[
      '<meta name="viewport" content="width=device-width"><title>Counter</title>',
      '<output>Count 0</output><button>Add</button><label><input type="checkbox">Pickup</label>',
      '<script>document.querySelector("button").onclick=()=>document.querySelector("output").textContent="Count 1";</script>'
    ].join(''));
    const callsBeforePreviewTest=fake.state.requests.length;
    fs.writeFileSync(path.join(folderFixture,'many.js'),'// finding\n'.repeat(100)+'// finding final line');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    await command('Find "finding" in project files');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('[data-action="more-project-results"]') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    await page.locator('#prompt').fill('Preserve this draft');
    await page.locator('#file-input').setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('stay in composer')});
    await clickAction('[data-action="more-project-results"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/many\.js:101/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('#messages').textContent.includes('finding final line') &&
      document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(await page.locator('#prompt').inputValue(),'Preserve this draft');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    assert.equal(fake.state.requests.length,callsBeforePreviewTest);
    await clickAction('#composer .choice-folder');
    await page.locator('#preview-path').fill('counter.html');
    await clickAction('#folder-dialog [data-action="preview-project"]:not([data-app])');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/counter.html/);
    assert.match(await page.locator('#approval-notice').innerText(),/offline browser/);
    await clickAction('[data-action="approve-step"]');
    const screen=page.locator('#messages .project-preview[data-view="desktop"]');
    await screen.locator('img').waitFor({timeout:40000});
    await screen.locator('[data-step="check Pickup"]').click();
    await screen.locator('[data-step="expect-checked Pickup"]').click();
    await screen.locator('[data-step="click Add"]').click();
    await screen.locator('[data-step="expect "]').click();
    await screen.locator('textarea').pressSequentially('Count 1');
    assert.equal(await screen.locator('textarea').inputValue(),'check Pickup\nexpect-checked Pickup\nclick Add\nexpect Count 1');
    await screen.locator('[data-action="preview-project"][data-view="mobile"]').click();
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/click Add\nexpect Count 1/);
    await clickAction('[data-action="approve-step"]');
    const phone=page.locator('#messages .project-preview[data-view="mobile"]');
    await phone.locator('img').waitFor({timeout:40000});
    assert.match(await phone.locator('.preview-results').textContent(),/✓ expect-checked Pickup/);
    assert.ok(await phone.locator('[data-step="uncheck Pickup"]').isVisible());
    assert.match(await phone.locator('.preview-results').textContent(),/✓ expect Count 1/);
    await phone.locator('img').scrollIntoViewIfNeeded();
    await waitFor(()=>document.querySelector('.project-preview[data-view="mobile"] img')?.naturalWidth===390);
    assert.equal(await page.locator('#prompt').inputValue(),'Preserve this draft');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    await page.locator('#composer [data-action="remove-attachment"]').click();
    assert.equal(fake.state.requests.length,callsBeforePreviewTest);
    fs.writeFileSync(path.join(folderFixture,'check.cjs'),'console.log("<b>started</b>");setTimeout(()=>console.log("finished"),1200)');
    await electronApp.evaluate(({dialog},folder)=>{
      const original=dialog.showMessageBox;
      dialog.showMessageBox=async(window,options)=>{
        if (options.title!=='Run project command?') return original.call(dialog,window,options);
        dialog.showMessageBox=original;
        const match=options.detail.includes(folder) && options.detail.includes('node check.cjs') &&
          !options.checkboxLabel && options.defaultId===0;
        return {response:match?1:0,checkboxChecked:false};
      };
    },folderFixture);
    const callsBeforeRun=fake.state.requests.length;
    await command('/run node check.cjs');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/node check.cjs/);
    await clickAction('[data-action="approve-step"]');
    await waitFor(()=>document.querySelector('.is-streaming .project-terminal code')?.textContent.includes('started'));
    await waitFor(()=>document.querySelector('.is-done .project-terminal .terminal-status')?.textContent.includes('exit code 0'));
    const terminal=page.locator('#messages .project-terminal');
    assert.equal(await terminal.locator('code').textContent(),'<b>started</b>\nfinished\n');
    assert.equal(await terminal.locator('b').count(),0);
    assert.equal(fake.state.requests.length,callsBeforeRun);
    await terminal.locator(':scope > summary').click();
    const findOutput=terminal.getByRole('searchbox',{name:'Find in command output'});
    await findOutput.fill('<B>');
    assert.equal(await terminal.locator('mark').textContent(),'<b>');
    await findOutput.fill('.*');
    assert.equal(await terminal.locator('[role=status]').innerText(),'No matches');
    await findOutput.fill('ED');
    assert.equal(await terminal.locator('[role=status]').innerText(),'1 / 2');
    await findOutput.press('Enter');
    assert.equal(await terminal.locator('[role=status]').innerText(),'2 / 2');
    await terminal.getByRole('button',{name:'Previous output match'}).click();
    assert.equal(await terminal.locator('[role=status]').innerText(),'1 / 2');
    await terminal.getByRole('button',{name:'Next output match'}).click();
    assert.equal(await terminal.locator('[role=status]').innerText(),'2 / 2');
    assert.equal(await terminal.locator('code').textContent(),'<b>started</b>\nfinished\n');
    assert.equal(await terminal.locator('b').count(),0);
    await clickAction('#messages .project-terminal .code-copy');
    assert.equal(await terminal.locator('.code-copy').innerText(),'Copied');
    fs.writeFileSync(path.join(folderFixture,'test server.cjs'),[
      'const {WebSocketServer}=require('+JSON.stringify(createRequire(import.meta.url).resolve('ws'))+');',
      'const server=require("node:http").createServer((req,res)=>{',
      'if(req.url==="/save" && req.method==="POST"){res.writeHead(201);res.end("Saved");return}',
      'res.writeHead(200,{"Content-Type":"text/html"});',
      'res.end(\'<meta name="viewport" content="width=device-width"><button disabled>Save</button><output></output>\'+',
      '\'<script>const ws=new WebSocket("/live"),button=document.querySelector("button");ws.onopen=()=>button.disabled=false;\'+',
      '\'button.onclick=async()=>{const r=await fetch("/save",{method:"POST"});ws.send("saved");document.querySelector("output").textContent=await r.text()}</script>\');',
      '}).listen(process.argv[2],process.env.HOST);',
      'new WebSocketServer({server}).on("connection",ws=>ws.on("message",()=>ws.send("ok")));'
    ].join(''));
    await electronApp.evaluate(({dialog},folder)=>{
      const original=dialog.showMessageBox;
      let prompts=0;
      dialog.showMessageBox=async(window,options)=>{
        if(options.title!=='Test project app?') return original.call(dialog,window,options);
        if(++prompts===2)dialog.showMessageBox=original;
        const ok=options.detail.includes(folder) && options.detail.includes('test server.cjs') &&
          options.detail.includes('{port}') && options.detail.includes('/edit') && options.defaultId===0 &&
          (prompts===1 || options.detail.includes('response POST /save 201'));
        return {response:ok?1:0,checkboxChecked:false};
      };
    },folderFixture);
    await page.locator('#prompt').fill('Hold this draft');
    await clickAction('#composer .choice-folder');
    await page.locator('#folder-dialog .app-test-options summary').click();
    await page.locator('#app-command').fill('node "test server.cjs" {port}');
    await page.locator('#app-path').fill('/edit');
    await clickAction('#folder-dialog [data-app="true"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-notice').innerText(),/Form submissions can change records/);
    await clickAction('[data-action="approve-step"]');
    const appPreview=page.locator('#messages .project-preview[data-command][data-view="desktop"]');
    await appPreview.waitFor({timeout:50000});
    assert.match(await appPreview.locator('.app-responses').textContent(),/200 · GET \/edit/);
    await appPreview.locator('.app-responses summary').click();
    await appPreview.locator('[data-step="response GET /edit 200"]').click();
    assert.equal(await appPreview.locator('textarea').inputValue(),'response GET /edit 200');
    await appPreview.locator('.app-sockets summary').click();
    await appPreview.locator('[data-step="socket open /live"]').click();
    const script=await appPreview.locator('textarea').inputValue();
    assert.equal(script,'response GET /edit 200\nsocket open /live');
    await appPreview.locator('textarea').fill(script+'\nclick Save\nresponse POST /save 201\nsocket sent /live saved\nsocket received /live ok\nexpect Saved');
    await appPreview.locator('[data-view="mobile"]').click();
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/response POST \/save 201/);
    await clickAction('[data-action="approve-step"]');
    const appPhone=page.locator('#messages .project-preview[data-command][data-view="mobile"]');
    await appPhone.waitFor({timeout:50000});
    assert.match(await appPhone.locator('.preview-results').textContent(),/✓ expect Saved/);
    assert.match(await appPhone.locator('.app-responses').textContent(),/✓ 201 · POST \/save/);
    assert.match(await appPhone.locator('.app-sockets').textContent(),/✓ #1 · received \/live · text · 2 B/);
    assert.match(await page.locator('#messages .project-terminal .terminal-status').last().textContent(),/Server stopped/);
    assert.equal(await page.locator('#prompt').inputValue(),'Hold this draft');
    assert.equal(fake.state.requests.length,callsBeforeRun);
    await page.locator('#prompt').fill('/folder');
    await clickAction('#send-button');
    await waitFor(()=>document.querySelector('#folder-dialog').open);
    assert.equal(await page.locator('#folder-changes').isVisible(),false);
    await clickAction('[data-action="detach-folder"]');
    await waitFor(()=>!document.querySelector('.choice-folder[data-selected]'));
    await clickAction('[data-action="close-folder"]');

    const beforeCopy=fake.state.requests.length;
    await page.locator('#prompt').fill('Keep my unsent note');
    await page.locator('#file-input').setInputFiles({name:'Minutes.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer:await renderFile('Minutes.docx','# Minutes\nMeeting Monday')});
    await page.locator('#composer .office-copy summary').click();
    const editor=page.locator('#composer .office-fields');
    await editor.locator('[name=find]').fill('Monday');
    await editor.locator('[name=replacement]').fill('Friday');
    await editor.locator('[name=output]').fill('UpdatedMinutes.docx');
    await clickAction('#composer [data-action="edit-attachment"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/Friday/);
    await clickAction('[data-action="deny-step"]');
    await waitFor(()=>document.querySelector('#send-button').dataset.action==='send-message');
    assert.equal(await editor.locator('[name=find]').inputValue(),'Monday');
    await clickAction('#composer [data-action="edit-attachment"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    await clickAction('[data-action="approve-step"]');
    await page.locator('#messages a[download="UpdatedMinutes.docx"]').waitFor();
    assert.match(await readOfficeText('UpdatedMinutes.docx',fs.readFileSync(path.join(dataDir,'workspace','UpdatedMinutes.docx'))),/Meeting Friday/);
    await clickAction('#messages [data-action="reuse-file"][data-name="UpdatedMinutes.docx"]');
    await waitFor(()=>document.querySelector('#composer .attachment-name')?.textContent==='UpdatedMinutes.docx');
    await page.locator('#composer .chip-remove').click();
    assert.equal(await page.locator('#prompt').inputValue(),'Keep my unsent note');
    assert.equal(await page.locator('#composer .attachment-name').count(),0);
    assert.equal(fake.state.requests.length,beforeCopy);

    await page.locator('#file-input').setInputFiles({name:'Receipts.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer:await renderFile('Receipts.xlsx','Region\tAmount\nWest\t120')});
    await page.locator('#composer .office-copy summary').click();
    await editor.locator('[name=changes]').fill('B2 = 135\nA3 = East\nB3 = 77');
    await editor.locator('[name=output]').fill('UpdatedSales.xlsx');
    await clickAction('#composer [data-action="edit-attachment"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/B3 = 77/);
    await clickAction('[data-action="approve-step"]');
    await page.locator('#messages a[download="UpdatedSales.xlsx"]').waitFor();
    assert.match(await readOfficeText('UpdatedSales.xlsx',fs.readFileSync(path.join(dataDir,'workspace','UpdatedSales.xlsx'))),/West\t135\nEast\t77/);
    assert.equal(await page.locator('#prompt').inputValue(),'Keep my unsent note');
    assert.equal(await page.locator('#composer .attachment-name').count(),0);
    assert.equal(fake.state.requests.length,beforeCopy);

    await page.locator('#file-input').setInputFiles([
      {name:'Left.pdf',mimeType:'application/pdf',buffer:await renderFile('Left.pdf','Front page')},
      {name:'Right.pdf',mimeType:'application/pdf',buffer:await renderFile('Right.pdf','Back page')}
    ]);
    await page.locator('#composer .office-copy summary').click();
    const pdfRows=editor.locator('.pdf-selection');
    await pdfRows.first().locator('[name=pages]').fill('1,1');
    await pdfRows.last().locator('select').selectOption('180');
    await pdfRows.last().locator('[data-direction=up]').click();
    assert.equal(await pdfRows.first().locator('.pdf-source').innerText(),'Right.pdf');
    await editor.locator('[name=output]').fill('Reordered.pdf');
    await clickAction('#composer [data-action="edit-attachment"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/2: all @180/);
    await clickAction('[data-action="approve-step"]');
    await page.locator('#messages a[download="Reordered.pdf"]').waitFor();
    assert.match(await readOfficeText('Reordered.pdf',fs.readFileSync(path.join(dataDir,'workspace','Reordered.pdf'))),/Back page\s+Front page\s+Front page/);
    assert.equal(await page.locator('#prompt').inputValue(),'Keep my unsent note');
    assert.equal(await page.locator('#composer .attachment-name').count(),0);
    assert.equal(fake.state.requests.length,beforeCopy);

    // A local report and its follow-up use the real server and both downloads.
    const callsBeforeReport=fake.state.requests.length;
    const dataRows=['North,12','West,25','North,4','South,-7','East,0','Central,6','<b>label</b>,10','AB,','CD,3','Last,9'];
    await page.locator('#file-input').setInputFiles([
      {name:'sales.csv',mimeType:'text/csv',buffer:Buffer.from(['Region,Sales',...dataRows].join('\n'))},
      {name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('Keep with my draft')}
    ]);
    await page.locator('#prompt').fill('Keep my draft');
    await clickAction('#composer [data-action="analyze-attachment"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-notice').innerText(),/No model/);
    await clickAction('[data-action="approve-step"]');
    const cards=page.locator('#messages .analysis-card');
    await cards.first().waitFor();
    assert.equal(await page.locator('#prompt').inputValue(),'Keep my draft');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    await clickAction('#composer [data-action="remove-attachment"]');
    assert.match(await cards.first().innerText(),/Distinct/);
    await command('/analyze sum Sales by Region');
    await clickAction('[data-action="approve-step"]');
    const card=cards.nth(1);
    await card.waitFor();
    assert.equal(await card.locator('tbody tr').count(),8);
    assert.equal(await card.locator('tbody tr').first().locator('td').innerText(),'16');
    assert.equal(await card.locator('tbody b').count(),0);
    assert.ok(await card.locator('canvas').isVisible());
    await card.locator('[aria-label="Chart type"]').selectOption('line');
    await card.locator('[data-action="save-chart"]').click();
    const chart=path.join(downloadsDir,'Jarvis chart.png');
    await waitForFile(chart);
    assert.equal(fs.readFileSync(chart).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    await card.locator('[aria-label="Result rows"]').selectOption('8');
    assert.equal(await card.locator('tbody tr').count(),1);
    assert.match(await card.locator('tbody').innerText(),/Last/);
    await card.locator('[aria-label="Chart type"]').selectOption('none');
    assert.ok(await card.locator('canvas').isHidden());
    await card.locator('[data-action="export-analysis"]').click();
    const excel=path.join(downloadsDir,'Jarvis analysis.xlsx');
    await waitForFile(excel);
    const {documentText}=await import('../server/documents.js');
    const sheet=await documentText('report.xlsx',fs.readFileSync(excel));
    assert.match(sheet,/North\t16/);
    assert.match(sheet,/Last\t9/);
    await page.locator('#prompt').fill('Keep my join draft');
    await page.locator('#file-input').setInputFiles([
      {name:'orders.csv',mimeType:'text/csv',buffer:Buffer.from('Order,Customer,Amount\nA,001,15\nB,002,17\nC,001,20\nD,003,9')},
      {name:'customers.tsv',mimeType:'text/tab-separated-values',buffer:Buffer.from('ID\tRegion\n001\tNorth\n002\tWest')},
      {name:'personal.txt',mimeType:'text/plain',buffer:Buffer.from('stay in draft')}
    ]);
    await clickAction('#composer [data-action="join-tables"]');
    await page.locator('#join-left-key').waitFor();
    assert.equal(await page.locator('[data-action="run-join"]').isDisabled(),true);
    await page.locator('#join-left-key').selectOption('Customer');
    await page.locator('#join-right-key').selectOption('ID');
    await page.locator('#join-operation').selectOption('sum');
    assert.equal(await page.locator('[data-action="run-join"]').isDisabled(),true);
    await page.locator('#join-column').selectOption('1.Amount');
    await page.locator('#join-group').selectOption('2.Region');
    await clickAction('[data-action="run-join"]');
    await waitFor(()=>document.querySelector('#approval-dialog').open);
    assert.match(await page.locator('#approval-args').innerText(),/1\.Customer = 2\.ID/);
    await clickAction('[data-action="approve-step"]');
    const joined=cards.filter({hasText:'3 of 4 left rows matched'});
    await joined.waitFor();
    assert.deepEqual(await joined.locator('tbody tr').first().locator('th,td').allTextContents(),['North','35']);
    assert.equal(await page.locator('#prompt').inputValue(),'Keep my join draft');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'personal.txt');
    await clickAction('#composer [data-action="remove-attachment"]');
    await command('/analyze unmatched join 1 and 2 on Customer = ID');
    await clickAction('[data-action="approve-step"]');
    const unmatched=cards.filter({hasText:'Joined rows'});
    await unmatched.waitFor();
    assert.equal(await unmatched.locator('tbody tr').count(),1);
    assert.match(await unmatched.locator('tbody').innerText(),/003/);
    await unmatched.locator('[data-action="export-analysis"]').click();
    const unfile=path.join(downloadsDir,'Jarvis analysis (1).xlsx');
    await waitForFile(unfile);
    assert.match(await documentText('missing.xlsx',fs.readFileSync(unfile)),/Left only\tD\t003\t9/);
    assert.equal(fake.state.requests.length,callsBeforeReport);

    // Check the browser card using a synthetic view and existing stream UI.
    const browseRoute='**/api/chat/*/stream',previewRoute='**/api/browser/*';
    const actionsSent=[];
    const sampleImage=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');
      return canvas.toDataURL('image/jpeg');
    });
    await page.route(previewRoute,route=>route.fulfill({json:{
      active:actionsSent.at(-1)?.message!=='/browse close',expiresAt:Date.now()+600000,
      url:'https://example.invalid/',title:'Catalog <script>',text:'<b>Visible words</b>',position:0,canDown:true,
      tabs:[{id:1,host:'example.invalid',title:'Catalog <script>',active:true},{id:2,host:'example.invalid',title:'Compare',active:false}],
      image:sampleImage,controls:[
        {number:1,editable:true,label:'Quantity',type:'text',box:[0.1,0.2,0.2,0.1]},
        {number:2,label:'Fruit',type:'select-one',options:['Apple','Pear'],selected:'Pear'},
        {number:3,label:'Show',type:'button',box:[0.4,0.2,0.2,0.1]},
        {number:4,label:'Compare',type:'link',href:'https://compare.invalid/'},
        {number:5,label:'Pickup',type:'checkbox',state:actionsSent.at(-1)?.message==='/browse check 5'?'true':'false'}
      ]
    }}));
    await page.route(browseRoute,route=>{
      const request=route.request().postDataJSON();
      actionsSent.push(request);
      const artifacts=request.message==='/browse close'?[]:[{browser:{id:'view-'+actionsSent.length,host:'example.invalid'}}];
      return route.fulfill({contentType:'text/event-stream',body:[
        {type:'meta',title:'Browser fixture',userMessage:{role:'user',content:request.message}},
        {type:'done',message:{role:'assistant',content:'Browser fixture',artifacts}}
      ].map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')});
    });
    await command('/browse https://example.invalid/');
    const current=page.locator('#messages .browse-card');
    await current.locator('.browse-image').waitFor();
    assert.equal(await current.locator('script,b').count(),0);
    await page.locator('#prompt').fill('Unsent draft');
    await page.locator('#file-input').setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('draft')});
    async function browseStep(command,expected,preview=false) {
      const version=actionsSent.length;
      await current.locator((preview?'.browse-hit':':not(.browse-hit)')+'[data-command="'+command+'"]').click();
      if (command==='close') await waitFor(()=>document.querySelector('.browse-card')?.innerText.includes('Page closed'));
      else await page.locator('.browse-card[data-page="view-'+(version+1)+'"] .browse-image').waitFor();
      assert.equal(actionsSent.at(-1).message,'/browse '+expected);
      assert.equal(actionsSent.at(-1).pageId,'view-'+version);
      assert.deepEqual(actionsSent.at(-1).files,[]);
    }
    await current.locator('.browse-hit[data-command="focus 1"]').click();
    assert.ok(await current.locator('input[aria-label="Quantity"]').evaluate(input=>input===document.activeElement));
    await current.locator('input[aria-label="Quantity"]').fill('87');
    await browseStep('fill 1','fill 1 87');
    await browseStep('clear 1','clear 1');
    await browseStep('check 5','check 5');
    await browseStep('uncheck 5','uncheck 5');
    assert.equal(await current.locator('[aria-label="Fruit"]').inputValue(),'Pear');
    await current.locator('[aria-label="Fruit"]').selectOption('Pear');
    await browseStep('select 2','select 2 Pear');
    await browseStep('click 3','click 3',true);
    await browseStep('click 3','click 3');
    assert.ok(await current.locator('[data-command="tab 1"]').isDisabled());
    assert.equal(await current.locator('[data-command="tab 2"]').innerText(),'2 · Compare');
    await browseStep('new 4','new 4');
    await current.locator('[aria-label="New tab address"]').fill('https://compare.invalid/test');
    await browseStep('new','new https://compare.invalid/test');
    await browseStep('tab 2','tab 2');
    await browseStep('close tab','close tab');
    await current.locator('[aria-label="Find on page"]').fill('price');
    await browseStep('find','find price');
    await current.locator('[aria-label="Find on page"]').fill('Calculation finished');
    await browseStep('wait','wait Calculation finished');
    await browseStep('down','down');
    await browseStep('close','close');
    assert.equal(await page.locator('#prompt').inputValue(),'Unsent draft');
    assert.equal(await page.locator('#composer .attachment-name').innerText(),'draft.txt');
    await page.unroute(browseRoute);
    await page.unroute(previewRoute);

    // Keyboard tab navigation inside Settings (ArrowRight/ArrowLeft) is wired too.
    await clickAction('.settings-button[data-action="open-settings"]');
    await waitFor(() => document.getElementById('settings-dialog').open === true);
    await clickAction('#tab-general');
    await page.keyboard.press('ArrowRight');
    await waitFor(() => document.getElementById('settings-page').getAttribute('aria-labelledby') === 'tab-appearance' && document.activeElement?.id === 'tab-appearance');
    await page.keyboard.press('ArrowLeft');
    await waitFor(() => document.getElementById('settings-page').getAttribute('aria-labelledby') === 'tab-general' && document.activeElement?.id === 'tab-general');
    await page.keyboard.press('Escape');
    await waitFor(() => document.getElementById('settings-dialog').open === false);

    // Persisted data files should be clean JSON without temp leftovers.
    const dataFiles = fs.readdirSync(dataDir);
    assert.equal(dataFiles.some((file) => file.endsWith('.tmp')), false, 'atomic writes should not leave temp files');
    for (const file of ['settings.json', 'plugins-state.json', 'projects.json', 'cloud-models.json', 'secrets.json']) {
      assert.equal(dataFiles.includes(file), true, 'missing data file ' + file);
      JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
    }
    assert.equal(fs.existsSync(path.join(dataDir, 'chats')), true);

    const invalidModelLog='error: Failed to load resource: the server responded with a status of 400 (Bad Request) at '+
      new URL('/api/local-models/'+activeFile.id+'/use',page.url()).href;
    assert.deepEqual(consoleProblems, [invalidModelLog,conflictLog,conflictLog],
      'only the invalid model, rejected download and attachment should produce console errors');
  } finally {
    t.signal.removeEventListener('abort', onCancel);
    if (electronApp) {
      await electronApp.close().catch(() => {});
    }
    await fake.close().catch(() => {});
    try {
      fs.rmSync(folderFixture,{recursive:true,force:true,maxRetries:5,retryDelay:150});
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // Temp cleanup is best effort.
    }
  }
});
