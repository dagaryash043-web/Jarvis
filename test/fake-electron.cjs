'use strict';

// Runs the real main.cjs and server without Electron, so the wiring and the
// checks on every request from the page can be tested without a window. The
// parent process plays Windows and the owner through messages.
const Module = require('node:module');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const handlers = new Map(), sent = [], notes = [], blockers = [];
const status = { focused: true, picked: null };
let window = null, answer = 0;

class Contents extends EventEmitter {
  mainFrame = { url: '' };
  loading = true;
  getURL() { return this.mainFrame.url; }
  isLoading() { return this.loading; }
  send(channel, value) { sent.push({ channel, value }); }
  setWindowOpenHandler() {}
}
class BrowserWindow extends EventEmitter {
  webContents = new Contents();
  shown = false;
  constructor() { super(); window = this; }
  isDestroyed() { return false; }
  isVisible() { return this.shown; }
  isFocused() { return this.shown && status.focused; }
  isMinimized() { return false; }
  show() { this.shown = true; }
  hide() { this.shown = false; this.emit('hide'); }
  focus() { status.focused = true; }
  async loadURL(url) {
    const { webContents } = this;
    webContents.emit('did-start-navigation', {}, url, false, true);
    webContents.mainFrame.url = url;
    setImmediate(() => { webContents.loading = false; webContents.emit('did-finish-load'); this.emit('ready-to-show'); });
  }
}
class Notification extends EventEmitter {
  static isSupported() { return true; }
  constructor({ title, body }) { super(); Object.assign(this, { title, body }); }
  show() { notes.push(this); }
}
const app = Object.assign(new EventEmitter(), {
  isPackaged: false, setAppUserModelId() {}, requestSingleInstanceLock: () => true, exit() {}, quit() {},
  whenReady: async () => {}, getPath: () => process.env.JARVIS_DATA_DIR, getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings() {}
});
const session = Object.assign(new EventEmitter(), { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} });
const electron = {
  app, BrowserWindow, Notification, session: { defaultSession: session },
  Menu: { setApplicationMenu() {}, buildFromTemplate: items => items }, Tray: class extends EventEmitter { setToolTip() {} },
  nativeImage: { createFromPath: () => ({ resize: () => 'icon' }) }, clipboard: { writeText() {} }, shell: { openExternal: async () => {} },
  safeStorage: { isEncryptionAvailable: () => false },
  ipcMain: { handle: (channel, run) => handlers.set(channel, run) },
  powerSaveBlocker: { start: kind => blockers.push({ kind, on: true }) - 1, stop: id => { blockers[id].on = false; } },
  dialog: {
    showErrorBox: (title, text) => process.send({ failed: title + ': ' + text }),
    showOpenDialog: async () => ({ canceled: !status.picked, filePaths: status.picked ? [status.picked] : [] }),
    showMessageBox: async () => ({ response: answer })
  }
};
const load = Module._load;
Module._load = (name, ...rest) => name === 'electron' ? electron : /side-browser\.cjs$/.test(name) ? () => ({ close() {}, action() {} }) : load(name, ...rest);

const actions = {
  // `as` stands for who asks: the page itself, a frame in it or another site.
  async invoke({ channel, args, as }) {
    const { webContents: sender } = window;
    const senderFrame = as === 'frame' ? { url: sender.mainFrame.url } : sender.mainFrame;
    if (as === 'site') sender.mainFrame.url = 'https://example.com/';
    try { return await handlers.get(channel)({ sender: as === 'other' ? new Contents() : sender, senderFrame }, ...args); }
    finally { if (as === 'site') sender.mainFrame.url = status.url; }
  },
  async state() {
    return { sent: sent.splice(0), notes: notes.map(({ title, body }) => ({ title, body })), blockers, shown: window?.shown, url: window?.webContents.mainFrame.url };
  },
  set(values) { Object.assign(status, values); },
  hide() { window.hide(); },
  click(index) { notes[index].emit('click'); },
  async reload() { await window.loadURL(status.url); }
};
process.on('message', async ({ id, action, value }) => {
  try { process.send({ id, value: await actions[action](value || {}) ?? null }); }
  catch (error) { process.send({ id, error: error.message }); }
});
process.on('disconnect', () => process.exit(0));
require(path.join(__dirname, '..', 'main.cjs'));
const wait = setInterval(() => {
  if (!window?.shown) return;
  clearInterval(wait);
  status.url = window.webContents.mainFrame.url;
  process.send({ ready: status.url });
}, 20);
