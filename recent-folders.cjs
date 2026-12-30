'use strict';

// The last code folders the owner picked, in a file only this program writes.
// The page gets names and paths to show, but can only send back an ID. Opening
// one again goes through the same checks as the folder picker, and the right to
// run commands without asking always has to be given again.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const LIMIT = 8;
const fold = file => process.platform === 'win32' ? file.toLowerCase() : file;
const usable = entry => typeof entry?.id === 'string' && typeof entry.path === 'string' && path.isAbsolute(entry.path);
const GONE = 'This folder is not available. Reconnect its drive or remove it from the list.';

module.exports = function createRecentFolders({ file, attach, settings, waitMs = 1500 }) {
  let saving = Promise.resolve();

  async function load() {
    const saved = await fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
    return { current: saved?.current || null, folders: (Array.isArray(saved?.folders) ? saved.folders : []).filter(usable).slice(0, LIMIT) };
  }

  // One change at a time, so two quick clicks cannot lose an entry.
  function change(edit) {
    const run = saving.then(async () => {
      const list = await load();
      edit(list);
      const draft = file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(draft, JSON.stringify(list, null, 2) + '\n', { mode: 0o600 });
        await fs.rename(draft, file);
      } catch (error) { await fs.rm(draft, { force: true }); throw error; }
    });
    saving = run.catch(() => {});
    return run;
  }

  // The real place of a folder, or null. A sleeping network drive must not hold up the list.
  function find(dir) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs, null); });
    const look = fs.realpath(dir).then(async real => (await fs.stat(real)).isDirectory() ? real : null).catch(() => null);
    return Promise.race([look, late]).finally(() => clearTimeout(timer));
  }

  // The folder is connected either way. A full disk only costs the entry.
  const remember = folder => change(list => {
    const old = list.folders.find(entry => fold(entry.path) === fold(folder.path));
    const entry = { id: old?.id || randomUUID(), path: folder.path };
    list.folders = [entry, ...list.folders.filter(item => item !== old)].slice(0, LIMIT);
    list.current = entry.id;
  }).catch(() => {});

  async function open(id, free = () => true) {
    await saving;
    const entry = (await load()).folders.find(item => item.id === id);
    if (!entry) return { error: 'This folder is no longer in the list. Choose it again.' };
    const real = await find(entry.path);
    if (!real) return { error: GONE };
    // The owner agreed to that place, not to wherever a link leads now.
    if (fold(real) !== fold(entry.path)) return { error: 'This folder now leads to another place. Choose it again.' };
    if (!free()) return null;
    const folder = await attach(entry.path);
    if (!folder.error) await remember(folder);
    return folder;
  }

  return {
    remember, open,
    async list() {
      await saving;
      const { folders } = await load();
      return Promise.all(folders.map(async ({ id, path: place }) => ({ id, name: path.basename(place), path: place, available: await find(place) !== null })));
    },
    remove: id => change(list => {
      list.folders = list.folders.filter(entry => entry.id !== id);
      if (list.current === id) list.current = null;
    }),
    // After "Disconnect" the folder stays in the list, but no longer opens by itself.
    closed: () => change(list => { list.current = null; }).catch(() => {}),
    // At start. Never replaces a folder that the owner picked in the meantime.
    async restore(free) {
      if (settings().reopenFolder !== true) return null;
      await saving;
      const { current } = await load();
      return current && free() ? open(current, free) : null;
    }
  };
};
