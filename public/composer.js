import { createChatPermissions } from './chat-permissions.js';
import { showProjectRules } from './project-rules.js';
import { createFolderHistory } from './folder-history.js';
import { el, button, imgIcon } from './ui.js';
import { createRecentFolders } from './recent-folders.js';

const policies = {
  ask: { label: 'Ask each step', detail: 'Review every tool action before it runs.' },
  auto: { label: 'Auto-approve', detail: 'Let Muse Glimmer use enabled tools without asking in either chat. This session only.' },
  web: { label: 'Web only', detail: 'Allow web searches and page reads without asking. Block all other tools.' },
  off: { label: 'Chat only', detail: 'Block all tools. Your model can still receive and answer messages.' }
};

const stepNames = {
  analyze_table:'Analyze attached data',
  project_list:'List project files',project_search:'Search project source',project_read:'Read project file',
  project_patch:'Review changes on disk',project_test:'Run project tests',project_run:'Run a project command',
  project_output:'Read captured command output',
  project_shell:'Run a shell command',project_jobs:'Check background programs',
  project_preview:'Test an HTML page offline',
  project_app:'Start a project server and test the app',
  generate_image:'Create an image with Codex',
  find_app_actions:'Find connected app actions', call_app_action:'Run connected app action',
  create_schedule: 'Review scheduled task', list_schedules: 'List scheduled tasks',
  update_schedule: 'Review schedule change',
  browser_action: 'Browser action', run_javascript: 'Run isolated JavaScript', calculate: 'Calculate locally',
  sandbox_exec: 'Run a program in the sandbox',
  remember: 'Save a memory', recall: 'Search memories', forget: 'Forget a memory',
  load_skill: 'Load a skill', list_skills: 'List skills', search_chats: 'Search past chats',
  spawn_subagent: 'Start a subagent', list_subagents: 'List subagents', subagent_result: 'Read subagent result',
  convert_time:'Check time zones locally',
  list_files: 'List workspace files', read_file: 'Read workspace file', edit_file: 'Save an edited copy', edit_cells: 'Save an edited workbook', arrange_pdf: 'Arrange PDF pages', create_file: 'Create workspace file',
  web_search: 'Search the web', fetch_page: 'Read a web page',
  computer_find_app:'Find installed apps', computer_start_app:'Launch an installed app',
  computer_open:'Open a Windows app', computer_inspect:'Read window controls', computer_control:'Use a window control',
  computer_screenshot: 'Capture all screens', computer_windows: 'List open windows',
  computer_focus: 'Focus a window', computer_move: 'Move the pointer',
  computer_click: 'Click on this computer', computer_type: 'Type on this computer',
  computer_key: 'Press a keyboard shortcut'
};

export function createComposer(ui) {
  const { state, api, modelLabel, showToast } = ui;
  const byId = id => document.getElementById(id);
  const panel = byId('choice-panel');
  const search = byId('choice-search');
  const list = byId('choice-list');
  const note = byId('choice-note');
  let anchor = null;
  let busy = false;
  let view = '';
  let museId = null;
  let autoKey = null;
  const activeId = () => state.settings?.activeModel?.type === 'gguf' ? state.settings.activeModel.id : null;
  const museKey = () => museId && museId === activeId() && state.settings.toolPolicy === 'ask' ? autoKey : null;
  const policyId = () => museKey() ? 'auto' : state.settings?.toolPolicy || 'ask';
  const permissionLabel = () => (policies[policyId()] || policies.ask).label;

  function updateMuse(info) {
    const ready = info.museReady && info.id === activeId() ? info.id : null;
    if (ready === museId && (!autoKey || info.museAuto)) return;
    museId = ready;
    if (autoKey) {
      autoKey = null;
      showToast('Muse auto-approval ended.');
    }
    syncComposer();
    if (anchor && view === 'permissions') renderChoices();
  }
  // Keep both drafts uncluttered. Only the approval policy is always visible.
  const assistantMenu=byId('composer-menu').cloneNode(true);
  assistantMenu.id='assistant-menu';
  document.querySelector('.wa-composer').append(assistantMenu);
  const composers=document.querySelectorAll('.composer, .wa-composer');
  for (const box of composers) {
    const options=byId('composer-options').content.cloneNode(true);
    const switcher=options.querySelector('.choice-model').cloneNode(true);
    switcher.classList.replace('choice-model','composer-model-switch');
    box.querySelector('.composer-left').append(switcher,options.querySelector('.choice-permissions'));
    for(const item of options.querySelectorAll('button')){
      item.classList.add('menu-item');
      item.setAttribute('role','menuitem');
    }
    const menu=box.querySelector('.composer-menu');
    menu.insertBefore(options,menu.querySelector('[data-action="composer-plugins"]'));
  }

  function renderFolder() {
    const folder=state.codeFolder;
    if (folder?.id!==reviewedFolder) clearEdit();
    if (folder && (!museKey() || !state.tools?.some(t=>t.id==='project-files' && t.enabled))) folder.commandsTrusted=false;
    const trusted=!!folder?.commandsTrusted;
    byId('command-trust').hidden=!trusted;
    const supported=!!window.jarvisDesktop?.chooseFolder;
    byId('folder-path').textContent=folder?.path || 'No folder selected';
    byId('folder-examples').hidden=!folder;
    byId('folder-dialog').querySelector('[data-action="detach-folder"]').hidden=!folder;
    const choose=byId('folder-dialog').querySelector('[data-action="choose-folder"]');
    choose.textContent=folder?'Change folder':'Choose folder';
    choose.disabled=!supported;
    byId('folder-status').textContent=!supported?'Open the Jarvis desktop app to select a folder.':
      state.settings?.toolPolicy!=='ask' || !state.tools?.some(t=>t.id==='project-files' && t.enabled)
        ?'Choose Ask each step and enable Code folders in Plugins to use this tool.':'';
    for(const chip of document.querySelectorAll('.choice-folder')){
      chip.toggleAttribute('data-selected',!!folder);
      chip.toggleAttribute('data-trusted',trusted);
      chip.title=folder?'Code folder · '+folder.path+(trusted?' · Commands auto-approved':''):'Choose a code folder';
      chip.setAttribute('aria-label',chip.title);
      chip.querySelector('.choice-label').textContent=trusted?'Auto-run · '+folder.name:folder?.name||'Folder';
    }
  }

  const {renderRecent,forgetFolder}=createRecentFolders(ui);
  const {resetHistory,folderState}=createFolderHistory(ui);
  let reviewedFolder=null;
  const patchFile=byId('patch-file');
  patchFile.addEventListener('change',()=>patchFile.setCustomValidity(''));
  function clearPatchFile(){
    patchFile.value='';
    patchFile.setCustomValidity('');
    byId('patch-import').open=false;
  }
  byId('folder-dialog').addEventListener('close',clearPatchFile);
  let reviewRequest=0;
  const range=byId('folder-range');
  const undoButton=byId('folder-changes').querySelector('[data-action="undo-project-edit"]');
  const previewButton=byId('folder-changes').querySelector('[data-action="preview-patch"]');
  const downloadButton=byId('folder-changes').querySelector('[data-action="download-patch"]');
  let patchText='';
  function resetPatch() {
    patchText='';
    previewButton.textContent='Preview patch';
    previewButton.disabled=true;
    downloadButton.hidden=true;
    undoButton.hidden=false;
    byId('folder-diff').setAttribute('aria-label','Changes in selected edits, oldest first');
  }
  const question=byId('code-question');
  question.addEventListener('keydown',event=>{
    if(event.key==='Enter' && !event.isComposing){
      event.preventDefault();
      byId('folder-dialog').querySelector('[data-action=ask-code]').click();
    }
  });
  question.addEventListener('input',()=>question.setCustomValidity(''));
  function clearEdit() {
    reviewRequest++;
    resetPatch();
    range.replaceChildren();
    reviewedFolder=null;
    delete undoButton.dataset.editId;
    byId('folder-changes').hidden=true;
    byId('folder-diff').replaceChildren();
  }

  async function openFolder() {
    clearEdit();
    renderFolder();
    void showProjectRules(ui);
    ui.openDialog('folder-dialog');
    void renderRecent();
    resetHistory();
    await reviewEdits();
  }

  async function reviewEdits(editId) {
    const request=++reviewRequest;
    resetPatch();
    const folder=state.codeFolder;
    if (!folder || !window.jarvisDesktop?.latestEdit) return;
    undoButton.disabled=true;
    delete undoButton.dataset.editId;
    byId('folder-diff').replaceChildren();
    let edit;
    try { edit=await window.jarvisDesktop.latestEdit(folder.id,editId); }
    catch { edit=null; }
    if (request!==reviewRequest || state.codeFolder!==folder || !byId('folder-dialog').open) return;
    if (!edit) {
      if (editId) byId('folder-undo-info').textContent='The history changed. Reopen Folder to review the latest edits.';
      return;
    }
    reviewedFolder=folder.id;
    if (!editId) range.replaceChildren(...edit.choices.map(choice=>
      el('option',{text:choice.label,attrs:{value:choice.id}})));
    byId('folder-range-label').hidden=range.hidden=edit.count<2;
    undoButton.dataset.editId=edit.id;
    undoButton.disabled=!!edit.conflict || !!byId('folder-status').textContent;
    previewButton.disabled=!!edit.saved || !!edit.conflict || !window.jarvisDesktop.exportPatch;
    undoButton.textContent=edit.selected===1?'Undo latest edit':'Undo '+edit.selected+' edits';
    byId('folder-edit-label').textContent=(edit.selected===1?'Latest edit':'Oldest first')+' · '+edit.files+(edit.files===1?' file':' files');
    byId('folder-undo-info').textContent=edit.conflict || edit.note ||
      edit.count+(edit.count===1?' edit available':' edits available')+' to undo. Changes made by programs are under History.';
    const diff=byId('folder-diff');
    diff.scrollTop=0;
    // Color only the prefixes supplied by the server. Source stays plain text.
    for (const part of edit.preview.split('\n')) {
      const kind=part.startsWith('+')?'added':part.startsWith('-')?'removed':'heading';
      if (diff.lastElementChild?.className!==kind) diff.append(el('span',{className:kind}));
      diff.lastElementChild.append(part+'\n');
    }
    byId('folder-changes').hidden=false;
  }
  async function previewPatch(){
    const editId=undoButton.dataset.editId;
    if(previewButton.disabled || !editId || !reviewedFolder)return;
    if(patchText)return reviewEdits(editId);
    const request=++reviewRequest;
    const info=byId('folder-undo-info');
    previewButton.disabled=true;
    info.textContent='Preparing patch…';
    let result;
    try {result=await window.jarvisDesktop.exportPatch(reviewedFolder,editId)}
    catch {result={error:'Could not prepare a patch. Reopen Folder to try again.'}}
    if(request!==reviewRequest || !byId('folder-dialog').open)return;
    previewButton.disabled=false;
    if(result.error){info.textContent=result.error;return}
    patchText=result.patch;
    const diff=byId('folder-diff');
    diff.textContent=patchText;
    diff.scrollTop=0;
    diff.setAttribute('aria-label','Unified patch for download');
    byId('folder-edit-label').textContent='Patch · '+result.count+(result.count===1?' file':' files');
    info.textContent='Includes nearby source lines from the recorded edits. Check for private data before sharing.';
    previewButton.textContent='Back to edits';
    undoButton.hidden=true;
    downloadButton.hidden=false;
  }
  function downloadPatch(){
    if(!patchText || reviewedFolder!==state.codeFolder?.id || !byId('folder-dialog').open)return;
    const href=URL.createObjectURL(new Blob([patchText],{type:'text/plain;charset=utf-8'}));
    el('a',{attrs:{href,download:'Jarvis-changes.patch'}}).click();
    setTimeout(()=>URL.revokeObjectURL(href),30000);
  }
  byId('folder-dialog').addEventListener('close',clearEdit);
  range.addEventListener('change',()=>reviewEdits(range.value));

  async function chooseFolder(id) {
    const folder=await (id?window.jarvisDesktop.openRecentFolder(id):window.jarvisDesktop.chooseFolder());
    if(!folder)return;
    if(folder.error){byId('folder-status').textContent=folder.error;void renderRecent();return}
    useFolder(folder);
    void renderRecent();
  }

  // At start, and only when the owner turned it on. The desktop checks that.
  async function restoreFolder() {
    const folder=await window.jarvisDesktop?.restoreFolder?.().catch(()=>null);
    if(folder && !folder.error && !state.codeFolder)useFolder(folder);
  }

  function useFolder(folder) {
    if (state.codeFolder?.previewScope!==folder.previewScope) {
      byId('preview-path').value='index.html';
      byId('app-command').value='';
      byId('app-path').value='/';
    }
    question.value='';
    clearPatchFile();
    state.codeFolder=folder;
    renderFolder();
    void showProjectRules(ui);
    resetHistory();
    // A saved change can be undone right after the folder is connected again.
    if(byId('folder-dialog').open){clearEdit();void reviewEdits()}
  }

  async function detachFolder() {
    await window.jarvisDesktop.detachFolder(state.codeFolder?.id);
    question.value='';
    clearPatchFile();
    state.codeFolder=null;
    void showProjectRules(ui);
    renderFolder();
    resetHistory();
    void renderRecent();
  }

  function setCommandTrust(id,trusted) {
    if (!state.codeFolder || state.codeFolder.id!==id) return;
    state.codeFolder.commandsTrusted=trusted;
    renderFolder();
  }

  async function revokeCommands() {
    const id=state.codeFolder?.id;
    if (!id) return;
    await window.jarvisDesktop.revokeCommands(id);
    setCommandTrust(id,false);
    showToast('Jarvis will ask before running another command.');
  }

  let lastBrowserModel;
  function syncComposer() {
    const model = modelLabel();
    const current=state.settings?.activeModel;
    const browserModel=JSON.stringify([current,current?.type==='local' && [state.settings.baseUrl,state.settings.model]]);
    if (lastBrowserModel!==browserModel || ['off','web'].includes(state.settings?.toolPolicy)) ui.clearBrowserPreviews();
    lastBrowserModel=browserModel;
    if (activeId() !== museId) museId = null;
    if (!museKey()) autoKey = null;
    renderFolder();
    const policy = policies[policyId()] || policies.ask;
    const count = state.plugins.filter(p => p.enabled).length;
    for (const row of composers) {
      for(const modelButton of row.querySelectorAll('.choice-model,.composer-model-switch')){
        modelButton.querySelector('.choice-label').textContent = model;
        modelButton.title = 'Choose model · ' + model;
        modelButton.setAttribute('aria-label', modelButton.title);
      }
      const countNode = row.querySelector('.choice-count');
      countNode.textContent = count;
      countNode.hidden = count === 0;
      const permissionButton = row.querySelector('.choice-permissions');
      permissionButton.toggleAttribute('data-auto', Boolean(museKey()));
      permissionButton.querySelector('.choice-label').textContent = policyId()==='ask'?'Ask first':policy.label;
      permissionButton.title = 'Tool permissions · ' + policy.label;
      permissionButton.setAttribute('aria-label', permissionButton.title);
    }
  }

  function renderChoices() {
    if (view === 'permissions') {
      note.textContent = 'Applies to both chat modes and slash commands. Disabled tools stay off.';
      const choices = Object.entries(policies).filter(([id]) => id !== 'auto' || (museId && museId === activeId()));
      list.replaceChildren(...choices.map(([policy, { label, detail }]) => {
        const selected = policyId() === policy;
        return button('select-tool-policy', {
          className: 'policy-row', dataset: { policy }, attrs: { 'aria-pressed': String(selected) },
          children: [
            el('span', {}, [el('strong', { text: label }), el('small', { text: detail })]),
            el('span', { className: 'policy-mark', text: selected ? '✓' : '', attrs: { 'aria-hidden': 'true' } })
          ]
        });
      }));
      return;
    }
    const query = search.value.toLowerCase().trim();
    const items = [];
    for (const [group, label, entries] of [
      ['tool', 'Built-in tools', state.tools],
      ['plugin', 'Plugin catalog', state.plugins]
    ]) {
      const matches = entries.filter(p => (p.name + ' ' + p.description).toLowerCase().includes(query));
      if (!matches.length) continue;
      items.push(el('h4', { text: label }));
      for (const entry of matches) {
        items.push(button('quick-toggle', {
          className: 'quick-row', role: 'switch', title: entry.description,
          dataset: { id: entry.id, group }, attrs: { 'aria-checked': String(entry.enabled) },
          children: [imgIcon(entry.icon), el('span', { text: entry.name + (entry.linked ? ' · Linked' : '') }), el('i', { attrs: { 'aria-hidden': 'true' } })]
        }));
      }
    }
    if (!items.length) items.push(el('p', { className: 'dialog-note', text: 'No matches found.' }));
    list.replaceChildren(...items);
    note.textContent = 'Only linked apps can run. Link an account in Connected apps, then enable its switch.';
  }

  function hidePanel() {
    anchor?.setAttribute('aria-expanded', 'false');
    anchor = null;
    if (panel.matches(':popover-open')) panel.hidePopover();
  }

  function openPanel(target, next) {
    const wasOpen = target === anchor;
    hidePanel();
    if (wasOpen) return;
    anchor = target;
    view = next;
    byId('choice-apps').hidden = view !== 'plugins';
    search.hidden = view !== 'plugins';
    search.value = '';
    byId('choice-title').textContent = search.hidden ? 'Tool permissions' : 'Plugins and tools';
    renderChoices();
    permits.showPermits(view === 'permissions');
    target.setAttribute('aria-expanded', 'true');
    panel.showPopover();
    const origin=target.closest('.composer-menu')?.id;
    const rect = (origin?document.querySelector('[aria-controls="'+origin+'"]'):target).getBoundingClientRect();
    panel.style.left = Math.max(10, Math.min(rect.left, innerWidth - panel.offsetWidth - 10)) + 'px';
    panel.style.bottom = (innerHeight - rect.top + 8) + 'px';
    panel.style.maxHeight = Math.min(450, Math.max(140, rect.top - 20)) + 'px';
    if (search.hidden) list.querySelector('[aria-pressed="true"]')?.focus();
    else search.focus();
  }

  search.addEventListener('input', renderChoices);
  panel.popover = 'manual';
  for (const type of ['pointerdown', 'focusin']) {
    document.addEventListener(type, event => {
      if (anchor && !panel.contains(event.target) && !anchor.contains(event.target)) hidePanel();
    });
  }
  window.addEventListener('resize', hidePanel);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && anchor) {
      event.preventDefault();
      const menu=anchor.closest('.composer-menu');
      (menu?document.querySelector('[aria-controls="'+menu.id+'"]'):anchor).focus();
      hidePanel();
    }
  });

  async function quickToggle(target) {
    if (busy) return;
    const { group, id } = target.dataset;
    busy = true;
    try {
      if (group === 'tool') await ui.toggleTool(id);
      else await ui.togglePlugin(id, null);
      const entries = group === 'tool' ? state.tools : state.plugins;
      target.setAttribute('aria-checked', String(entries.find(item => item.id === id)?.enabled === true));
      syncComposer();
    } finally {
      busy = false;
    }
  }

  async function selectToolPolicy(policy) {
    if (busy || !Object.hasOwn(policies, policy)) return;
    if (policy === 'auto') {
      hidePanel();
      if (museKey() || !museId || activeId() !== museId) return;
      const id = museId;
      ui.openConfirm({
        title: 'Auto-approve Muse actions?',
        message: 'For new messages in both chats, Muse can use enabled tools without asking. It can edit files, control your PC, schedule tasks, send data through linked apps and use paid cloud services. Turn off any tools you don’t trust first. On the first project command you can also allow all commands for that folder. Switching models or restarting ends Auto-approve.',
        confirmLabel: 'Enable auto-approve',
        onConfirm: async () => {
          if (museId !== id || activeId() !== id) throw Error('Select Muse Glimmer and wait for it to load.');
          const result = await api('/api/muse-auto', { method: 'POST', body: { id } });
          state.settings = result.settings;
          autoKey = result.key;
          syncComposer();
          showToast('Auto-approve is on for Muse in both chats.');
        }
      });
      return;
    }
    busy = true;
    try {
      state.settings = await api('/api/settings', { method: 'PUT', body: { toolPolicy: policy } });
      autoKey = null;
      syncComposer();
      anchor?.focus();
      hidePanel();
    } catch (error) {
      note.textContent = error.message;
    } finally {
      busy = false;
    }
  }

  // Keep simultaneous requests distinct, even if both conversation modes are streaming.
  const dialog = byId('approval-dialog');
  const permits = createChatPermissions({ api, showToast, stepName: name => stepNames[name] || name });
  const queue = [];
  let current = null;
  const updatePanel=byId('approval-update');
  const correction=byId('approval-guidance');
  function sendingUpdate(busy) {
    for (const button of dialog.querySelectorAll('button')) button.disabled=busy;
    correction.disabled=busy;
  }

  async function correctStep() {
    const entry=current;
    if (!entry?.correct || correction.disabled) return;
    const text=correction.value.trim();
    if (!text) {correction.focus();return}
    sendingUpdate(true);
    try {
      await entry.correct(text);
      // The server also withdraws the step over the chat stream. Never
      // dismiss an unrelated request that may already have taken its place.
      if (current===entry) await settle(false,true);
    } finally {
      if (current===entry) sendingUpdate(false);
    }
  }

  function nextApproval() {
    if (current || !queue.length || dialog.open) return;
    current = queue.shift();
    sendingUpdate(false);
    updatePanel.hidden=!current.correct;
    updatePanel.open=false;
    correction.value='';
    const { step } = current;
    const { name, args, context } = step;
    dialog.classList.toggle('project-review',name.startsWith('project_'));
    byId('approval-name').textContent = stepNames[name] || (name.startsWith('mcp__') ? 'Call MCP tool ' + name.slice(5) : name);
    byId('approval-source').textContent = context ? context.model + ' · ' + context.chat : 'Requested from Jarvis';
    byId('approval-args').textContent = Object.entries(args || {}).map(([key, value]) => {
      const label = key.replaceAll('_', ' ').replace(/^./, ch => ch.toUpperCase());
      if (key==='changes') return '\n'+value;
      if (key==='steps' && Array.isArray(value)) return value.length?'Steps\n'+value.join('\n'):'Inspect the page without interacting';
      if (key==='inputs' || key==='scripts' || key==='control') return label+'\n'+JSON.stringify(value,null,2);
      return label + '  ' + (['content','code','find','replacement'].includes(key) ? '\n' + value : JSON.stringify(value));
    }).join('\n');
    byId('approval-args').hidden = !byId('approval-args').textContent;
    const caution = name === 'computer_screenshot' && context?.model === 'Codex agent'
      ? 'This will send your entire screen to the cloud model. ' : context ? 'The model may receive the result. ' : '';
    const scheduled = name === 'create_schedule' && !!args.repeat || name==='update_schedule';
    byId('approval-notice').textContent = scheduled
      ? 'Approving lets this exact task run automatically at the times shown. Pause or delete it in Schedules.'
      : caution + '“Allow once” applies only to this step.';
    if(name==='update_schedule')byId('approval-notice').textContent=(args.new_status==='Paused'?
      'This task will stay paused until you resume it.':'This updates one saved task. Check the time and repeat interval before approving.')+
      (context?.model==='Jarvis schedules'?'':' The selected model will receive the result.');
    if(name.startsWith('project_')){
      const direct=context?.model==='Jarvis code folders';
      byId('approval-notice').textContent=(name==='project_patch'?'This changes the listed files on disk. ':
        ['project_test','project_run','project_app','project_shell'].includes(name)?'Programs can change files outside this folder, use your accounts and access the network. ':'')+
        (name==='project_app'?'This starts a server, tests it in a fresh browser and stops it. Form submissions can change records. The page can exchange WebSocket messages with this server. Jarvis saves test steps, screenshots and output. ':'')+
        (direct?'The result stays in Jarvis.':'The selected model will receive the result. Review the folder and the action.');
    }
    if(name==='project_preview')byId('approval-notice').textContent=
      'Runs the project page and its scripts in a fresh offline browser. Jarvis saves the screenshot and results. Use test data only. '+
      (context?.model==='Jarvis code folders'?'The preview stays local.':'The selected model receives page text and test results.');
    if(['computer_windows','computer_control','computer_inspect'].includes(name)){
      byId('approval-notice').textContent=(name==='computer_control'?
        'Review the exact control and operation. This may change data or submit a form. ':
        'Window titles and visible labels can contain private information. ')+
        (context?'The selected model receives the result.':'The result stays in Jarvis.');
    }
    if(name==='computer_find_app')byId('approval-notice').textContent='Search the Windows app list. '+(context?'Matching names go to the selected model.':'Results stay in Jarvis.');
    if(name==='computer_start_app')byId('approval-notice').textContent='Check the exact Windows entry. Open only apps you recognize and trust.';
    const external = name==='call_app_action';
    if (name==='browser_action') byId('approval-notice').textContent=
      (args.action==='close_tab'?'Closing this tab discards its unsaved page state. ':'')+
      'All tabs in this chat share an isolated session that closes after 10 minutes of inactivity. Use public information only. '+
      (context?.model==='Jarvis browser'?'This command does not call a model.':'The selected model receives the active page text, control labels and tab hostnames.');
    if (name==='analyze_table') byId('approval-notice').textContent=
      'Jarvis will calculate locally and leave the original file unchanged. '+
      (context?.model==='Jarvis data analysis'?'No model will be called.':'The selected model receives the result.');
    if (name==='generate_image') byId('approval-notice').textContent=
      'Approving sends the displayed prompt and any listed reference image to Codex cloud. This uses your account allowance. The result stays in your image gallery.';
    if (name==='sandbox_exec') byId('approval-notice').textContent=
      (args.backend === 'Docker' ? 'This runs in a Docker container. ' : 'This program can access your PC’s files and network. ') +
      'Review the program, arguments and file contents.' + (context ? ' The selected model receives the result.' : '');
    if (name.startsWith('mcp__')) byId('approval-notice').textContent=
      'This calls an external MCP server with the shown arguments. Tools may read or change data in that service. Review the arguments; the result returns to Jarvis.';
    if (external) {
      byId('approval-notice').textContent = 'This will call the connected service using your account. Review all inputs, recipients and possible costs. '+
        (context && context.model!=='Jarvis apps' ? 'The selected model will receive the result.' : 'The result will appear in Jarvis.');
    }
    dialog.querySelector('[data-action="approve-step"]').textContent = name==='project_patch'?'Apply changes':name==='sandbox_exec'?'Run in sandbox':scheduled ? 'Approve schedule' : external?'Run this action':context?.forFolder?'Allow for this folder':'Allow once';
    dialog.showModal();
    byId('approval-args').scrollTop = 0;
    permits.showStep(step, current.deadline);
    // The window may be in the tray while a task waits for an answer.
    window.jarvisDesktop?.background?.('attention', step.target).catch(() => {});
  }

  function reviewStep(step, signal, correct) {
    return new Promise((resolve, reject) => {
      const entry = { step, resolve, reject, signal, correct };
      entry.cancel = () => {
        if (current === entry) return settle(false, true);
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        clearTimeout(entry.timeout);
        signal?.removeEventListener('abort', entry.cancel);
        resolve({ approved: false });
      };
      if (signal?.aborted) return entry.cancel();
      entry.deadline = Number.isFinite(step.expiresIn) ? Date.now() + step.expiresIn : step.expiresAt;
      entry.timeout = setTimeout(entry.cancel, Math.max(0, entry.deadline - Date.now()));
      signal?.addEventListener('abort', entry.cancel, { once: true });
      queue.push(entry);
      nextApproval();
    });
  }

  async function settle(approved, stale = false, remember = false) {
    const entry = current;
    if (!entry) return;
    current = null;
    correction.value='';
    clearTimeout(entry.timeout);
    permits.stopClock();
    entry.signal?.removeEventListener('abort', entry.cancel);
    if (dialog.open) dialog.close();
    try {
      const decision = stale ? { approved: false } : await api('/api/tool-approvals/' + entry.step.id, {
        method: 'POST', body: { approved, ...(remember && { remember }) }
      });
      entry.resolve(decision);
      if (decision.expired) showToast('This step expired.', 'error');
    } catch (error) {
      entry.reject(error);
    } finally {
      nextApproval();
    }
  }

  dialog.addEventListener('close', () => {
    if (current && !dialog.open) settle(false);
  });

  return {
    museKey, updateMuse, permissionLabel,
    forgetFolder,restoreFolder,
    openFolder,chooseFolder,detachFolder,revokeCommands,setCommandTrust,previewPatch,downloadPatch,folderState,
    syncComposer, reviewStep, correctStep, quickToggle, selectToolPolicy,
    quickPlugins: target => openPanel(target, 'plugins'),
    quickPermissions: target => openPanel(target, 'permissions'),
    approveStep: () => settle(true), denyStep: () => settle(false),
    approveChat: () => permits.canAllow() && settle(true, false, true), askAgain: permits.askAgain
  };
}
