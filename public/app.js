import { el, button, imgIcon, clear } from './ui.js';
import { watchGpu } from './gpu.js';
import { setupPhoneNavigation } from './phone.js';
import { createSidePage } from './side-page.js';
import { createDesktop } from './desktop.js';
import { createComposer } from './composer.js';
import { createChat } from './chat.js';
import { createAssistants } from './assistants.js';
import { createConnectedApps } from './connected-apps.js';
import { createSchedules } from './schedules.js';
import { createCommands } from './commands.js';
import { createProviders } from './providers.js';
import { createSettings } from './settings/index.js';
import { createModelPicker } from './model-picker.js';
import { createActions } from './actions.js';
import { createAgent } from './agent.js';
import { createBackground } from './background.js';
import { createPalette } from './palette.js';
import { createVoice } from './voice.js';
import { exportAnalysis, saveChart } from './analysis.js';
import { flash, ready } from './motion.js';

const ACCENTS = ['gold', 'sky', 'mint', 'rose'];
const AVATARS = ['star', 'cat', 'bunny', 'robot', 'fox', 'ghost', 'owl', 'panda'];
const SIDEBAR_KEY = 'jarvis.sidebar.collapsed';
const MORE_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
const STAR_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M12 2.5 14.3 9.1 21 11.4l-6.7 2.3L12 20.3l-2.3-6.6L3 11.4l6.7-2.3Z"/></svg>';
const EDIT_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>';
const PIN_ICON =
  '<svg class="chat-pin" viewBox="0 0 24 24" fill="currentColor" role="img" aria-label="Pinned"><path d="m15 2 7 7-2 1-4 4 0 4-2 2-4-4-6 6-1 0 0-1 6-6-4-4 2-2h4l4-4Z"/></svg>';
const TRASH_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';

const COMMANDS = [
  { name: 'browse', usage: '/browse <url or action>', description: 'Open a public site. Try /browse new https://example.com, /browse tab 1, /browse wait results or /browse close.' },
  { name: 'goal', usage: '/goal <text>', description: 'Set an active goal Jarvis keeps in mind for every reply. Use /goal clear to remove it.' },
  { name: 'find', usage: '/find <phrase>', description: 'Find exact text in attachments locally. Reuses the last files in this chat.' },
  { name: 'doc', usage: '/doc <question>', description: 'Ask the model about matching passages in attached files. Include keywords from the text.' },
  { name: 'code', usage: '/code <question>', description: 'Ask about the code folder with local line references. Use /code [src] to narrow the search.' },
  { name: 'weather', usage: '/weather <city>', description: 'Check local weather using Open-Meteo. Try /weather Mumbai tomorrow or /weather Paris 7 days.' },
  { name: 'aqi', usage: '/aqi <city>', description: 'Check modeled US AQI and PM2.5 using Open-Meteo.' },
  { name: 'calls', usage: '/calls <name>', description: 'Find JavaScript and TypeScript calls locally. Try /calls [src] loadSettings.' },
  { name: 'definition', usage: '/definition <name>', description: 'Find JavaScript and TypeScript definitions by name in your code folder.' },
  { name: 'patch', usage: '/patch <unified diff>', description: 'Paste a unified diff to update or create files in the selected folder. Follows your current approval setting.' },
  { name: 'diff', usage: '/diff [branch or commit]', description: 'Show the changed lines in the code folder. Without Git it shows what Jarvis changed.' },
  { name: 'review', usage: '/review [branch] [focus]', description: 'Let the selected model look for mistakes in the changes, without tools. Try /review main security or /review last.' },
  { name: 'ask', usage: '/ask <question>', description: 'Answer with the local model for this turn, without tools or online search.' },
  { name: 'work', usage: '/work [objective]', description: 'Let the model work through a task, check progress and continue. Uses your saved goal if empty.' },
  { name: 'plan', usage: '/plan <goal>', description: 'Get numbered steps first, with reading tools only. Then choose Start this plan.' },
  { name: 'compact', usage: '/compact', description: 'Condense the older messages of this chat to make room and speed up replies. The saved chat stays complete.' },
  { name: 'resume', usage: '/resume [guidance]', description: 'Resume this chat’s latest task with your current permissions.' },
  { name: 'debug', usage: '/debug', description: 'Check the model, GPU, disk, browser, phone access and more, with what to do if something is wrong.' },
  { name: 'gpu', usage: '/gpu', description: 'Check GPU layers, memory, context usage and the last measured token speed locally.' },
  { name: 'calc', usage: '/calc <calculation>', description: 'Calculate locally, one question per line. Try 15% off 200 or 24 GiB to GB.' },
  { name: 'time', usage: '/time <cities or conversion>', description: 'Compare clocks offline. Try /time 9 am London to Delhi tomorrow.' },
  { name: 'continue', usage: '/continue', description: 'Extend the latest cut-off local text reply with tools turned off.' },
  { name: 'image', usage: '/image <description>', description: 'Generate an image or edit a PNG or JPEG with Codex.' },
  { name: 'images', usage: '/images', description: 'Browse and download generated images.' },
  { name: 'files', usage: '/files', description: 'Find saved workspace files and images to add to this draft.' },
  { name: 'excerpts', usage: '/excerpts [search]', description: 'Choose messages from prior chats and review them before attaching.' },
  { name: 'ocr', usage: '/ocr', description: 'Read and copy text from attached images and documents on this PC.' },
  { name: 'analyze', usage: '/analyze [sum Sales by Region]', description: 'Summarize a CSV, TSV or Excel attachment locally. Try /analyze line chart Sales by Month.' },
  { name: 'folder', usage: '/folder', description: 'Choose a code folder for project changes and tests.' },
  { name: 'shell', usage: '/shell <command line>', description: 'Run a shell command in the selected folder. End it with & to keep it running in the background.' },
  { name: 'jobs', usage: '/jobs [number]', description: 'List background programs, read one with /jobs 1 or end it with /jobs stop 1.' },
  { name: 'run', usage: '/run <program> [arguments]', description: 'Run a command in the selected folder. Try /run npm run build or /run python -m pytest.' },
  { name: 'apps', usage: '/apps', description: 'Find, link and use your connected apps.' },
  { name: 'schedules', usage: '/schedules', description: 'Schedule tasks and reminders or read previous results.' },
  { name: 'abilities', usage: '/abilities', description: 'See available tools, permissions and example requests.' },
  { name: 'help', usage: '/help', description: 'Show every slash command with examples.' },
  { name: 'clear', usage: '/clear', description: 'Delete this conversation and start a fresh one.' },
  { name: 'new', usage: '/new', description: 'Start a new chat.' },
  { name: 'model', usage: '/model [name or number]', description: 'Open the model picker, or switch to a model by name or number.' },
  { name: 'assistant', usage: '/assistant [name]', description: 'Open Assistant mode, or switch to a named cartoon assistant. Use /assistant chat to go back.' },
  { name: 'mode', usage: '/mode <chat|assistant>', description: 'Switch between classic chat and Assistant mode.' },
  { name: 'search', usage: '/search <query>', description: 'Search the web right now and show live results with links.' },
  { name: 'research', usage: '/research <question or links>', description: 'Read public pages and show the supporting passages.' },
  { name: 'preview', usage: '/preview [mobile] [index.html]', description: 'Test HTML in the selected code folder. Add steps like click Add and expect Total 1 on separate lines.' },
  { name: 'apptest', usage: '/apptest [mobile] [/path] <command>', description: 'Start, test and stop a local web app. Try /apptest node server.js with a server that uses PORT.' },
  { name: 'fetch', usage: '/fetch <url>', description: 'Read a public web page and show its text.' },
  { name: 'sources', usage: '/sources [numbers] <question>', description: 'Ask about saved quotations from the last answer. Try /sources 1,2 What changed?' },
  { name: 'desktop', usage: '/desktop', description: 'Open an app, inspect a window or use a named control.' },
  { name: 'computer', usage: '/computer <action>', description: 'Use this PC: screenshot, windows, focus, click, move, type, key.' },
  { name: 'system', usage: '/system <instructions>', description: 'Set custom instructions for every chat. Use /system clear to remove them.' },
  { name: 'rename', usage: '/rename <title>', description: 'Rename the current chat.' },
  { name: 'export', usage: '/export', description: 'Download all chats as a JSON file.' },
  { name: 'theme', usage: '/theme <gold|sky|mint|rose>', description: 'Change the accent colour.' },
  { name: 'temp', usage: '/temp <0-2>', description: 'Show or set the model temperature.' },
  { name: 'maxtokens', usage: '/maxtokens <1-32768>', description: 'Show or set the maximum reply length.' },
  { name: 'copy', usage: '/copy', description: 'Copy the last assistant reply to the clipboard.' },
  { name: 'stop', usage: '/stop', description: 'Stop the reply that is currently streaming.' },
  { name: 'plugins', usage: '/plugins', description: 'Open the Plugins screen.' },
  { name: 'tools', usage: '/tools', description: 'Open the built-in tools (Online Search, Computer Use).' },
  { name: 'memory', usage: '/memory', description: 'Open Agent Hub memory: saved facts, preferences, projects and pending proposals.' },
  { name: 'learn', usage: '/learn', description: 'Draft a reusable skill from the last task in this chat. You review it before it is saved.' },
  { name: 'skills', usage: '/skills', description: 'Open Agent Hub skills: reusable SKILL.md workflows the model can load.' },
  { name: 'mcp', usage: '/mcp', description: 'Open Agent Hub MCP servers and their cached tools.' },
  { name: 'tasks', usage: '/tasks', description: 'Open Agent Hub subagents: start a focused read-only task and review results.' },
  { name: 'background', usage: '/background <objective>', description: 'Run a text task with the selected model while you chat. Use /tasks for tools, routing and stages.' },
  { name: 'gateways', usage: '/gateways', description: 'Open Agent Hub messaging gateways: Telegram, Discord, Slack, Signal and Email.' },
  { name: 'sandbox', usage: '/sandbox', description: 'Open Agent Hub sandbox settings and run a program with literal arguments.' },
  { name: 'devices', usage: '/devices', description: 'Open Agent Hub devices: pair a phone or browser and create CLI tokens.' },
  { name: 'accounts', usage: '/accounts', description: 'Open Settings > Providers to connect ChatGPT, Claude, Gemini and other services.' },
  { name: 'settings', usage: '/settings', description: 'Open Settings.' },
  { name: 'about', usage: '/about', description: 'About Jarvis and what it can do.' }
];
const COMMAND_ALIASES = { web: 'search', commands: 'help', max: 'maxtokens', tokens: 'maxtokens', sys: 'system', shot: 'computer', doctor: 'debug' };

const FALLBACK_SETTINGS = {
  baseUrl: 'http://127.0.0.1:3215/v1',
  model: '',
  temperature: 0.7,
  maxTokens: 2048,
  activeModel: { type: 'local' },
  toolPolicy: 'ask',
  accent: 'gold',
  systemPrompt: '',
  userName: 'You',
  cloudModels: []
};

const state = {
  settings: null,
  approvalsReady: false,
  plugins: [],
  tools: [],
  projects: [],
  chats: [],
  currentChat: null,
  screen: 'chat',
  sidebarCollapsed: false,
  chatQuery: '',
  activeProjectId: null,
  pluginCategory: 'All',
  pluginQuery: '',
  streaming: null,
  pendingConfirm: null,
  renamingChatId: null,
  renaming: null,
  chatMenuId: null,
  chatMenuAnchor: null,
  toastTimer: null,
  modelRequestId: 0,
  lastModels: [],
  goal: { active: null, history: [] },
  localModels: [],
  localRuntime: null,
  localScanInfo: null,
  accounts: [],
  localLoaded: false,
  accountsLoaded: false,
  assistants: [],
  avatars: AVATARS,
  assistant: null,
  assistantChats: [],
  currentAssistantChat: null,
  assistantStreaming: null,
  editingAssistantId: null,
  pickedAvatar: 'star',
  assistantRenamingChatId: null,
  commands: { open: false, items: [], index: 0 },
  debugBusy: false,
  debugHealth: null
};

const byId = (id) => document.getElementById(id);

const els = {
  app: byId('app'),
  sidebar: byId('sidebar'),
  sidebarToggle: byId('sidebar-toggle'),
  searchChatsButton: byId('search-chats-button'),
  chatSearchWrap: byId('chat-search-wrap'),
  chatSearch: byId('chat-search'),
  projectsList: byId('projects-list'),
  projectsEmpty: byId('projects-empty'),
  chatsList: byId('chats-list'),
  chatsEmpty: byId('chats-empty'),
  userAvatar: byId('user-avatar'),
  userName: byId('user-name'),
  pluginsNav: byId('plugins-nav'),
  chatTitle: byId('chat-title'),
  modelChip: byId('model-chip'),
  modelChipLabel: byId('model-chip-label'),
  chatScreen: byId('chat-screen'),
  pluginsScreen: byId('plugins-screen'),
  chatScroll: byId('chat-scroll'),
  emptyState: byId('empty-state'),
  messages: byId('messages'),
  enabledPlugins: byId('enabled-plugins'),
  composer: byId('composer'),
  prompt: byId('prompt'),
  sendButton: byId('send-button'),
  sendIcon: byId('send-icon'),
  stopIcon: byId('stop-icon'),
  attachmentList: byId('attachment-list'),
  fileInput: byId('file-input'),
  pluginSearch: byId('plugin-search'),
  pluginFilters: byId('plugin-filters'),
  pluginsCount: byId('plugins-count'),
  pluginsGrid: byId('plugins-grid'),
  pluginsNoResults: byId('plugins-no-results'),
  chatMenu: byId('chat-menu'),
  toast: byId('toast'),
  // Dialogs
  settingsDialog: byId('settings-dialog'),
  modelDialog: byId('model-dialog'),
  confirmDialog: byId('confirm-dialog'),
  renameDialog: byId('rename-dialog'),
  projectDialog: byId('project-dialog'),
  pluginDialog: byId('plugin-dialog'),
  renameForm: byId('rename-form'),
  renameInput: byId('rename-input'),
  renameStatus: byId('rename-status'),
  projectForm: byId('project-form'),
  projectName: byId('project-name'),
  projectStatus: byId('project-status'),
  confirmTitle: byId('confirm-title'),
  confirmMessage: byId('confirm-message'),
  confirmButton: byId('confirm-button'),
  pluginDialogIcon: byId('plugin-dialog-icon'),
  pluginDialogName: byId('plugin-dialog-name'),
  pluginDialogKind: byId('plugin-dialog-kind'),
  pluginDialogMessage: byId('plugin-dialog-message'),
  // Goals
  goalBanner: byId('goal-banner'),
  goalText: byId('goal-text'),
  // Composer commands
  commandMenu: byId('command-menu'),
  // Built-in tools
  toolsGrid: byId('tools-grid'),
  toolsCount: byId('tools-count'),
  // Assistants
  assistantsNav: byId('assistants-nav'),
  assistantsScreen: byId('assistants-screen'),
  agentNav: byId('agent-nav'),
  agentScreen: byId('agent-screen'),
  pairScreen: byId('pair-screen'),
  pairForm: byId('pair-form'),
  pairCode: byId('pair-code'),
  pairDeviceName: byId('pair-device-name'),
  pairStatus: byId('pair-status'),
  assistantList: byId('assistant-list'),
  assistantChatsList: byId('assistant-chats-list'),
  assistantChatsEmpty: byId('assistant-chats-empty'),
  assistantNewButton: byId('assistant-new-button'),
  assistantNewChat: byId('assistant-new-chat'),
  assistantChatAvatar: byId('assistant-chat-avatar'),
  assistantChatName: byId('assistant-chat-name'),
  assistantChatTagline: byId('assistant-chat-tagline'),
  assistantChatRename: byId('assistant-chat-rename'),
  assistantChatDelete: byId('assistant-chat-delete'),
  assistantScroll: byId('assistant-scroll'),
  assistantEmpty: byId('assistant-empty'),
  assistantEmptyAvatar: byId('assistant-empty-avatar'),
  assistantEmptyName: byId('assistant-empty-name'),
  assistantEmptyTagline: byId('assistant-empty-tagline'),
  assistantSuggestions: byId('assistant-suggestions'),
  assistantMessages: byId('assistant-messages'),
  assistantPrompt: byId('assistant-prompt'),
  assistantSendButton: byId('assistant-send-button'),
  assistantSendIcon: byId('assistant-send-icon'),
  assistantStopIcon: byId('assistant-stop-icon'),
  assistantCommandMenu: byId('assistant-command-menu'),
  assistantForm: byId('assistant-form'),
  assistantDialogTitle: byId('assistant-dialog-title'),
  assistantName: byId('assistant-name'),
  assistantTagline: byId('assistant-tagline'),
  assistantAvatarPicker: byId('assistant-avatar-picker'),
  assistantInstructions: byId('assistant-instructions'),
  assistantDialogStatus: byId('assistant-dialog-status'),
  // Settings > Local models puts this line on its page. gpu.js keeps it current.
  localRuntimeInfo: el('p', { id: 'local-runtime-info' }),
  // Debug + result
  debugBody: byId('debug-body'),
  resultTitle: byId('result-title'),
  resultBody: byId('result-body')
};

// ---------------------------------------------------------------------------
// Basic helpers
// ---------------------------------------------------------------------------

async function api(path, options = {}) {
  const toolRequest = ['/api/desktop','/api/computer/action', '/api/computer/command', '/api/search', '/api/fetch-page', '/api/schedules', '/api/connected-apps/use', '/api/agent/sandbox/run'].includes(path.split('?')[0]);
  if (toolRequest && !state.approvalsReady) throw new Error('Restart Jarvis to enable step approvals.');
  const opts = { method: options.method || 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' };
  if (options.workKey && /^\/api\/work\/[a-f0-9-]+\/guidance$/.test(path)) {
    opts.headers['X-Jarvis-Work']=options.workKey;
    opts.redirect='error';
  }
  if (options.signal) opts.signal = options.signal;
  if (options.museKey && ['/api/gpu','/api/computer/command','/api/search','/api/fetch-page','/api/agent/sandbox/run'].includes(path.split('?')[0])) {
    opts.headers['X-Jarvis-Muse'] = options.museKey;
    opts.redirect = 'error';
  }
  if (options.body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(options.body);
  }
  let response;
  try {
    response = await fetch(path, opts);
  } catch {
    throw new Error('Could not reach the Jarvis server.');
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const error = new Error((data && data.error) || 'Request failed (HTTP ' + response.status + ')');
    error.status = response.status;
    throw error;
  }
  if (data?.approval && toolRequest) {
    const decision = await ui.reviewStep(data.approval);
    if (!decision.approved) throw new Error('Step denied or expired. Nothing ran.');
    return decision.result;
  }
  return data;
}

function showToast(message, tone = '') {
  if (!message) return;
  els.toast.textContent = message;
  els.toast.className = 'toast is-visible' + (tone ? ' is-' + tone : '');
  els.toast.hidden = false;
  // An open window covers everything below it, so the notice has to go on top.
  if (document.querySelector('dialog:modal')) { els.toast.popover = 'manual'; els.toast.showPopover(); }
  else els.toast.removeAttribute('popover');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.hidden = true;
    els.toast.removeAttribute('popover');
    els.toast.className = 'toast';
    state.toastTimer = null;
  }, 3200);
}

function setStatus(node, text, kind = '') {
  node.textContent = text || '';
  node.className = 'status-line' + (kind ? ' is-' + kind : '');
}

function applyScreen() {
  const screen = state.screen;
  els.chatScreen.hidden = screen !== 'chat';
  els.pluginsScreen.hidden = screen !== 'plugins';
  els.assistantsScreen.hidden = screen !== 'assistants';
  els.agentScreen.hidden = screen !== 'agent';
  const plugins = screen === 'plugins';
  const assistants = screen === 'assistants';
  const agent = screen === 'agent';
  els.pluginsNav.classList.toggle('is-active', plugins);
  if (plugins) els.pluginsNav.setAttribute('aria-current', 'page');
  else els.pluginsNav.removeAttribute('aria-current');
  els.agentNav.classList.toggle('is-active', agent);
  if (agent) els.agentNav.setAttribute('aria-current', 'page');
  else els.agentNav.removeAttribute('aria-current');
  if (els.assistantsNav) {
    els.assistantsNav.classList.toggle('is-active', assistants);
    if (assistants) els.assistantsNav.setAttribute('aria-current', 'page');
    else els.assistantsNav.removeAttribute('aria-current');
  }
  updateTopbar();
}

function openPlugins() {
  closeComposerMenu();
  closeChatMenu();
  state.screen = 'plugins';
  applyScreen();
  renderPlugins();
  renderTools();
}

function closePlugins() {
  state.screen = 'chat';
  applyScreen();
  els.prompt.focus();
}

function openPluginsFromComposer() {
  closeComposerMenu();
  openPlugins();
}

let pairingBusy = false;
async function webPair() {
  if (pairingBusy) return;
  const code = els.pairCode.value.trim();
  if (!code) throw new Error('Enter the pairing code shown on the Jarvis PC.');
  pairingBusy = true;
  setStatus(els.pairStatus, 'Pairing...');
  try {
    await api('/api/web/pair', { method: 'POST', body: { code, deviceName: els.pairDeviceName.value.trim() || 'Browser' } });
    setStatus(els.pairStatus, 'Paired. Loading Jarvis...', 'ok');
    window.location.reload();
  } catch (error) {
    setStatus(els.pairStatus, error.message || 'Could not pair this browser.', 'error');
    throw error;
  } finally {
    pairingBusy = false;
  }
}

// ---------------------------------------------------------------------------
// Plugins screen
// ---------------------------------------------------------------------------

function openDialog(id) {
  const dialog = byId(id);
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog(id) {
  const dialog = byId(id);
  if (id === 'confirm-dialog') state.pendingConfirm = null;
  if (dialog && dialog.open) dialog.close();
}

function hostOf(value) {
  try {
    return new URL(value).host;
  } catch {
    return value || '';
  }
}

function activeProjectId() {
  return state.projects.some((project) => project.id === state.activeProjectId) ? state.activeProjectId : null;
}

// ---------------------------------------------------------------------------
// Chrome: accent, sidebar, top bar, toasts, chat list, projects
// ---------------------------------------------------------------------------

function applyAccent(accent) {
  const next = ACCENTS.includes(accent) ? accent : 'gold';
  for (const name of ACCENTS) document.body.classList.toggle('accent-' + name, name === next);
  if (state.settings) state.settings.accent = next;
  renderSwatches();
}

function renderSwatches() {
  const current = state.settings?.accent || 'gold';
  for (const swatch of document.querySelectorAll('[data-action="set-accent"]')) {
    const active = swatch.dataset.accent === current;
    swatch.classList.toggle('is-selected', active);
    swatch.setAttribute('aria-pressed', String(active));
  }
}

function toggleSidebar() {
  if (els.app.hasAttribute('data-phone')) return showDrawer(els.app.dataset.drawer === 'chats' ? '' : 'chats');
  state.sidebarCollapsed = !state.sidebarCollapsed;
  try {
    localStorage.setItem(SIDEBAR_KEY, state.sidebarCollapsed ? '1' : '0');
  } catch {
    // Local storage is optional.
  }
  applySidebar();
}

function applySidebar() {
  const collapsed = els.app.hasAttribute('data-phone')
    ? els.app.dataset.drawer !== 'chats' && els.app.dataset.drag !== 'chats'
    : state.sidebarCollapsed;
  els.app.classList.toggle('sidebar-collapsed', collapsed);
  els.sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  els.sidebarToggle.setAttribute('aria-label', label);
  els.sidebarToggle.title = label;
}

function renderUser() {
  const name = (state.settings?.userName || 'You').trim() || 'You';
  els.userName.textContent = name;
  els.userAvatar.textContent = name.charAt(0).toUpperCase();
}

function chatTitle() {
  return state.currentChat?.title || 'New chat';
}

function assistantInfo() {
  const chat = state.currentAssistantChat;
  if (chat) {
    const owner = state.assistants.find((item) => item.id === chat.assistantId);
    if (owner) return owner;
  }
  return state.assistant || state.assistants[0] || { id: '', name: 'Assistant', avatar: 'star', tagline: '' };
}

function updateTopbar() {
  let label = chatTitle();
  if (state.screen === 'plugins') label = 'Plugins';
  else if (state.screen === 'assistants') label = 'Assistant mode';
  else if (state.screen === 'agent') label = 'Agent Hub';
  els.chatTitle.textContent = label;
  els.chatTitle.title = label;
  updateModelChip();
}

function modelLabel() {
  const settings = state.settings;
  if (!settings) return 'Local model';
  const active = settings.activeModel;
  if (active?.type === 'agent') return 'Codex agent';
  if (active?.type === 'gguf') return state.localModels.find(m => m.id === active.id)?.title || 'GGUF model';
  if (active?.type === 'account') return state.accounts.find(a => a.provider === active.provider)?.name || active.provider;
  if (settings.activeModel?.type === 'cloud') {
    return ui.nameOfModel(settings.activeModel.id);
  }
  return settings.model ? settings.model : 'Local model';
}

function updateModelChip() {
  const settings = state.settings;
  if (!settings) return;
  const label = modelLabel();
  els.modelChipLabel.textContent = label;
  ui.syncComposer();
  let detail = label;
  if (settings.activeModel?.type === 'cloud') {
    const cloud = (settings.cloudModels || []).find((item) => item.id === settings.activeModel.id);
    if (cloud) detail = cloud.name + ' (' + cloud.model + ')';
  } else if (['account', 'gguf', 'agent'].includes(settings.activeModel?.type)) {
    detail = label;
  } else if (settings.model) {
    detail = settings.model + ' at ' + hostOf(settings.baseUrl);
  } else {
    detail = 'Auto model at ' + hostOf(settings.baseUrl);
  }
  els.modelChip.title = 'Choose model - currently ' + detail;
  els.modelChip.setAttribute('aria-label', 'Choose model, currently ' + detail);
}

function renderProjects() {
  clear(els.projectsList);
  els.projectsEmpty.hidden = state.projects.length > 0;
  for (const project of state.projects) {
    const active = project.id === state.activeProjectId;
    const item = button('select-project', {
      className: 'project-item' + (active ? ' is-active' : ''),
      dataset: { id: project.id },
      attrs: { 'aria-pressed': String(active), title: 'Show chats in ' + project.name },
      children: [
        el('span', { className: 'project-dot', attrs: { 'aria-hidden': 'true' } }),
        el('span', { className: 'project-name', text: project.name })
      ]
    });
    els.projectsList.append(item);
  }
}

function closeChatMenu() {
  if (els.chatMenu.hidden) return;
  if (state.chatMenuAnchor) {
    state.chatMenuAnchor.setAttribute('aria-expanded', 'false');
    state.chatMenuAnchor.removeAttribute('aria-controls');
  }
  els.chatMenu.hidden = true;
  clear(els.chatMenu);
  state.chatMenuId = null;
  state.chatMenuAnchor = null;
}

function renderChats() {
  closeChatMenu();
  clear(els.chatsList);
  let list = state.chats;
  const projectId = activeProjectId();
  if (projectId) list = list.filter((chat) => chat.projectId === projectId);
  list = [...list.filter((chat) => chat.pinned), ...list.filter((chat) => !chat.pinned)];
  if (ui.searchHistory()) return;

  const empty = list.length === 0;
  els.chatsEmpty.hidden = !empty;
  if (empty) {
    if (state.chats.length === 0) els.chatsEmpty.textContent = 'No chats yet';
    else els.chatsEmpty.textContent = 'No chats in this project';
  }

  for (const chat of list) {
    const active = state.currentChat?.id === chat.id;
    const item = el('div', {
      className: 'chat-item' + (active ? ' is-active' : ''),
      attrs: { role: 'listitem' },
      dataset: { chatId: chat.id }
    });
    const open = button('open-chat', {
      className: 'chat-open',
      dataset: { id: chat.id },
      title: chat.title,
      children: [el('span', { className: 'chat-item-title', text: (ui.hasQueue(false,chat.id)?'Queued · ':ui.hasDraft(false,chat.id)?'Draft · ':'')+chat.title })]
    });
    const more = button('toggle-chat-menu', {
      className: 'icon-button chat-more',
      dataset: { id: chat.id },
      ariaLabel: 'Chat options for ' + chat.title,
      title: 'Chat options',
      html: MORE_ICON,
      attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' }
    });
    if (chat.pinned) open.insertAdjacentHTML('beforeend', PIN_ICON);
    item.append(open, more);
    els.chatsList.append(item);
  }
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

function toggleProjects(target) {
  if (!state.projects.length) return openProjectDialog();
  els.projectsList.hidden=!els.projectsList.hidden;
  target.setAttribute('aria-expanded',String(!els.projectsList.hidden));
}

function openProjectDialog() {
  els.projectName.value = '';
  setStatus(els.projectStatus, '');
  openDialog('project-dialog');
  requestAnimationFrame(() => els.projectName.focus());
}

async function submitProject() {
  const name = els.projectName.value.trim();
  if (!name) {
    setStatus(els.projectStatus, 'Enter a project name.', 'error');
    els.projectName.focus();
    return;
  }
  setStatus(els.projectStatus, 'Creating...', 'pending');
  try {
    const project = await api('/api/projects', { method: 'POST', body: { name } });
    state.projects.push(project);
    state.activeProjectId = project.id;
    els.projectsList.hidden=false;
    byId('projects-heading').setAttribute('aria-expanded','true');
    ui.syncDraft(false);
    closeDialog('project-dialog');
    renderProjects();
    renderChats();
    showToast('Project "' + project.name + '" created');
  } catch (error) {
    setStatus(els.projectStatus, error.message, 'error');
  }
}

function selectProject(id) {
  if (!state.projects.some((project) => project.id === id)) return;
  state.activeProjectId = state.activeProjectId === id ? null : id;
  ui.syncDraft(false);
  renderProjects();
  renderChats();
}

// ---------------------------------------------------------------------------
// Plugins screen
// ---------------------------------------------------------------------------

function pluginKindLabel(kind) {
  if (kind === 'connect-account') return 'Account';
  if (kind === 'mcp-url') return 'MCP';
  return 'Built-in';
}

function visiblePlugins() {
  const query = state.pluginQuery.trim().toLowerCase();
  return state.plugins.filter((plugin) => {
    if (state.pluginCategory !== 'All' && plugin.category !== state.pluginCategory) return false;
    if (!query) return true;
    return (
      plugin.name.toLowerCase().includes(query) ||
      plugin.description.toLowerCase().includes(query) ||
      plugin.category.toLowerCase().includes(query)
    );
  });
}

function updatePluginsCount() {
  const enabled = state.plugins.filter((plugin) => plugin.enabled).length;
  const visible = visiblePlugins().length;
  const total = state.plugins.length;
  els.pluginsCount.textContent =
    (visible === total ? total + ' plugins' : visible + ' of ' + total + ' plugins') +
    ' - ' + enabled + ' enabled';
}

function renderPluginFilters() {
  const categories = ['All', ...new Set(state.plugins.map((plugin) => plugin.category))];
  if (!categories.includes(state.pluginCategory)) state.pluginCategory = 'All';
  clear(els.pluginFilters);
  for (const category of categories) {
    const count =
      category === 'All'
        ? state.plugins.length
        : state.plugins.filter((plugin) => plugin.category === category).length;
    const active = state.pluginCategory === category;
    const chip = button('filter-plugins', {
      className: 'chip' + (active ? ' is-active' : ''),
      dataset: { category },
      attrs: { 'aria-pressed': String(active) },
      children: [
        el('span', { text: category }),
        el('span', { className: 'chip-count', text: String(count) })
      ]
    });
    els.pluginFilters.append(chip);
  }
}

function updatePluginCard(plugin) {
  const card = els.pluginsGrid.querySelector('[data-plugin-id="' + plugin.id + '"]');
  if (!card) return;
  card.classList.toggle('is-enabled', plugin.enabled);
  const toggle = card.querySelector('.switch');
  if (toggle) {
    toggle.classList.toggle('is-on', plugin.enabled);
    toggle.setAttribute('aria-checked', String(plugin.enabled));
    toggle.setAttribute('aria-label', (plugin.enabled ? 'Disable ' : 'Enable ') + plugin.name);
    toggle.title = plugin.enabled ? 'Enabled - click to disable' : 'Disabled - click to enable';
  }
  const stateText = card.querySelector('.plugin-state');
  if (stateText) stateText.textContent = plugin.enabled ? 'Enabled' : 'Disabled';
  updatePluginsCount();
}

function renderPluginsGrid() {
  clear(els.pluginsGrid);
  const plugins = visiblePlugins();
  els.pluginsNoResults.hidden = plugins.length > 0;
  for (const plugin of plugins) {
    const card = el('article', {
      className: 'plugin-card' + (plugin.enabled ? ' is-enabled' : ''),
      dataset: { pluginId: plugin.id }
    });
    const top = el('div', { className: 'plugin-card-top' });
    const iconWrap = el('span', { className: 'plugin-icon' });
    const icon = imgIcon(plugin.icon, '');
    icon.width = 44;
    icon.height = 44;
    iconWrap.append(icon);
    const meta = el('div', { className: 'plugin-meta' });
    meta.append(
      el('h3', { className: 'plugin-name', text: plugin.name }),
      el('span', { className: 'plugin-kind kind-' + plugin.kind, text: pluginKindLabel(plugin.kind) })
    );
    const toggle = button('toggle-plugin', {
      className: 'switch' + (plugin.enabled ? ' is-on' : ''),
      dataset: { id: plugin.id },
      role: 'switch',
      ariaLabel: (plugin.enabled ? 'Disable ' : 'Enable ') + plugin.name,
      title: plugin.enabled ? 'Enabled - click to disable' : 'Disabled - click to enable',
      attrs: { 'aria-checked': String(plugin.enabled) },
      children: [el('span', { className: 'switch-knob', attrs: { 'aria-hidden': 'true' } })]
    });
    top.append(iconWrap, meta, toggle);

    const description = el('p', { className: 'plugin-desc', text: plugin.description });
    const foot = el('div', { className: 'plugin-foot' });
    const left = el('div', { className: 'plugin-foot-left' });
    if (plugin.kind === 'connect-account') {
      left.append(
        button('connect-plugin', {
          className: 'secondary-button small-button',
          label: plugin.linked ? 'Manage' : 'Connect',
          dataset: { id: plugin.id },
          title: 'Connect ' + plugin.name,
          ariaLabel: 'Connect ' + plugin.name
        })
      );
    } else {
      left.append(
        el('span', {
          className: 'plugin-kind-note',
          text: plugin.kind === 'mcp-url' ? 'Remote MCP server' : 'Built into Jarvis'
        })
      );
    }
    const stateText = el('span', { className: 'plugin-state', text: plugin.enabled ? 'Enabled' : 'Disabled' });
    foot.append(left, stateText);
    card.append(top, description, foot);
    els.pluginsGrid.append(card);
  }
  updatePluginsCount();
}

function renderPlugins() {
  renderPluginFilters();
  renderPluginsGrid();
}

function filterPlugins(category) {
  if (typeof category !== 'string') return;
  state.pluginCategory = category;
  renderPluginFilters();
  renderPluginsGrid();
}

async function togglePlugin(id, toggleEl) {
  const plugin = state.plugins.find((item) => item.id === id);
  if (!plugin) return;
  const next = !plugin.enabled;
  plugin.enabled = next;
  if (toggleEl instanceof HTMLElement) {
    toggleEl.disabled = true;
  }
  updatePluginCard(plugin);
  renderEnabledPlugins();
  try {
    await api('/api/plugins/' + encodeURIComponent(id), { method: 'PATCH', body: { enabled: next } });
  } catch (error) {
    plugin.enabled = !next;
    updatePluginCard(plugin);
    renderEnabledPlugins();
    showToast(error.message, 'error');
  } finally {
    if (toggleEl instanceof HTMLElement && toggleEl.isConnected) toggleEl.disabled = false;
  }
}

function openConnectDialog(id) {
  const plugin = state.plugins.find((item) => item.id === id);
  if (!plugin) return;
  byId('plugin-dialog-title').textContent = 'Connect ' + plugin.name;
  els.pluginDialogName.textContent = plugin.name;
  els.pluginDialogKind.textContent = pluginKindLabel(plugin.kind) + ' plugin';
  els.pluginDialogMessage.textContent = plugin.linked
    ? 'Linked through Codex. Open Connected apps to run an action or unlink this app.'
    : 'Open Connected apps and choose Find apps to check your Codex connections. If this service is available, link it here. The catalog switch alone does not sign in.';
  els.pluginDialogIcon.src = plugin.icon;
  els.pluginDialogIcon.alt = '';
  openDialog('plugin-dialog');
}

// ---------------------------------------------------------------------------
// Settings: work behind the pages in public/settings
// ---------------------------------------------------------------------------

async function showSignIns(data) {
  const { available, sites } = data || await api('/api/browser-signins').catch(() => ({ sites: [] }));
  const card = byId('signin-card');
  if (!card) return;
  card.hidden = !available && !sites.length;
  document.getElementById('signin-list').replaceChildren(...sites.map(({ site, savedAt }) => el('div', { className: 'browse-row' }, [
    el('span', { className: 'browse-label', text: site + ' · ' + new Date(savedAt).toLocaleDateString() }),
    button('forget-signin', { className: 'set-button', label: 'Remove', ariaLabel: 'Remove the sign-in for ' + site, dataset: { site } })
  ])));
}

async function forgetSignIn(target) {
  await showSignIns(await api('/api/browser-signins/' + encodeURIComponent(target.dataset.site), { method: 'DELETE' }));
  showToast('Sign-in removed.');
}

async function setAccent(accent) {
  if (!ACCENTS.includes(accent)) return;
  const previous = state.settings?.accent || 'gold';
  applyAccent(accent);
  try {
    const settings = await api('/api/settings', { method: 'PUT', body: { accent } });
    state.settings = settings;
    applyAccent(settings.accent);
    showToast('Accent colour updated');
  } catch (error) {
    applyAccent(previous);
    showToast(error.message, 'error');
  }
}

function exportChats() {
  const anchor = document.createElement('a');
  anchor.href = '/api/export';
  anchor.download = 'jarvis-chats.json';
  anchor.className = 'sr-only';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  showToast('Export started. Check your Downloads folder.');
}

// ---------------------------------------------------------------------------
// Copy code, initial load, events, init
// ---------------------------------------------------------------------------

async function copyCode(target, event) {
  event?.preventDefault?.();
  const block = target.closest('.code-block');
  const code = block ? block.querySelector('pre code') : null;
  if (!code) return;
  const text = code.textContent || '';
  try {
    if (window.jarvisDesktop?.copyText) {
      await window.jarvisDesktop.copyText(text);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      throw new Error('Clipboard is unavailable');
    }
    target.textContent = 'Copied';
    target.classList.add('is-copied');
    flash(block);
    setTimeout(() => {
      if (!target.isConnected) return;
      target.textContent = 'Copy';
      target.classList.remove('is-copied');
    }, 1500);
    showToast('Code copied to clipboard');
  } catch {
    showToast('Could not copy code to the clipboard.', 'error');
  }
}

async function loadInitialData() {
  const [settingsResult, pluginsResult, projectsResult, chatsResult, toolsResult, goalResult, healthResult] = await Promise.allSettled([
    api('/api/settings'),
    api('/api/plugins'),
    api('/api/projects'),
    api('/api/chats'),
    api('/api/tools'),
    api('/api/goal'),
    api('/api/health')
  ]);
  state.approvalsReady = healthResult.value?.toolApprovals === true;
  state.codexInstalled = healthResult.value?.codexInstalled === true;
  byId('restart-required').hidden = state.approvalsReady;
  let failures = 0;

  if (settingsResult.status === 'fulfilled' && settingsResult.value) {
    const loaded = settingsResult.value;
    state.settings = {
      ...structuredClone(FALLBACK_SETTINGS),
      ...loaded,
      activeModel: ['local','cloud','gguf','account','agent'].includes(loaded.activeModel?.type) ? loaded.activeModel : { type: 'local' },
      cloudModels: Array.isArray(loaded.cloudModels) ? loaded.cloudModels : []
    };
  } else {
    state.settings = structuredClone(FALLBACK_SETTINGS);
    failures++;
  }
  applyAccent(state.settings.accent || 'gold');
  renderUser();
  updateModelChip();

  if (pluginsResult.status === 'fulfilled' && Array.isArray(pluginsResult.value?.plugins)) {
    state.plugins = pluginsResult.value.plugins.filter(
      (plugin) => plugin && typeof plugin.id === 'string' && typeof plugin.name === 'string'
    );
  } else {
    failures++;
  }

  if (projectsResult.status === 'fulfilled' && Array.isArray(projectsResult.value?.projects)) {
    state.projects = projectsResult.value.projects.filter(
      (project) => project && typeof project.id === 'string' && typeof project.name === 'string'
    );
  } else {
    failures++;
  }

  if (chatsResult.status === 'fulfilled' && Array.isArray(chatsResult.value?.chats)) {
    state.chats = chatsResult.value.chats;
  } else {
    failures++;
  }

  renderProjects();
  renderChats();
  state.tools = toolsResult.value?.tools || [];
  if (goalResult.value) state.goal = goalResult.value;
  ui.syncComposer();
  ui.renderGoal();
  void rescanLocalModels();
  if (state.settings.activeModel.type === 'account') refreshAccount();
  void ui.nameActiveModel();
  renderEnabledPlugins();
  if (failures > 0) showToast('Some Jarvis data could not be loaded.', 'error');
}

function onGlobalClick(event) {
  if (event.target !== els.prompt && event.target !== els.assistantPrompt) ui.hideCommands();
  const node = event.target instanceof Element ? event.target.closest('[data-action]') : null;
  if (!node) {
    closeChatMenu();
    closeComposerMenu();
    return;
  }
  if (node.disabled) return;
  const action = node.dataset.action;
  if (!els.chatMenu.contains(node) && action !== 'toggle-chat-menu') closeChatMenu();
  if (action !== 'toggle-composer-menu') closeComposerMenu();
  if(node.closest('#utility-menu:popover-open'))byId('utility-menu').hidePopover();
  const handler = actions[action];
  if (!handler) {
    showToast('That action is not available.', 'error');
    return;
  }
  event.preventDefault();
  try {
    const result = handler(node, event);
    if (result && typeof result.catch === 'function') {
      result.catch((error) => showToast(error.message || 'Something went wrong.', 'error'));
    }
  } catch (error) {
    showToast(error.message || 'Something went wrong.', 'error');
  }
}

function onGlobalKeydown(event) {
  if (event.key !== 'Escape') return;
  if (!els.chatMenu.hidden) {
    const anchor = state.chatMenuAnchor;
    closeChatMenu();
    if (anchor && anchor.isConnected) anchor.focus();
    event.stopPropagation();
    return;
  }
  const plus=document.querySelector('.composer-plus[aria-expanded="true"]');
  if (plus) {
    closeComposerMenu();
    plus.focus();
    event.stopPropagation();
  }
}

function onChatMenuKeydown(event) {
  if (els.chatMenu.hidden) return;
  const items = Array.from(els.chatMenu.querySelectorAll('[role="menuitem"]'));
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement);
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    items[(index + 1 + items.length) % items.length].focus();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    items[(index - 1 + items.length) % items.length].focus();
  } else if (event.key === 'Home') {
    event.preventDefault();
    items[0].focus();
  } else if (event.key === 'End') {
    event.preventDefault();
    items[items.length - 1].focus();
  }
}

function wireEvents() {
  const menu=byId('utility-menu');
  menu.addEventListener('toggle',()=>byId('more-options').setAttribute('aria-expanded',String(menu.matches(':popover-open'))));
  document.addEventListener('click', onGlobalClick);
  document.addEventListener('keydown', onGlobalKeydown);
  els.chatMenu.addEventListener('keydown', onChatMenuKeydown);
  els.agentScreen?.addEventListener('keydown', event => { ui.agentTabKeys?.(event); });
  els.pairForm?.addEventListener('submit', event => {
    event.preventDefault();
    webPair().catch(() => {});
  });

  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      if (dialog.id === 'confirm-dialog') state.pendingConfirm = null;
      if (!document.querySelector('dialog:modal')) els.toast.removeAttribute('popover');
    });
  }

  for (const prompt of [els.prompt, els.assistantPrompt]) {
    prompt.addEventListener('input', () => {
      updateSendButton();
      autoGrowPrompt(prompt);
      ui.showCommands(prompt);
    });
    prompt.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') ui.hideCommands();
      if (event.key !== 'Enter' || event.shiftKey) return;
      event.preventDefault();
      const send = prompt === els.prompt ? sendMessage : sendAssistantMessage;
      send().catch(error => showToast(error.message, 'error'));
    });
  }
  for (const [form, save] of [[els.assistantForm, ui.saveAssistant]]) {
    form.addEventListener('submit', event => {
      event.preventDefault();
      save().catch(error => showToast(error.message, 'error'));
    });
  }
  els.fileInput.addEventListener('change', onFilesChosen);

  els.pluginSearch.addEventListener('input', () => {
    state.pluginQuery = els.pluginSearch.value;
    renderPluginsGrid();
  });
  els.chatSearch.addEventListener('input', () => {
    state.chatQuery = els.chatSearch.value;
    renderChats();
  });
  els.chatSearch.addEventListener('keydown',event=>{
    if (event.isComposing) return;
    if (event.key==='Escape') {
      event.preventDefault();
      toggleChatSearch();
      els.searchChatsButton.focus();
    } else if (event.key==='Enter') {
      event.preventDefault();
      ui.openFirstHit();
    }
  });

  els.renameForm.addEventListener('submit', (event) => {
    event.preventDefault();
    submitRename();
  });
  els.projectForm.addEventListener('submit', (event) => {
    event.preventDefault();
    submitProject();
  });

  window.addEventListener('resize', closeChatMenu);
  window.addEventListener('beforeunload', () => {
    state.streaming?.controller.abort();
    state.assistantStreaming?.controller.abort();
  });

  window.jarvisDesktop?.onDownload?.((file) => {
    showToast('Downloaded to ' + file);
  });
}

async function init() {
  try {
    state.sidebarCollapsed = localStorage.getItem(SIDEBAR_KEY) === '1';
  } catch {
    state.sidebarCollapsed = false;
  }
  applySidebar();
  renderUser();
  updateSendButton();
  wireEvents();
  const webSession = await fetch('/api/web/session', { cache: 'no-store' }).then(response => response.ok ? response.json() : null).catch(() => null);
  if (webSession?.remote && !webSession.paired) {
    els.pairScreen.hidden = false;
    els.pairCode.focus();
    return;
  }
  await loadInitialData();
  // Catalog only. New files must never switch the active model on their own.
  let checkedAt=Date.now();
  const lookForModels=async()=>{
    if(document.hidden || !els.pairScreen.hidden || Date.now()-checkedAt<15000)return;
    checkedAt=Date.now();
    const previous=state.localModels;
    const found=await rescanLocalModels();
    if(found && (previous.length!==found.models.length ||
       found.models.some((m,i)=>m.id!==previous[i]?.id || m.size!==previous[i]?.size)))ui.refreshOpenModels();
  };
  window.addEventListener('focus',lookForModels);
  document.addEventListener('visibilitychange',lookForModels);
  setInterval(lookForModels,60000);
  watchGpu(ui);
  ui.watchSchedules();
  ui.watchAgentTasks();
  const params = new URLSearchParams(location.search);
  const wantedTab = params.get('tab');
  if (wantedTab && ['memory', 'skills', 'mcp', 'tasks', 'gateways', 'sandbox', 'devices'].includes(wantedTab)) {
    history.replaceState(null, '', '/');
    await ui.openAgent(wantedTab);
  } else if (params.has('new')) {
    history.replaceState(null, '', '/');
  }
  if (state.screen === 'plugins') { renderPlugins(); renderTools(); }
  applyScreen();
  if (state.settings.startWith === 'last' && state.screen === 'chat' && state.chats[0] && !params.has('new')) await openChat(state.chats[0].id).catch(() => {});
  renderCurrentChat();
  window.jarvis?.setSpeaking(false);
  if (document.activeElement === document.body) els.prompt.focus();
  void ui.restoreFolder();
  background.ready(ui);
}

// Share the page state and DOM references across the feature controllers.
const ui = {
  state, els, api, applyScreen, updateTopbar, renderChats, activeProjectId, closeChatMenu,
  openDialog, closeDialog, setStatus, showToast, assistantInfo, updateModelChip, modelLabel,
  renderUser, renderSwatches, showSignIns, closeComposerMenu: () => closeComposerMenu(),
  openPlugins, togglePlugin, renderPlugins, exportChats, setAccent, starIcon: STAR_ICON, editIcon: EDIT_ICON, trashIcon: TRASH_ICON
};
const { voiceTyping, readAloud, voiceSettings } = Object.assign(ui, createVoice(ui));
Object.assign(ui, createChat(ui));
const pageControl=createSidePage(ui);
Object.assign(ui, createAssistants(ui), createProviders(ui), createModelPicker(ui), createSettings(ui), createCommands(ui, COMMANDS, COMMAND_ALIASES));
const background = createBackground({ api, state, setStatus });
background.init();
ui.background = background;
Object.assign(ui, createDesktop(ui), createComposer(ui), createSchedules(ui), createConnectedApps(ui), createAgent(ui));
ui.pinIcon = PIN_ICON;
const palette = createPalette(ui, { commands: COMMANDS, toggleSidebar, openProjectDialog });
const { open: openPalette, close: closePalette, run: runPalette } = palette;
const {
  pinChat, exportChat,
  openDesktop, desktopAction,
  openFolder, chooseFolder, detachFolder, revokeCommands, previewPatch, downloadPatch, folderState,
  forgetFolder,
  openSchedules, editSchedule, taskAction, scheduleReceipt, openConnectedApps, discoverApps, appOperation,
  quickPlugins, quickPermissions, quickToggle, selectToolPolicy, approveStep, approveChat, askAgain, denyStep, correctStep, browseEndpoint,
  newChat,
  toggleChatSearch,
  historyHit,
  branchChat,
  toggleComposerMenu,
  attachFiles,
  openExcerpts,
  pageExcerpts,
  reviewExcerpts,
  attachExcerpts,
  openSavedFiles,
  openChatDocuments,
  searchChatDocuments,
  attachSaved,
  reuseFile,
  downloadResult,
  previewText,
  analyzeAttachment,
  joinTables,
  runJoin,
  editAttachment,
  browseStep,
  undoProjectEdit,
  moreProjectResults,
  startWork,
  resumeWork,
  updateWork,
  readSources,
  downloadResearch,
  continueReply,
  startPlan,
  previewProject,
  askCode,
  navigateCode,
  checkConditions,
  reviewPatch,
  importPatch,
  addPreviewStep,
  pauseWork,
  answerTask,
  copyPreview,
  sendMessage,
  stopMessage,
  queueAction,
  pickCommand,
  openChat,
  toggleChatMenu,
  openRenameDialog,
  requestDeleteChat,
  quickComputerScreenshot,
  openSettings, settingsPress, refreshModelsFromInput, testConnection, openModelDialog, pickModel,
  rescanLocalModels,
  useLocalModel,
  testLocalModel,
  confirmRemoveLocalModel,
  refreshAccount,
  confirmDeleteAllChats,
  removeAttachment,
  pickMention,
  removeMention,
  confirmAction,
  openAssistants,
  toggleTool,
  newAssistantChat,
  openAssistantDialog,
  requestDeleteAssistant,
  pickAssistantAvatar,
  openAssistantChat,
  openAssistantRenameDialog,
  requestDeleteAssistantChat,
  sendAssistantMessage,
  stopAssistantMessage,
  useAssistantSuggestion,
  clearGoal,
  stopReview, reviewChanges, fixFinding, dismissFinding,
  refreshDebug,
  copyDebugInfo,
  openAgent, closeAgent, agentRefresh, agentTab,
  agentPreference, agentLearned, agentDraft, agentJobStop, agentTaskResume,
  agentMemoryAdd, agentMemoryDelete, agentMemoryApprove, agentMemoryReject, agentMemoryExport,
  agentSkillNew, agentSkillEdit, agentSkillSave, agentSkillCancel, agentSkillDelete,
  agentMcpNew, agentMcpEdit, agentMcpSave, agentMcpCancel, agentMcpDelete, agentMcpRefresh, agentMcpTest,
  agentTaskCreate, agentTaskCancel, agentTaskView, agentTaskPatch,
  agentGatewaySave, agentGatewayRemove, agentGatewayPair, agentGatewayUnpair,
  agentSandboxSave, agentSandboxRun,
  agentDevicePair, agentDeviceToken, agentDeviceRevoke, agentPhoneAccess, agentPhoneCheck, agentPhoneCopy,
  openConfirm,
  onFilesChosen,
  updateSendButton,
  autoGrowPrompt,
  renderCurrentChat,
  closeComposerMenu,
  submitRename,
  renderEnabledPlugins,
  renderTools,
} = ui;

const showDrawer = setupPhoneNavigation(applySidebar);
const actions = createActions({
  showDrawer,
  openPalette,
  closePalette,
  runPalette,
  pinChat,
  exportChat,
  pageControl,
  toggleProjects,
  voiceTyping,
  readAloud,
  forgetSignIn,
  browseStep,
  undoProjectEdit,
  moreProjectResults,
  startWork,
  resumeWork,
  updateWork,
  readSources,
  downloadResearch,
  continueReply,
  startPlan,
  previewProject,
  askCode,
  navigateCode,
  checkConditions,
  reviewPatch,
  importPatch,
  addPreviewStep,
  pauseWork,
  answerTask,
  saveChart,
  exportAnalysis,
  analyzeAttachment,
  joinTables,
  runJoin,
  editAttachment,
  openDesktop,
  desktopAction,
  openFolder,
  chooseFolder,
  forgetFolder,
  detachFolder,
  revokeCommands,
  previewPatch,
  downloadPatch,
  folderState,
  openConnectedApps,
  discoverApps,
  appOperation,
  openSchedules,
  editSchedule,
  taskAction,
  scheduleReceipt,
  quickPlugins,
  quickPermissions,
  quickToggle,
  selectToolPolicy,
  approveStep,
  approveChat,
  askAgain,
  denyStep,
  correctStep,
  browseEndpoint,
  toggleSidebar,
  newChat,
  toggleChatSearch,
  historyHit,
  branchChat,
  openPlugins,
  closePlugins,
  openProjectDialog,
  openSettings,
  closeDialog,
  settingsPress,
  openModelDialog,
  toggleComposerMenu,
  attachFiles,
  openExcerpts,
  pageExcerpts,
  reviewExcerpts,
  attachExcerpts,
  openSavedFiles,
  openChatDocuments,
  searchChatDocuments,
  attachSaved,
  reuseFile,
  downloadResult,
  previewText,
  copyPreview,
  openPluginsFromComposer,
  sendMessage,
  stopMessage,
  queueAction,
  pickCommand,
  openChat,
  toggleChatMenu,
  openRenameDialog,
  requestDeleteChat,
  selectProject,
  filterPlugins,
  togglePlugin,
  quickComputerScreenshot,
  openConnectDialog,
  refreshModelsFromInput,
  testConnection,
  rescanLocalModels,
  useLocalModel,
  testLocalModel,
  confirmRemoveLocalModel,
  pickModel,
  setAccent,
  exportChats,
  confirmDeleteAllChats,
  removeAttachment,
  pickMention,
  removeMention,
  copyCode,
  confirmAction,
  openAssistants,
  toggleTool,
  newAssistantChat,
  openAssistantDialog,
  requestDeleteAssistant,
  pickAssistantAvatar,
  openAssistantChat,
  openAssistantRenameDialog,
  requestDeleteAssistantChat,
  sendAssistantMessage,
  stopAssistantMessage,
  useAssistantSuggestion,
  clearGoal,
  stopReview,
  reviewChanges,
  fixFinding,
  dismissFinding,
  refreshDebug,
  copyDebugInfo,
  openAgent,
  closeAgent,
  agentRefresh,
  agentTab,
  agentMemoryAdd,
  agentPreference,
  agentLearned,
  agentTaskResume,
  agentMemoryDelete,
  agentMemoryApprove,
  agentMemoryReject,
  agentMemoryExport,
  agentSkillNew,
  agentSkillEdit,
  agentSkillSave,
  agentSkillCancel,
  agentSkillDelete,
  agentMcpNew,
  agentMcpEdit,
  agentMcpSave,
  agentMcpCancel,
  agentMcpDelete,
  agentMcpRefresh,
  agentMcpTest,
  agentTaskCreate,
  agentTaskCancel,
  agentTaskPatch,
  agentDraft,
  agentJobStop,
  agentTaskView,
  agentGatewaySave,
  agentGatewayRemove,
  agentGatewayPair,
  agentGatewayUnpair,
  agentSandboxSave,
  agentSandboxRun,
  agentPhoneAccess,
  agentPhoneCheck,
  agentPhoneCopy,
  agentDevicePair,
  agentDeviceToken,
  agentDeviceRevoke,
  webPair
});

// The PWA service worker is for browsers only. Electron already serves the
// app locally and its window does not need a cached shell.
function registerServiceWorker() {
  if (window.jarvisDesktop || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}
if (document.readyState === 'complete') registerServiceWorker();
else window.addEventListener('load', registerServiceWorker, { once: true });

init().catch((error) => {
  showToast(error.message || 'Jarvis could not start.', 'error');
}).finally(ready);
