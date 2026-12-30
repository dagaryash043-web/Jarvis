// The bridge to the desktop window. Only the desktop app can hide, start at
// sign-in or hold a model on this PC, so a paired browser never shows the page
// Settings > Notifications and background (public/settings/basics.js).
export function createBackground({ state }) {
  const byId = id => document.getElementById(id);
  const desktop = window.jarvisDesktop?.background;

  // Whether Jarvis can start when the owner signs in to Windows, and does.
  const open = async () => desktop ? desktop('read').catch(() => ({})) : {};

  // A click on a notice names a chat, task or schedule. After a start from the tray it
  // can arrive before the page has loaded its chats, so it may have to wait.
  let page = null, waiting = null;
  async function show(target) {
    if (!page) { waiting = target; return; }
    try {
      if (target.kind === 'chat') {
        const { assistant, id } = target;
        const current = assistant ? state.currentAssistantChat : state.currentChat;
        if (state.screen === (assistant ? 'assistants' : 'chat') && current?.id === id) return;
        await (assistant ? page.openAssistantChat(id) : page.openChat(id));
      } else if (target.kind === 'schedule') {
        await page.openSchedules();
        await page.taskAction(target.id, 'history');
      } else {
        await page.openAgent('tasks');
        if (target.kind === 'task') await page.agentTaskView({ dataset: { id: target.id } });
      }
    } catch (error) { page.showToast(error.message, 'error'); }
  }
  function ready(ui) {
    page = ui;
    if (waiting) void show(waiting);
    waiting = null;
  }

  function init() {
    byId('tab-background').hidden = !desktop;
    window.jarvisDesktop?.onOpen?.(target => { void show(target); });
    if (!desktop) return;
  }

  return { init, open, ready, attention: () => { desktop?.('attention').catch(() => {}); } };
}
