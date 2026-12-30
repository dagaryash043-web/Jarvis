import { el, button, imgIcon } from '../ui.js';
import { press, toggle, choice, field, radios, card, section, empty, search, row, explain, copy, waiting, count } from './parts.js';
import { SHORTCUTS } from './shortcuts.js';

// The pages that are mostly rows with one control each.
const look = window.jarvisLook;

// Saves a short text when the field is left or Enter is pressed.
function textFor(kit, id, key, options) {
  const input = field('settings-' + id, { value: kit.state.settings[key] ?? '', ...options });
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); input.blur(); input.focus(); } });
  input.addEventListener('change', async () => {
    const value = options?.type === 'number' ? Number(input.value) : input.value.trim();
    if (options?.check) {
      const problem = options.check(value, input.value);
      if (problem) { input.value = kit.state.settings[key]; explain(input, problem); return; }
    }
    if (value === kit.state.settings[key]) { explain(input, ''); return; }
    await kit.save({ [key]: value }, input);
    input.value = kit.state.settings[key];
  });
  return input;
}

export const general = {
  id: 'general', icon: 'general', title: 'General', note: 'How Jarvis greets you and what it always keeps in mind.',
  rows: {
    name: { title: 'Your name', note: 'Shown in the menu.', words: 'user profile' },
    instructions: { title: 'Instructions for every chat', note: 'For example: always answer in a short, friendly tone. Saved when you leave the box.', words: 'system prompt custom style' },
    start: { title: 'When Jarvis starts', note: 'Begin with an empty chat or go on where you stopped.', words: 'open launch last chat startup' },
    folder: { title: 'Open the last code folder at the start', note: 'Jarvis connects the folder you used last, without permission to run commands.', words: 'project reopen folder' }
  },
  render(kit, body) {
    const { settings } = kit.state;
    const box = el('textarea', { id: 'settings-system-prompt', className: 'set-input set-area', attrs: { rows: 5, maxlength: 8000, placeholder: 'No instructions yet' } });
    box.value = settings.systemPrompt || '';
    // Unlike other controls this one keeps the text after a failure. It may be long.
    box.addEventListener('change', () => { if (box.value.trim() !== kit.state.settings.systemPrompt) void kit.save({ systemPrompt: box.value }, box); });
    body.append(
      section('', card(
        kit.row('name', textFor(kit, 'user-name', 'userName', { max: 60 })),
        kit.row('start', choice('settings-start', [['new', 'New chat'], ['last', 'Last chat']], settings.startWith || 'new', async (value, node) => {
          if (!await kit.save({ startWith: value }, node)) node.value = kit.state.settings.startWith || 'new';
        })),
        'reopenFolder' in settings && kit.row('folder', kit.switchFor('folder', 'reopenFolder'))
      )),
      section('', card(kit.row('instructions', box, { wide: true }))));
  }
};

export const appearance = {
  id: 'appearance', icon: 'look', title: 'Appearance', note: 'Theme, text size, spacing and motion apply to this device only.',
  rows: {
    theme: { title: 'Theme', words: 'dark light black mode colour color' },
    accent: { title: 'Accent colour', note: 'Used for highlights and buttons on all your devices.', words: 'color gold sky mint rose' },
    text: { title: 'Text size', note: 'For chats, the message box and settings.', words: 'font bigger smaller zoom' },
    density: { title: 'Spacing', note: 'Compact shows more on the screen.', words: 'density compact' },
    motion: { title: 'Motion', note: 'Reduced turns off animations. System follows your Windows or phone setting.', words: 'animation reduced effects' }
  },
  render(kit, body) {
    const pick = (key, value) => {
      const stored = look.set(key, value);
      kit.saved(stored ? 'Saved' : 'Applies until you close this window');
    };
    const themes = [['black', 'Black'], ['dark', 'Dark'], ['light', 'Light'], ['system', 'System']].map(([key, label]) => {
      const input = el('input', { type: 'radio', className: 'set-radio', attrs: { name: 'set-theme', value: key } });
      input.checked = look.get('theme') === key;
      input.addEventListener('change', () => pick('theme', key));
      return el('label', { className: 'set-theme', dataset: { theme: key } }, [
        el('span', { className: 'set-theme-view', attrs: { 'aria-hidden': 'true' } }, [el('i'), el('b'), el('b'), el('u')]), el('span', { className: 'set-theme-name' }, [input, label])]);
    });
    const accents = ['gold', 'sky', 'mint', 'rose'].map(name => button('set-accent', {
      className: 'swatch swatch-' + name, dataset: { accent: name },
      children: [el('span', { className: 'swatch-dot', attrs: { 'aria-hidden': 'true' } }), el('span', { text: name[0].toUpperCase() + name.slice(1) })]
    }));
    const select = (key, options) => choice('settings-' + key, options, look.get(key), value => pick(key, value));
    body.append(
      section('Theme', el('div', { className: 'set-themes', dataset: { row: 'theme' }, attrs: { role: 'radiogroup', 'aria-label': 'Theme' } }, themes)),
      section('', card(
        kit.row('accent', el('div', { className: 'swatch-row', attrs: { role: 'group', 'aria-label': 'Accent colour' } }, accents), { wide: true }),
        kit.row('text', select('text', [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large'], ['larger', 'Very large']])),
        kit.row('density', select('density', [['comfortable', 'Comfortable'], ['compact', 'Compact']])),
        kit.row('motion', select('motion', [['system', 'System'], ['full', 'Full'], ['reduced', 'Reduced']])))));
    kit.ui.renderSwatches();
  }
};

export const background = {
  id: 'background', icon: 'bell', title: 'Notifications and background', note: 'Schedules, phone chats and work in progress only run while Jarvis is open or in the tray.',
  rows: {
    finished: { title: 'Tell me when a reply is ready', note: 'Shows a Windows notice when work finishes while you do something else.', words: 'notification notify alert finish' },
    awake: { title: 'Keep the PC awake while Jarvis works', note: 'The screen may still turn off. The PC can sleep again when the work is done.', words: 'sleep standby' },
    close: { title: 'When I close the window', note: 'In the tray, Jarvis keeps schedules and phone chats going.', words: 'tray quit exit keep running' },
    login: { title: 'Start in the tray when I sign in', words: 'autostart boot startup login windows' },
    gpu: { title: 'Free the GPU after 10 idle minutes in the tray', note: 'A local model loads again when it is needed, which can take a minute. Freeing it also ends Auto-approve.', words: 'graphics memory vram release' }
  },
  render(kit, body) {
    const { settings } = kit.state, desktop = window.jarvisDesktop?.background, alive = kit.visit();
    const closing = choice('background-close', [['ask', 'Ask me'], ['on', 'Keep running in the tray'], ['off', 'Quit Jarvis']], settings.keepRunning || 'ask',
      async (value, node) => { if (!await kit.save({ keepRunning: value }, node)) node.value = kit.state.settings.keepRunning || 'ask'; });
    const login = toggle('background-login', false, async (wanted, node) => {
      explain(node, '');
      try {
        const info = await desktop('login', wanted);
        if (info.startAtLogin !== wanted) { kit.failed(node, 'Windows did not accept this change. Check Startup apps in Windows settings.'); return false; }
        // Starting hidden only makes sense when Jarvis may stay in the tray.
        if (!wanted || kit.state.settings.keepRunning === 'on') kit.saved();
        else if (await kit.save({ keepRunning: 'on' }, node)) closing.value = 'on';
        return true;
      } catch (error) { kit.failed(node, error.message); return false; }
    });
    login.id = 'background-login';
    const loginRow = kit.row('login', login);
    loginRow.id = 'background-login-row';
    loginRow.hidden = true;
    body.append(
      ('notifyFinished' in settings || 'stayAwake' in settings) && section('While Jarvis works', card(
        'notifyFinished' in settings && kit.row('finished', kit.switchFor('finished', 'notifyFinished')),
        'stayAwake' in settings && kit.row('awake', kit.switchFor('awake', 'stayAwake')))) || '',
      section('Window and tray', card(kit.row('close', closing), loginRow, kit.row('gpu', kit.switchFor('gpu', 'releaseGpu')))));
    kit.ui.background.open().then(info => {
      if (!alive()) return;
      loginRow.hidden = !info.canStartAtLogin;
      login.setAttribute('aria-checked', String(info.startAtLogin === true));
    });
  }
};

export const shortcuts = {
  id: 'shortcuts', icon: 'keys', title: 'Shortcuts', note: 'What the keyboard can do. On a Mac, use Cmd instead of Ctrl.', words: 'keyboard keys hotkeys',
  render(kit, body) {
    const list = el('div', { className: 'set-stack' });
    const draw = text => {
      const wanted = text.trim().toLowerCase();
      const groups = SHORTCUTS.map(({ group, items }) => [group, items.filter(([what, ...keys]) => (what + ' ' + keys.map(k => k.join('+')).join(' ')).toLowerCase().includes(wanted))]).filter(([, items]) => items.length);
      list.replaceChildren(...groups.length ? groups.map(([group, items]) => section(group, card(...items.map(([what, ...keys]) =>
        el('div', { className: 'set-row is-short' }, [el('div', { className: 'set-row-title', text: what }),
          el('div', { className: 'set-keys' }, keys.map(combo => el('span', {}, combo.map(key => el('kbd', { text: key })))))]))))) : [empty('No shortcut matches.')]);
    };
    body.append(search('shortcut-search', 'Find a shortcut', draw).box, list);
    draw('');
  }
};

const LEVELS = [
  ['auto', 'Automatic', 'As long as the message needs, with room left for the answer. Best for most people.'],
  ['low', 'Short', 'Thinks very little. Quicker, but can slip in logic and counting.'],
  ['medium', 'Medium', 'A balance between speed and care.'],
  ['high', 'Long', 'Slowest and most careful. Good for hard problems, code and maths.']
];

export const answers = {
  id: 'answers', icon: 'answers', title: 'Answers', note: 'How models think and how long they write.',
  rows: {
    thinking: { title: 'Thinking before an answer', words: 'reasoning effort level speed' },
    temperature: { title: 'Temperature', note: 'From 0 to 2. Low values are predictable, high values are more surprising. 0.7 suits most chats. A model on this PC can have its own under Models.', words: 'variety creative random' },
    length: { title: 'Longest reply', note: 'In tokens, from 1 to 32768. 1,000 tokens are about 750 words.', words: 'max tokens reply length' },
    helper: { title: 'Image helper for local models', note: 'Local GGUF models can only read text in pictures. The model you choose here also describes what a picture shows. Pictures you attach to a local chat are then sent to it.', words: 'vision picture photo' },
    voice: { title: 'Read replies aloud', words: 'voice speech speak sound' }
  },
  render(kit, body) {
    const { settings } = kit.state, alive = kit.visit();
    const helper = choice('vision-model', [], '', async (value, node) => {
      if (!await kit.save({ visionModel: value || null }, node)) node.value = kit.state.settings.visionModel || '';
    });
    const fill = more => {
      const options = [['', 'None, read text only'], ...(settings.cloudModels || []).map(item => [item.id, item.name]), ...more.map(item => [item.id, item.name + ' · ' + item.providerName])];
      const current = kit.state.settings.visionModel;
      if (current && !options.some(([id]) => id === current)) options.push([current, kit.ui.nameOfModel(current)]);
      helper.replaceChildren(...options.map(([value, text]) => el('option', { text, attrs: { value } })));
      helper.value = current || '';
    };
    fill([]);
    kit.api('/api/model-picker').then(({ models }) => { if (alive()) fill(models.filter(item => item.shown && item.input?.includes('image')).slice(0, 200)); }, () => {});
    const voice = choice('voice-replies', [['voice', 'When I speak my message'], ['always', 'Always'], ['never', 'Never']], 'voice', () => kit.saved());
    const voiceNote = el('p', { id: 'voice-status', className: 'set-row-note' });
    const voiceRow = kit.row('voice', voice);
    voiceRow.firstChild.append(voiceNote);
    body.append(
      section(this.rows.thinking.title, el('div', { className: 'set-card', dataset: { row: 'thinking' }, attrs: { role: 'radiogroup', 'aria-label': this.rows.thinking.title } },
        radios('set-thinking', LEVELS, settings.thinking || 'auto', async (value, input) => {
          if (!await kit.save({ thinking: value }, input)) body.querySelector('[name="set-thinking"][value="' + (kit.state.settings.thinking || 'auto') + '"]').checked = true;
        }))),
      section('Style and length', card(
        kit.row('temperature', textFor(kit, 'temperature', 'temperature', { type: 'number', className: 'is-short', min: 0, max: 2, step: 0.1, inputmode: 'decimal',
          check: (value, raw) => !raw.trim() || !Number.isFinite(value) || value < 0 || value > 2 ? 'Temperature must be between 0 and 2.' : '' })),
        kit.row('length', textFor(kit, 'max-tokens', 'maxTokens', { type: 'number', className: 'is-short', min: 1, step: 1, inputmode: 'numeric',
          check: value => !Number.isInteger(value) || value < 1 || value > 32768 ? 'Max tokens must be a whole number between 1 and 32768.' : '' })))),
      section('Pictures and voice', card(kit.row('helper', helper), voiceRow)));
    kit.ui.voiceSettings();
  }
};

export const tools = {
  id: 'tools', icon: 'shield', title: 'Tools and permissions', note: 'What Jarvis may do while it answers. Applies to both chats and to slash commands.',
  rows: {
    policy: { title: 'Permission', words: 'approve ask allow web only chat only policy' },
    builtin: { title: 'Built-in tools', words: 'search computer use browser files images calculator sandbox switch' },
    plugins: { title: 'Plugins', words: 'github notion gmail switch enable catalog' },
    apps: { title: 'Connected apps', note: 'Link the accounts that plugins use, through your Codex sign-in.', words: 'link account' },
    mcp: { title: 'MCP servers', note: 'Add tools from other programs and services.', words: 'server protocol' },
    skills: { title: 'Skills and memory', note: 'Saved ways of working and facts Jarvis remembers.', words: 'skill memory' },
    sandbox: { title: 'Sandbox', note: 'Where Jarvis runs programs it writes.', words: 'docker wsl' }
  },
  render(kit, body) {
    const { ui, state } = kit;
    const auto = ui.permissionLabel?.() === 'Auto-approve';
    const setPolicy = async (value, input) => {
      if (!await kit.save({ toolPolicy: value }, input)) body.querySelector('[name="set-policy"][value="' + (state.settings.toolPolicy || 'ask') + '"]').checked = true;
      else ui.syncComposer();
    };
    const policy = el('div', { className: 'set-card', dataset: { row: 'policy' }, attrs: { role: 'radiogroup', 'aria-label': 'Permission' } }, radios('set-policy', [
      ['ask', 'Ask each step', 'You review every action before it runs.'],
      ['web', 'Web only', 'Searches and reads pages without asking. All other tools are blocked.'],
      ['off', 'Chat only', 'All tools are blocked. Models can still answer.']
    ], state.settings.toolPolicy || 'ask', setPolicy));
    const open = (label, run) => press('open', () => { kit.close(); return run(); }, { label: 'Open', ariaLabel: 'Open ' + label });
    const switches = (id, entries, flip) => entries.map(entry => row({ id: id + '-' + entry.id, title: [entry.icon && imgIcon(entry.icon), entry.name], note: entry.description },
      [toggle('switch-' + id, entry.enabled, async (wanted, node) => {
        await kit.attempt(() => flip(entry.id), node, '');
        const now = (id === 'tool' ? state.tools : state.plugins).find(item => item.id === entry.id)?.enabled;
        if (now === wanted) kit.saved();
        return now === wanted;
      }, { dataset: { id: entry.id } })]));
    const list = el('div', { className: 'set-card' });
    const draw = text => {
      const wanted = text.trim().toLowerCase(), found = state.plugins.filter(item => (item.name + ' ' + item.category + ' ' + item.description).toLowerCase().includes(wanted));
      list.replaceChildren(...found.length ? switches('plugin', found, id => ui.togglePlugin(id, null)) : [empty('No plugin matches.')]);
    };
    draw('');
    const builtin = section('Built-in tools', card(...switches('tool', state.tools, id => ui.toggleTool(id))));
    builtin.dataset.row = 'builtin';
    const plugins = section('Plugins', search('settings-plugin-search', 'Find a plugin', draw).box, list);
    plugins.dataset.row = 'plugins';
    body.append(
      section('Permission', auto && el('p', { className: 'set-callout' }, ['Auto-approve is on for Muse until you switch models or restart Jarvis. ',
        press('ask-again', async node => { if (await kit.save({ toolPolicy: 'ask' }, node)) kit.again(); }, { label: 'Ask again before each step' })]),
      policy, empty('Auto-approve for Muse Glimmer is offered in the message box while that model is loaded.')),
      builtin, plugins,
      section('More', card(
        kit.row('apps', open('connected apps', () => ui.openConnectedApps())), kit.row('mcp', open('MCP servers', () => ui.openAgent('mcp'))),
        kit.row('skills', open('skills', () => ui.openAgent('skills'))), kit.row('sandbox', open('sandbox', () => ui.openAgent('sandbox'))))));
  }
};

export const devices = {
  id: 'devices', icon: 'phone', title: 'Phone and devices', note: 'Use Jarvis from your phone or another browser.', words: 'pair pairing code android tailscale token remote cli mobile',
  render(kit, body) {
    const status = el('p', { className: 'status-line agent-status', attrs: { role: 'status' } });
    const place = el('div', { className: 'agent-panel set-devices' });
    body.append(status, place);
    void kit.ui.showDevices({ panel: place, status });
  },
  leave: kit => { void kit.ui.showDevices(null); }
};

// The size of the saved states of code folders, and a button to delete them.
function folderHistory(kit) {
  const alive = kit.visit(), size = el('span', { className: 'set-row-note', text: 'Reading…', attrs: { role: 'status' } });
  const show = ({ bytes, states }) => {
    if (!alive()) return;
    size.textContent = states || bytes ? (bytes < 1e6 ? Math.ceil(bytes / 1e3) + ' KB' : (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + ' MB') + ' · ' + count(states, 'state') : 'Empty';
    remove.disabled = !bytes;
  };
  const remove = press('delete-folder-history', node => kit.ui.openConfirm({
    title: 'Delete the folder history?', message: 'Your folders stay as they are. Earlier states can no longer be restored.',
    onConfirm: () => kit.attempt(async () => show(await kit.api('/api/folder-history', { method: 'DELETE' })), node, 'Deleted')
  }), { label: 'Delete', className: 'set-button is-danger', ariaLabel: 'Delete the folder history', disabled: true });
  kit.api('/api/folder-history').then(show, () => { if (alive()) size.textContent = 'Not available'; });
  return [size, remove];
}

export const data = {
  id: 'data', icon: 'data', title: 'Data', note: 'Everything stays on the PC that runs Jarvis.',
  rows: {
    export: { title: 'Export chats', note: 'Download all standard chats in one JSON file.', words: 'backup download save' },
    memory: { title: 'Saved memories', note: 'Review, export or delete what Jarvis remembers about you.', words: 'memory facts' },
    remove: { title: 'Delete all chats', note: 'Permanently removes all standard chats. Assistant conversations are kept separately.', words: 'erase clear remove' },
    where: { title: 'Where it is stored', note: 'Chats are JSON files in data/chats next to the app. Settings and plugin switches are in data too, and the history of code folders in data/checkpoints. Keys and sign-ins are kept apart and are never shown again.', words: 'folder location storage files' },
    history: { title: 'Folder history', note: 'Saves the files of a code folder on this PC before Jarvis edits them or runs a program, so you can go back. Keeps the newest 20 states per folder for at most 14 days.', words: 'undo restore checkpoint rollback states' },
    historySize: { title: 'Stored folder history', note: 'The oldest states go first when it reaches 500 MB.', words: 'size space disk delete checkpoints' },
    sites: { title: 'Saved website sign-ins', note: 'Encrypted for your account on this PC. Add one with Sign in on a page Jarvis has open.', words: 'login cookies browser' }
  },
  render(kit, body) {
    const card = el('div', { id: 'signin-card' }), list = el('div', { id: 'signin-list', className: 'set-stack' });
    card.hidden = true;
    card.append(kit.row('sites', list, { wide: true }));
    body.append(section('Chats', el('div', { className: 'set-card' }, [
      kit.row('export', button('export-chats', { className: 'set-button', label: 'Export JSON' })),
      kit.row('memory', press('open', () => { kit.close(); return kit.ui.openAgent('memory'); }, { label: 'Open', ariaLabel: 'Open saved memories' })),
      kit.row('remove', button('delete-all-chats', { className: 'set-button is-danger', label: 'Delete all' }))])),
    section('Storage', el('div', { className: 'set-card' }, [kit.row('where'), kit.row('history', kit.switchFor('folder-history', 'folderHistory')),
      kit.row('historySize', folderHistory(kit)), card])));
    void kit.ui.showSignIns();
  }
};

export const about = {
  id: 'about', icon: 'about', title: 'About', rows: {
    version: { title: 'Jarvis', words: 'version update' },
    engine: { title: 'Model engine', words: 'llama.cpp gpu vulkan cuda runtime' },
    check: { title: 'Check Jarvis', note: 'Looks at the model, tools and connections and says what to do if something is wrong. Also available as /debug.', words: 'doctor health problem repair test' },
    diagnostics: { title: 'Diagnostics', note: 'Versions, tools and connection names. It contains no keys and no chats.', words: 'debug report support error' }
  },
  render(kit, body) {
    const alive = kit.visit(), view = el('pre', { className: 'set-code', attrs: { tabindex: 0, 'aria-label': 'Diagnostics' } });
    const holder = card(waiting('Reading versions…'));
    body.append(section('', holder));
    diagnose(kit).then(info => {
      if (!alive()) return;
      const engine = info.engine;
      view.textContent = JSON.stringify(info, null, 2);
      const about = (id, note, control) => { const node = kit.row(id, control); node.querySelector('.set-row-note')?.remove(); node.firstChild.append(el('p', { className: 'set-row-note', text: note })); return node; };
      holder.replaceChildren(
        about('version', ['Version ' + (info.version || 'unknown'), info.versions?.electron && 'Electron ' + info.versions.electron].filter(Boolean).join(' · ')),
        about('engine', [engine.backend && 'llama.cpp with ' + engine.backend, engine.devices, 'Current model: ' + info.model].filter(Boolean).join(' · ')),
        kit.row('check', press('open', () => { kit.ui.openDialog('debug-dialog'); return kit.ui.refreshDebug(); }, { label: 'Check now' })),
        kit.row('diagnostics', press('copy-diagnostics', node => kit.attempt(() => copy(view.textContent), node, 'Copied'), { label: 'Copy' })));
      body.append(section('What is copied', view));
    });
  }
};

async function diagnose({ api, ui, state }) {
  const [health, gpu, tools, services] = (await Promise.allSettled([api('/api/health'), api('/api/gpu'), api('/api/tools'), api('/api/providers')])).map(result => result.value || {});
  return {
    app: 'Jarvis', version: health.version, platform: window.jarvisDesktop?.platform || 'browser', versions: window.jarvisDesktop?.versions,
    model: ui.modelLabel(), type: state.settings.activeModel?.type, codexInstalled: health.codexInstalled,
    engine: { backend: gpu.backend, devices: (gpu.devices || []).join(', ') || undefined, gpuLayers: gpu.gpuLayers, contextSize: gpu.contextSize, phase: gpu.phase },
    tools: (tools.tools || []).filter(item => item.enabled).map(item => item.name),
    providers: (services.providers || []).filter(item => item.connection).map(item => item.name)
  };
}
