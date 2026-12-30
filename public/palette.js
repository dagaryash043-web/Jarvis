import { el, button } from './ui.js';

const ORDER = ['Chats', 'Actions', 'Commands', 'Assistants', 'Models', 'Settings', 'Found in messages'];
const plain = text => String(text || '').toLowerCase().trim();

// Every typed word has to occur. Names that start with the text come first.
export function search(items, query, limit = 8) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items.filter(item => item.first);
  const score = item => {
    const label = plain(item.label).replace(/^\//, ''), all = plain(item.label) + ' ' + plain(item.words) + ' ' + plain(item.group);
    if (!words.every(word => all.includes(word))) return -1;
    return label.startsWith(words.join(' ').replace(/^\//, '')) ? 0 : (' ' + label).includes(' ' + words[0]) ? 1 : label.includes(words[0]) ? 2 : 3;
  };
  const found = items.map(item => ({ item, points: score(item) })).filter(entry => entry.points >= 0).sort((a, b) => a.points - b.points);
  const groups = ORDER.map(group => found.filter(entry => entry.item.group === group).slice(0, limit)).filter(list => list.length);
  return groups.sort((a, b) => a[0].points - b[0].points).flat().map(entry => entry.item);
}

export function createPalette(ui, { commands, toggleSidebar, openProjectDialog }) {
  const { state, els, api, showToast } = ui;
  const query = el('input', { type: 'text', className: 'text-input', id: 'palette-search', attrs: { role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list',
    'aria-autocomplete': 'list', 'aria-label': 'Search chats, commands and settings', placeholder: 'Search chats, commands and settings', autocomplete: 'off', spellcheck: 'false', maxlength: 160 } });
  const list = el('div', { id: 'palette-list', attrs: { role: 'listbox', 'aria-label': 'Results' } });
  const empty = el('p', { className: 'dialog-note', attrs: { role: 'status' } });
  const dialog = el('dialog', { id: 'palette', className: 'dialog', attrs: { 'aria-label': 'Search Jarvis' } }, [
    el('div', { className: 'palette-head' }, [query, button('close-palette', { className: 'icon-button', label: '×', ariaLabel: 'Close search', title: 'Close (Esc)' })]), list, empty]);
  document.body.append(dialog);
  let shown = [], marked = 0, hits = [], timer = 0, request = null, loaded = 0;

  const assistant = () => state.screen === 'assistants';
  const openChat = () => assistant() ? state.currentAssistantChat : state.currentChat;
  const prompt = () => assistant() ? els.assistantPrompt : els.prompt;
  function toChat() {
    if (['chat', 'assistants'].includes(state.screen)) return;
    state.screen = 'chat';
    ui.applyScreen();
    ui.renderCurrentChat();
  }

  function runCommand({ name, usage }) {
    toChat();
    if (usage === '/' + name) return ui.sendCommand(usage);
    // The command needs more text. A draft becomes that text and is not lost.
    const field = prompt();
    field.value = '/' + name + ' ' + field.value.replace(/^\s*\/\w*\s*/, '');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
  }

  const settingsTabs = () => [...document.querySelectorAll('#settings-dialog [role="tab"]')].filter(tab => !tab.hidden);
  function openSettings(tab) {
    const { page, tab: old } = tab?.dataset || {};
    ui.openSettings(page);
    if (old) ui.switchSettingsTab?.(old);
  }

  function collect() {
    const out = [], chat = openChat();
    const add = (group, label, run, more = {}) => out.push({ group, label, run, ...more });
    const pinned = items => [...items.filter(item => item.pinned), ...items.filter(item => !item.pinned)];
    pinned(state.chats).forEach((item, i) => add('Chats', item.title, () => ui.openChat(item.id), { id: item.id, first: i < 6, note: item.pinned ? 'Pinned' : '' }));
    const people = new Map(state.assistants.map(person => [person.id, person.name]));
    for (const item of pinned(state.assistantChats)) add('Chats', item.title, () => ui.openAssistantChat(item.id), { id: item.id, note: people.get(item.assistantId) || 'Assistant chat' });
    const act = (label, run, words = '', keys = '', first = true) => add('Actions', label, run, { words, keys, first });
    act('New chat', () => ui.newChat(), 'start conversation', 'Ctrl N');
    act('New assistant chat', () => ui.newAssistantChat(), 'start conversation', '', false);
    if (chat) {
      act(chat.pinned ? 'Unpin this chat' : 'Pin this chat', () => ui.pinChat(chat.id, assistant()), 'top favourite', '', false);
      act('Export this chat as Markdown', () => ui.exportChat(chat.id, assistant()), 'download save md file');
      act('Rename this chat', () => ui.openRenameDialog(chat.id, assistant()), 'title', '', false);
    }
    act('Choose a model', () => ui.openModelDialog(), 'switch provider', "Ctrl '");
    act('Open code folder', () => ui.openFolder(), 'project source');
    act('Attach files', () => { toChat(); ui.attachFiles(); }, 'upload document picture', '', false);
    act('Saved files', () => { toChat(); return ui.openSavedFiles(); }, 'workspace images', '', false);
    act('New project', () => openProjectDialog(), 'group chats', '', false);
    act('Show or hide the sidebar', () => toggleSidebar(), 'collapse expand', 'Ctrl B', false);
    act('Assistants', () => ui.openAssistants(), 'characters mode', '', false);
    act('Schedules', () => ui.openSchedules(), 'reminders tasks timer', '', false);
    act('Connected apps', () => ui.openConnectedApps(), 'accounts link', '', false);
    act('Plugins and tools', () => ui.openPlugins(), 'enable disable', '', false);
    act('Agent Hub', () => ui.openAgent(), 'memory skills mcp subagents gateways sandbox devices', '', false);
    act('Desktop', () => ui.openDesktop(), 'windows apps control', '', false);
    act('Settings', () => openSettings(), 'options preferences', 'Ctrl ,');
    act('Keyboard shortcuts', showShortcuts, 'keys help', 'Ctrl /');
    for (const command of commands) add('Commands', '/' + command.name, () => runCommand(command), { words: command.name + ' ' + command.description, note: command.description });
    for (const person of state.assistants) add('Assistants', person.name, () => ui.openAssistants(person.id), { words: person.tagline, note: person.tagline });
    const models = [{ type: 'local', name: state.settings?.model || 'Local model' },
      ...(state.settings?.cloudModels || []).map(item => ({ type: 'cloud', id: item.id, name: item.name })),
      ...state.localModels.map(item => ({ type: 'gguf', id: item.id, name: item.title })),
      ...state.accounts.filter(item => item.connected).map(item => ({ type: 'account', id: item.provider, name: item.name })), ...extraModels];
    const seen = new Set();
    for (const { type, id, name } of models) {
      if (seen.has(type + id)) continue;
      seen.add(type + id);
      add('Models', name, () => ui.chooseModelOption(type, id), { words: 'use model ' + (id || ''), note: type === 'cloud' || type === 'account' ? 'Cloud' : 'On this PC' });
    }
    for (const tab of settingsTabs()) add('Settings', tab.textContent.trim(), () => openSettings(tab), { words: 'page options preferences' });
    return out;
  }
  let extraModels = [];

  function render(keep) {
    const typed = query.value;
    const before = keep && shown[marked];
    shown = search(collect(), typed);
    const listed = new Set(shown.map(item => item.id).filter(Boolean));
    if (typed.trim()) shown.push(...hits.filter(item => !listed.has(item.id)));
    const same = before ? shown.findIndex(item => item.group === before.group && item.label === before.label && item.id === before.id) : -1;
    let group = '';
    const rows = [];
    shown.forEach((item, index) => {
      if (item.group !== group) rows.push(el('div', { className: 'palette-group', text: group = item.group, attrs: { role: 'presentation' } }));
      rows.push(button('palette-run', { className: 'menu-item', role: 'option', id: 'palette-row-' + index, dataset: { index }, attrs: { tabindex: '-1' }, children: [
        el('span', { className: 'palette-label', text: item.label }), el('span', { className: 'palette-note', text: item.note || '' }),
        ...(item.keys ? [el('kbd', { text: item.keys })] : [])] }));
    });
    list.replaceChildren(...rows);
    empty.textContent = shown.length ? '' : 'Nothing found. Try another word.';
    empty.hidden = !!shown.length;
    mark(Math.max(0, same));
  }

  function mark(index) {
    list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    marked = shown.length ? (index + shown.length) % shown.length : 0;
    const row = document.getElementById('palette-row-' + marked);
    row?.setAttribute('aria-selected', 'true');
    row?.scrollIntoView({ block: 'nearest' });
    if (row) query.setAttribute('aria-activedescendant', row.id);
    else query.removeAttribute('aria-activedescendant');
  }

  function findMessages() {
    clearTimeout(timer);
    request?.abort();
    hits = [];
    const text = query.value.trim();
    if (text.length < 3) return;
    const { signal } = request = new AbortController();
    timer = setTimeout(async () => {
      const result = await api('/api/history/search', { method: 'POST', body: { query: text }, signal }).catch(() => null);
      if (signal.aborted || !dialog.open || !result) return;
      hits = result.chats.filter(chat => chat.count).slice(0, 8).map(chat => ({ group: 'Found in messages', id: chat.id, label: chat.title, note: chat.excerpt,
        run: () => chat.assistant ? ui.openAssistantChat(chat.id) : ui.openChat(chat.id) }));
      render(true);
    }, 220);
  }

  function open() {
    if (dialog.open || document.querySelector('dialog[open]')) return;
    ui.closeComposerMenu();
    ui.closeChatMenu();
    ui.hideCommands();
    query.value = '';
    hits = [];
    ui.openDialog('palette');
    render();
    query.focus();
    void load();
  }

  // Assistants and models are only read once somebody searches.
  async function load() {
    if (Date.now() - loaded < 60000) return;
    loaded = Date.now();
    const parts = [!state.assistants.length && ui.loadAssistants(), ui.loadModelGroups(), ui.providerChoices?.().then(models => { extraModels = models; })];
    await Promise.allSettled(parts);
    if (dialog.open) render(true);
  }

  async function run(index) {
    const item = shown[index];
    if (!item) return;
    dialog.close();
    await item.run();
  }

  const showShortcuts = () => ui.openSettings('shortcuts');

  query.addEventListener('input', () => { findMessages(); render(); });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown') mark(marked + 1);
    else if (event.key === 'ArrowUp') mark(marked - 1);
    else if (event.key === 'Enter' && event.target === query) run(marked).catch(error => showToast(error.message, 'error'));
    else return;
    event.preventDefault();
  });
  // The event comes a frame late, when the search may already be open again.
  dialog.addEventListener('close', () => { if (dialog.open) return; clearTimeout(timer); request?.abort(); list.replaceChildren(); });

  // ---- Shortcuts --------------------------------------------------------------
  // Runs before other key handlers, so it still sees what Escape would close.
  let stopping = { stream: null, until: 0 };
  function escape(event) {
    const field = event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable]');
    const busy = document.querySelector('dialog[open], :popover-open, .menu:not([hidden]):not([popover])') || (field && field !== prompt());
    const stream = state.screen === 'chat' ? state.streaming : assistant() ? state.assistantStreaming : null;
    if (busy || !stream?.chat || stream.chat !== openChat() || event.repeat) { stopping.stream = null; return; }
    event.preventDefault();
    // One press is easily meant for something else, so it takes two.
    if (stopping.stream === stream && Date.now() < stopping.until) {
      stopping.stream = null;
      return assistant() ? ui.stopAssistantMessage() : ui.stopMessage();
    }
    stopping = { stream, until: Date.now() + 2500 };
    showToast('Press Esc again to stop the reply.');
  }

  function recall(event) {
    const field = prompt();
    if (event.target !== field || field.value) return;
    const text = ui.lastMessage(assistant());
    if (text === null) return;
    event.preventDefault();
    if (!text) return showToast('Your last message belongs to its model or folder. Copy it from the chat to use it again.');
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    ui.hideCommands();
    field.setSelectionRange(text.length, text.length);
  }

  document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !document.getElementById('pair-screen').hidden) return;
    const { ctrlKey, metaKey, altKey, shiftKey } = event;
    if (!ctrlKey && !metaKey && !altKey && !shiftKey) {
      if (event.key === 'Escape') escape(event);
      if (event.key === 'ArrowUp') recall(event);
      return;
    }
    if (!(ctrlKey || metaKey) || altKey || event.repeat) return;
    const key = event.key === '/' ? '/' : shiftKey ? '' : /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.replace(/^Key/, '').toLowerCase();
    const action = { k: open, n: () => assistant() ? ui.newAssistantChat() : ui.newChat(), b: toggleSidebar, '/': showShortcuts }[key];
    if (!action) return;
    const dialogOpen = document.querySelector('dialog[open]');
    if (dialogOpen && !(key === 'k' && dialogOpen === dialog)) return;
    event.preventDefault();
    if (dialogOpen) return dialog.close();
    Promise.resolve(action()).catch(error => showToast(error.message, 'error'));
  }, true);

  return { open, close: () => dialog.close(), run: target => run(Number(target.dataset.index)) };
}
