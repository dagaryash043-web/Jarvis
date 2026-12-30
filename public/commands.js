import { createSkillCommands } from './skill-commands.js';
import { el, button, imgIcon } from './ui.js';
import { setMarkdown, setPlainText } from './markdown.js';
import { createDoctor } from './doctor.js';
import { createReview } from './review.js';

export function createCommands(ui, commands, aliases) {
  const { state, els, api, openDialog, showToast,
    updateSendButton, autoGrowPrompt, applyScreen, renderCurrentChat } = ui;

  function renderEnabledPlugins() {
    ui.syncComposer();
    els.enabledPlugins.replaceChildren(...state.plugins.filter(p => p.enabled).map(p =>
      el('span', { className: 'plugin-chip' }, [
        imgIcon(p.icon), el('span', { className: 'plugin-chip-name', text: p.name })
      ])
    ));
  }

  function renderTools() {
    els.toolsCount.textContent = state.tools.filter(tool => tool.enabled).length + ' enabled';
    els.toolsGrid.replaceChildren(...state.tools.map(tool => {
      const top = el('div', { className: 'plugin-card-top' }, [
        imgIcon(tool.icon), el('strong', { className: 'plugin-meta', text: tool.name }),
        button('toggle-tool', {
          role: 'switch', ariaLabel: tool.name, attrs: { 'aria-checked': String(tool.enabled) },
          className: 'switch' + (tool.enabled ? ' is-on' : ''), dataset: { id: tool.id },
          children: [el('span', { className: 'switch-knob' })]
        })
      ]);
      const card = el('section', { className: 'provider-card' }, [top, el('p', { className: 'dialog-note', text: tool.description })]);
      if (tool.id === 'computer-use') card.append(button('computer-screenshot', {
        className: 'secondary-button', label: 'Take screenshot', disabled: !tool.enabled
      }));
      return card;
    }));
  }

  async function toggleTool(id) {
    const tool = state.tools.find(t => t.id === id);
    if (!tool) return;
    const result = await api('/api/tools/' + id, { method: 'PATCH', body: { enabled: !tool.enabled } });
    Object.assign(tool, result);
    if (id==='browser' && !tool.enabled) ui.clearBrowserPreviews();
    if (id==='project-files' && !tool.enabled) ui.setCommandTrust(state.codeFolder?.id,false);
    renderTools();
  }

  function renderGoal() {
    for (const banner of [els.goalBanner,document.getElementById('assistant-goal-banner')]) {
      banner.hidden = !state.goal.active;
      const label=banner.querySelector('.goal-text');
      label.textContent=label.title=state.goal.active?.text || '';
    }
  }

  async function setGoal(text) {
    state.goal = await api('/api/goal', { method: 'PUT', body: { text } });
    renderGoal();
    showToast(state.goal.active ? 'Goal saved' : 'Goal cleared');
  }

  function result(title, text, markdown = false) {
    els.resultTitle.textContent = title;
    if (markdown) setMarkdown(els.resultBody, text);
    else setPlainText(els.resultBody, text);
    openDialog('result-dialog');
  }

  async function computer(args) {
    const data = await api('/api/computer/command', { method: 'POST', body: { args }, museKey: ui.museKey() });
    result('Computer Use', data.text || data.message || (data.url ? '' : JSON.stringify(data, null, 2)));
    if (data.url?.startsWith('/api/computer/screenshots/')) {
      els.resultBody.append(el('img', { attrs: { src: data.url, alt: 'Screenshot' } }));
    }
  }

  function copy(text) {
    return window.jarvisDesktop?.copyText ? window.jarvisDesktop.copyText(text) : navigator.clipboard.writeText(text);
  }

  const { runDoctor, doctorReport } = createDoctor(ui);
  const { openReview, ...reviewActions } = createReview(ui);
  async function refreshDebug() {
    void runDoctor();
    const [health, tools, accounts] = await Promise.all([api('/api/health'), api('/api/tools'), api('/api/accounts')]);
    const info = {
      app: health, platform: window.jarvisDesktop?.platform, versions: window.jarvisDesktop?.versions,
      model: ui.modelLabel(), type: state.settings.activeModel.type,
      tools: tools.tools.map(({ name, enabled }) => ({ name, enabled })),
      accounts: accounts.accounts.map(({ name, connected }) => ({ name, connected }))
    };
    els.debugBody.textContent = JSON.stringify(info, null, 2);
  }

  const { loadSkillCommands, turnCommand, compactChat, skillItems } = createSkillCommands(ui, commands, aliases);

  function hideCommands() {
    els.commandMenu.hidden = els.assistantCommandMenu.hidden = true;
  }

  function showCommands(prompt) {
    hideCommands();
    if (!/^\/[\w-]*$/.test(prompt.value)) return;
    const typed = prompt.value;
    void loadSkillCommands().then(() => { if (prompt.value === typed && document.activeElement === prompt) renderCommands(prompt); });
    renderCommands(prompt);
  }

  function renderCommands(prompt) {
    const menu = prompt === els.prompt ? els.commandMenu : els.assistantCommandMenu;
    const items = [...commands, ...skillItems()].filter(c => c.name.startsWith(prompt.value.slice(1).toLowerCase()));
    menu.replaceChildren(...items.map(c => button('pick-command', {
      className: 'menu-item', role: 'option', dataset: { command: c.name },
      children: [el('strong', { text: '/' + c.name }), el('span', { text: c.description })]
    })));
    menu.hidden = !items.length;
  }

  function pickCommand(name) {
    const prompt = state.screen === 'assistants' ? els.assistantPrompt : els.prompt;
    prompt.value = '/' + name + ' ';
    hideCommands();
    updateSendButton();
    autoGrowPrompt(prompt);
    prompt.focus();
  }

  async function chooseByName(value) {
    if (!value) return ui.openModelDialog();
    await ui.loadModelGroups();
    const choices = [
      { type: 'local', name: state.settings.model || 'Local model' },
      ...state.settings.cloudModels.map(m => ({ type: 'cloud', id: m.id, name: m.name })),
      ...state.localModels.map(m => ({ type: 'gguf', id: m.id, name: m.title })),
      ...state.accounts.filter(a => a.connected).map(a => ({ type: 'account', id: a.provider, name: a.name })),
      ...await ui.providerChoices()
    ].filter((item, i, list) => !item.id || list.findIndex(other => other.id === item.id) === i);
    const model = choices[Number(value) - 1] || choices.find(m => m.name.toLowerCase() === value.toLowerCase());
    if (!model) throw new Error('Unknown model. Use /model to see your choices.');
    await ui.chooseModelOption(model.type, model.id);
  }

  async function runCommand(text, assistant) {
    const [, raw, argument = ''] = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text) || [];
    const key = raw?.toLowerCase();
    const name = Object.hasOwn(aliases, key) ? aliases[key] : key;
    const chat = assistant ? state.currentAssistantChat : state.currentChat;
    switch (name) {
      case 'ocr': return ui.previewText();
      case 'files': return ui.openSavedFiles();
      case 'excerpts': return ui.openExcerpts(argument);
      case 'images': {
        const {images}=await api('/api/images');
        result('Image gallery',images.length?'':'No images yet. Type /image and a description in either chat.');
        for (const {name,created} of images) {
          const src='/api/images/'+encodeURIComponent(name);
          els.resultBody.append(el('div',{className:'image-entry'},[
            el('img',{className:'shot-result generated-image',attrs:{src,alt:'Generated on '+new Date(created).toLocaleString(),loading:'lazy'}}),
            el('a',{className:'file-result',text:'Download · '+new Date(created).toLocaleString(),attrs:{href:src+'?download=1',download:name}})
          ]));
        }
        return;
      }
      case 'folder': return ui.openFolder();
      case 'diff':
      case 'review': return openReview(name, argument, assistant);
      case 'apps': return ui.openConnectedApps();
      case 'schedules': return ui.openSchedules();
      case 'abilities': {
        const policy = state.settings.toolPolicy;
        const visible = state.tools.filter(t => t.enabled && policy !== 'off' && (policy !== 'web' || t.id === 'web-search'));
        const examples = {
          'web-search': 'Try /weather Mumbai or /aqi Delhi for Open-Meteo readings. With Muse, use Read sources for more detail or type /research followed by a question or public links.',
          images: '/image a watercolor of a blue paper boat on a lake',
          calculator: 'Check percentage changes, arithmetic and unit conversions. Try /calc 24 GiB to GB.',
          analysis: 'Attach a CSV, TSV or XLSX file. Use /analyze, /analyze sum Sales by Region where Channel=Retail or /analyze 2 line chart Sales by Month for the second table.',
          schedules: 'Remind me every weekday at 9 am to review my plan',
          'project-files': 'Use /folder to select your project. Try /code Where is loadSettings called? for local answers with line references, /run npm run build, /preview mobile index.html or /apptest node server.js.',
          workspace: 'Make an Excel spreadsheet with Apples 8 and Pears 3. Call it Fruits.xlsx.',
          browser: 'Use /browse https://example.com and the controls under the preview. Compare pages with New tab and /browse tab 1. Try /browse wait Results ready or /browse close to end the session.',
          code: 'Run JS: [17, 25].reduce((a, b) => a + b)',
          'computer-use': 'Use /desktop to see app controls, or ask Jarvis to open Calculator and use its buttons.'
        };
        const lines = [
          ui.modelLabel() + '  ·  ' + ui.permissionLabel(),
          'Use /work followed by a goal to let a local model check its work and continue. Use Send update to change a running task, or Pause and /resume in this chat.',
          'Attach a PDF or document, drop it into chat or paste a screenshot. Use /ocr to read text locally. On Windows, Muse can answer questions about text in screenshots and scans.',
          ...(state.codexInstalled ? ['For multi-step tasks or image analysis, choose Codex agent in the model picker. It uses your cloud account.'] : []),
          visible.length ? 'Available tools and example requests' : 'Tools are off. Check Plugins and the permission menu in the message box.',
          ...visible.map(t => t.name + '\n' + (examples[t.id] || t.description)),
          'Use /apps to manage app connections. Use /schedules to see scheduled tasks and results.',
          'Type /help for all commands.'
        ];
        return result('What Jarvis can do', lines.join('\n\n'));
      }
      case 'help': return result('Commands', commands.map(c => c.usage + '\n' + c.description).join('\n\n'));
      case 'about': return result('Jarvis', 'Desktop chat with local and cloud models, custom assistants and optional tools. Type /help to see commands.');
      case 'new': return assistant ? ui.newAssistantChat() : ui.newChat();
      case 'clear':
      case 'rename':
        if (!chat) throw new Error('Open a conversation first.');
        if (name === 'clear') return ui.requestDeleteChat(chat.id, assistant);
        return argument ? ui.renameChat(chat.id, argument, assistant) : ui.openRenameDialog(chat.id, assistant);
      case 'goal': return argument ? setGoal(argument) : result('Active goal', state.goal.active?.text || 'Set a goal with /goal <text>.');
      case 'debug': openDialog('debug-dialog'); return refreshDebug();
      case 'model': return chooseByName(argument);
      case 'settings': return ui.openSettings();
      case 'accounts': return ui.openSettings('providers');
      case 'plugins':
      case 'tools': return ui.openPlugins();
      case 'memory': return ui.openAgent('memory');
      case 'skills': return ui.openAgent('skills');
      case 'learn': return ui.draftSkill(chat, assistant);
      case 'compact': return compactChat(chat, assistant);
      case 'mcp': return ui.openAgent('mcp');
      case 'tasks': return ui.openAgent('tasks');
      case 'background': {
        if(!argument.trim())return ui.openAgent('tasks');
        const {started}=await api('/api/agent/tasks',{method:'POST',body:{objective:argument.trim(),tools:[],timeoutSeconds:300}});
        ui.watchAgentTasks(started);
        ui.showToast('Background task started. Open /tasks for progress.');
        return;
      }
      case 'gateways': return ui.openAgent('gateways');
      case 'sandbox': return ui.openAgent('sandbox');
      case 'devices': return ui.openAgent('devices');
      case 'assistant':
      case 'mode': {
        const value = argument.toLowerCase();
        if (value === 'chat') {
          state.screen = 'chat';
          applyScreen();
          renderCurrentChat();
          return els.prompt.focus();
        }
        if (!value || value === 'assistant') return ui.openAssistants();
        if (!state.assistants.length) await ui.loadAssistants();
        const person = state.assistants.find(a => a.name.toLowerCase() === value);
        if (!person) throw new Error('No assistant with that name.');
        return ui.openAssistants(person.id);
      }
      case 'export': return ui.exportChats();
      case 'theme':
        if (!['gold', 'sky', 'mint', 'rose'].includes(argument)) throw new Error('Choose gold, sky, mint or rose.');
        return ui.setAccent(argument);
      case 'temp':
      case 'maxtokens':
      case 'system': {
        const field = { temp: 'temperature', maxtokens: 'maxTokens', system: 'systemPrompt' }[name];
        // A model on this PC can have its own value, which then is the one in use.
        const { type, id } = state.settings.activeModel || {}, own = name !== 'system' && type === 'gguf' &&
          (await api('/api/local-models/' + id + '/settings').catch(() => null))?.answer[field];
        const now = typeof own === 'number' ? own : state.settings[field];
        if (!argument) return result(field, String(now || (now === 0 ? 0 : 'Not set')));
        const value = name === 'system' ? (argument === 'clear' ? '' : argument) : Number(argument);
        if (typeof own === 'number') {
          await api('/api/local-models/' + id + '/settings', { method: 'PUT', body: { answer: { [field]: value } } });
          return showToast('Saved for ' + ui.modelLabel());
        }
        state.settings = await api('/api/settings', { method: 'PUT', body: { [field]: value } });
        return showToast('Settings saved');
      }
      case 'search': return result('Web search', (await api('/api/search?q=' + encodeURIComponent(argument), { museKey: ui.museKey() })).text, true);
      case 'fetch': {
        const page = await api('/api/fetch-page', { method: 'POST', body: { url: argument }, museKey: ui.museKey() });
        return result(page.title || page.url, page.text);
      }
      case 'desktop': return ui.openDesktop();
      case 'computer': return computer(key === 'shot' ? 'screenshot' : argument);
      case 'stop': return assistant ? ui.stopAssistantMessage() : ui.stopMessage();
      case 'copy': {
        const message = chat?.messages.findLast(m => m.role === 'assistant' && m.content);
        if (!message) throw new Error('No reply to copy yet.');
        await copy(message.content);
        return showToast('Reply copied');
      }
      default: throw new Error('Unknown command. Type /help to see commands.');
    }
  }

  return { ...reviewActions, turnCommand, renderEnabledPlugins, renderTools, toggleTool, renderGoal, clearGoal: () => setGoal(''),
    quickComputerScreenshot: () => computer('screenshot'), refreshDebug,
    copyDebugInfo: async () => {
      if (!doctorReport()) throw new Error('Wait until the check is done.');
      await copy(doctorReport());
      showToast('Report copied');
    }, showCommands, hideCommands, pickCommand, runCommand };
}
