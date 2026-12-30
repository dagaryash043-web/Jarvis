'use strict';

// Keeps Jarvis working after its window closes. The first close asks, so a
// person who expects "close" to mean "stop" is never surprised.
const IDLE_MS = 10 * 60 * 1000;

module.exports = function createBackground({
  app, Tray, Menu, nativeImage, Notification, dialog, icon, settings, saveSettings, summary, stopWork, models, openWindow,
  silent = false, idleMs = IDLE_MS, checkMs = 60000
}) {
  let window = null, tray = null, timer = null, quitting = false, asking = false, told = false, released = false;
  const visible = () => Boolean(window && !window.isDestroyed() && window.isVisible());
  // Also true for a minimized window or one behind another program.
  const away = () => !visible() || !window.isFocused();
  // Without a reference, a notice can be collected before anybody clicks it.
  const notes = new Set();

  function notify(title, body, onClick = show) {
    if (silent || !Notification.isSupported()) return;
    const note = new Notification({ title, body });
    note.on('click', () => { notes.delete(note); onClick(); });
    note.on('close', () => notes.delete(note));
    notes.add(note);
    if (notes.size > 20) notes.delete(notes.values().next().value);
    note.show();
  }

  function menu() {
    return Menu.buildFromTemplate([
      { label: 'Open Jarvis', click: show },
      { label: summary(), enabled: false },
      { type: 'separator' },
      { label: 'Stop current work', click: () => stopWork() },
      { label: 'Quit Jarvis', click: quit }
    ]);
  }

  function ensureTray() {
    if (tray) return true;
    try {
      tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }));
      tray.setToolTip('Jarvis');
      tray.on('click', show);
      // Build the menu when it opens, so the status line is current.
      tray.on('right-click', () => tray.popUpContextMenu(menu()));
      if (process.platform !== 'win32') tray.setContextMenu(menu());
      return true;
    } catch {
      // Without a tray there would be no way back to a hidden window.
      tray = null;
      return false;
    }
  }

  // A loaded model can hold most of the GPU. Let go when nobody needs it.
  async function checkIdle() {
    if (visible() || settings().releaseGpu === false || released) return;
    if (!models.idle(idleMs)) return;
    await models.unload();
    released = true;
  }

  function hide() {
    if (!ensureTray()) return quit();
    window.hide();
    clearInterval(timer);
    timer = setInterval(() => { checkIdle().catch(() => {}); }, checkMs);
    timer.unref?.();
    if (told) return;
    told = true;
    notify('Jarvis is still running', 'Schedules, phone chats and current work continue. Use the tray icon to open or quit.');
  }

  function show() {
    clearInterval(timer);
    if (!window || window.isDestroyed()) openWindow();
    else {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
    if (released) { released = false; models.reload(); }
  }

  function quit() {
    quitting = true;
    app.quit();
  }

  async function ask() {
    if (asking) return;
    asking = true;
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', title: 'Keep Jarvis running?', message: 'Keep Jarvis running in the background?',
        detail: 'Schedules, phone chats and work in progress only continue while Jarvis runs. You can open or quit it from the tray icon.\n\nJarvis remembers your choice. Change it under Settings > Background.',
        buttons: ['Keep running', 'Quit Jarvis', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true
      });
      if (response === 2) return;
      await saveSettings({ keepRunning: response === 0 ? 'on' : 'off' });
      if (response === 0) hide(); else quit();
    } finally { asking = false; }
  }

  app.on('before-quit', () => { quitting = true; });

  return {
    show, quit, notify, checkIdle, visible, away,
    get quitting() { return quitting; },
    attach(next) {
      window = next;
      // Never hold up a Windows shutdown or sign-out.
      window.on('session-end', () => { quitting = true; });
      window.on('close', event => {
        if (quitting) return;
        const mode = settings().keepRunning || 'ask';
        if (mode === 'off' || (mode === 'ask' && silent)) return;
        event.preventDefault();
        if (mode === 'on') hide(); else ask().catch(() => quit());
      });
    },
    // Started with Windows: no window, no model on the GPU until needed.
    startHidden() {
      if (settings().keepRunning !== 'on' || !ensureTray()) return false;
      told = true;
      released = true;
      timer = setInterval(() => { checkIdle().catch(() => {}); }, checkMs);
      timer.unref?.();
      return true;
    },
    // A message can load the model again while the window stays hidden.
    modelUsed() { released = false; }
  };
};
