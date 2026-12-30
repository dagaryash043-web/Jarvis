import { el, button } from './ui.js';

// Agent Hub controller: memory, skills, MCP servers, background tasks,
// messaging gateways, sandbox and paired devices. Secrets are write-only in
// this UI; the API never returns saved tokens or passwords.

const TABS = ['memory', 'skills', 'mcp', 'tasks', 'gateways', 'sandbox', 'devices'];
const TAB_LABEL = {
  memory: 'Memory', skills: 'Skills', mcp: 'MCP', tasks: 'Subagents',
  gateways: 'Gateways', sandbox: 'Sandbox', devices: 'Devices'
};
const ENDPOINTS = {
  memory: '/api/agent/memory', skills: '/api/agent/skills', mcp: '/api/agent/mcp',
  tasks: '/api/agent/tasks', gateways: '/api/agent/gateways',
  sandbox: '/api/agent/sandbox', devices: '/api/agent/devices'
};
const MEMORY_TYPES = [
  ['profile', 'Profile'], ['preference', 'Preference'], ['project', 'Project'], ['fact', 'Fact']
];
const SUBAGENT_TOOLS = [
  ['web_search', 'Online search'], ['fetch_page', 'Read web page'], ['list_files', 'List workspace files'],
  ['read_file', 'Read workspace file'], ['recall', 'Search memories'], ['list_skills', 'List skills'],
  ['load_skill', 'Load a skill'], ['calculate', 'Calculator'], ['convert_time', 'Time converter'],
  ['run_javascript', 'Sandboxed JavaScript (tables only)']
];
const GATEWAY_FIELDS = {
  telegram: [{ key: 'token', label: 'Bot token', secret: true, type: 'password' }],
  discord: [{ key: 'token', label: 'Bot token', secret: true, type: 'password' }],
  slack: [
    { key: 'botToken', label: 'Bot token (xoxb-...)', secret: true, type: 'password' },
    { key: 'appToken', label: 'App-level token (xapp-...)', secret: true, type: 'password' }
  ],
  signal: [{ key: 'number', label: 'Signal phone number (+...)', secret: true, type: 'text' }],
  email: []
};

const byId = id => document.getElementById(id);
const lines = value => String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);

function labelled(label, control, id, hint = '') {
  const wrap = el('label', { className: 'field agent-field', attrs: { for: id } }, [
    el('span', { text: label }), control
  ]);
  if (hint) wrap.append(el('small', { className: 'agent-hint', text: hint }));
  return wrap;
}

function input(id, { type = 'text', value = '', placeholder = '', max = 500, min, maxNum, step } = {}) {
  const node = el('input', {
    className: 'text-input', id,
    attrs: { type, placeholder, autocomplete: 'off', spellcheck: 'false', maxlength: type === 'number' ? false : max,
      min, max: maxNum, step }
  });
  node.value = value ?? '';
  return node;
}

function textarea(id, { value = '', placeholder = '', rows = 4, max = 4000 } = {}) {
  const node = el('textarea', {
    className: 'text-input agent-text-area', id, attrs: { rows, placeholder, maxlength: max, spellcheck: 'false' }
  });
  node.value = value ?? '';
  return node;
}

function select(id, options, value, label) {
  const node = el('select', { className: 'text-input select-input', id, attrs: { 'aria-label': label || '' } });
  for (const [optionValue, text] of options) {
    node.append(el('option', { text, attrs: { value: optionValue } }));
  }
  node.value = value ?? '';
  return node;
}

function checkbox(id, label, checked = false, attrs = {}) {
  const box = el('input', { id, attrs: { type: 'checkbox', ...attrs } });
  box.checked = Boolean(checked);
  return el('label', { className: 'agent-check', attrs: { for: id } }, [box, el('span', { text: label })]);
}

function chip(text, tone = '') {
  return el('span', { className: 'agent-chip' + (tone ? ' is-' + tone : ''), text });
}

function card(title, chips = [], body = []) {
  const head = el('div', { className: 'agent-card-head' }, [
    el('div', { className: 'agent-card-title' }, [el('h4', { text: title }), ...chips])
  ]);
  return el('article', { className: 'agent-card' }, [head, ...body]);
}

function empty(text) {
  return el('p', { className: 'empty-hint agent-empty', text });
}

function sectionHead(title, note, actions = []) {
  return el('div', { className: 'agent-section-head' }, [
    el('div', {}, [el('h3', { text: title }), el('p', { className: 'agent-note', text: note })]),
    actions.length ? el('div', { className: 'agent-actions' }, actions) : null
  ]);
}

export function createAgent(ui) {
  let activeTab = 'memory';
  let loadSeq = 0;
  let pollTimer = null;
  const cache = {};
  let editingSkill = null;
  let editingMcp = null;
  let selectedTaskId = null;
  let taskDetail = null;
  let pairCodes = {};
  let devicePairing = null;
  let issuedToken = '';
  let phone = null;
  let lastSandboxRun = null;
  let sandboxBusy = false;
  let backgroundTimer, watching=0;
  const pendingTasks = new Set();
  async function watchAgentTasks(started=[]) {
    const serial=++watching;
    clearTimeout(backgroundTimer);
    for (const task of started) pendingTasks.add(task.id);
    try {
      const {tasks}=await ui.api('/api/agent/tasks');
      if(serial!==watching)return;
      const active=tasks.filter(t=>['queued','running'].includes(t.status));
      const completed=tasks.filter(t=>pendingTasks.has(t.id) && !active.includes(t));
      pendingTasks.clear();
      for(const t of active)pendingTasks.add(t.id);
      const badge=byId('background-tasks');
      badge.hidden=!active.length;
      badge.textContent=active.length+' background task'+(active.length===1?'':'s');
      if(completed.length && (ui.state.screen!=='agent'||activeTab!=='tasks')){
        toast(completed.length===1?'Task '+completed[0].status+' · Open /tasks for details':'Tasks finished · Open /tasks for details');
      }
    }catch{ /* Ignore a temporary disconnect. */ }
    if(serial===watching && pendingTasks.size)backgroundTimer=setTimeout(()=>watchAgentTasks(),3500);
  }
  let statusText = '';

  // Settings > Phone and devices lends this file its own place for the Devices tab.
  let host = null, hubTab = 'memory';
  const shown = () => Boolean(host) || ui.state.screen === 'agent';
  const panel = () => host?.panel || byId('agent-panel');
  function setStatus(text, kind = '') {
    statusText = text || '';
    const node = host?.status || byId('agent-status');
    if (!node) return;
    node.textContent = statusText;
    node.className = 'status-line agent-status' + (text ? ' is-' + (kind || 'loading') : '');
  }
  function toast(text, tone = '') {
    ui.showToast?.(text, tone);
  }
  function syncTabs() {
    for (const tab of TABS) {
      const node = byId('agent-tab-' + tab);
      if (!node) continue;
      const active = tab === activeTab;
      node.setAttribute('aria-selected', String(active));
      node.tabIndex = active ? 0 : -1;
      node.classList.toggle('is-active', active);
    }
    if (panel()) panel().setAttribute('aria-labelledby', 'agent-tab-' + activeTab);
  }

  function clearPoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function scheduleTaskPoll() {
    clearPoll();
    if (!shown() || activeTab !== 'tasks') return;
    const tasks = cache.tasks?.tasks || [];
    if (!tasks.some(task => task.status === 'queued' || task.status === 'running')) return;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (!shown() || activeTab !== 'tasks') return;
      try { await loadTab('tasks', { quiet: true, poll: true }); } catch { /* next poll */ }
    }, 2500);
  }

  async function loadTab(tab, { quiet = false, poll = false } = {}) {
    if (!ENDPOINTS[tab]) return;
    if (!quiet) setStatus('Loading ' + TAB_LABEL[tab] + '...');
    const seq = ++loadSeq;
    try {
      const result = await ui.api(ENDPOINTS[tab]);
      if (seq !== loadSeq || activeTab !== tab || !shown()) return;
      if (tab === 'tasks' && selectedTaskId) {
        const id = selectedTaskId;
        const detail = await ui.api('/api/agent/tasks/' + encodeURIComponent(id));
        if (seq !== loadSeq || activeTab !== tab || !shown() || selectedTaskId !== id) return;
        taskDetail = { ...detail.task, events: detail.events || [], checkpoints:detail.checkpoints, followups:detail.followups, plan:detail.stages };
      }
      cache[tab] = result;
      if (tab === 'skills' && editingSkill?.slug) {
        const fresh = (result.skills || []).find(skill => skill.slug === editingSkill.slug);
        if (!fresh) editingSkill = null;
      }
      if (tab === 'mcp' && editingMcp?.id) {
        const fresh = (result.servers || []).find(server => server.id === editingMcp.id);
        if (!fresh) editingMcp = null;
      }
      if (!quiet || !poll) setStatus('');
      if (poll && tab === 'tasks') renderTasks(true);
      else renderPanel();
      if (tab === 'tasks') scheduleTaskPoll();
      if (tab === 'devices' && result.onThisPc) void loadPhone();
    } catch (error) {
      if (quiet) { scheduleTaskPoll(); return; }
      if (seq === loadSeq && activeTab === tab) {
        setStatus(error.message || 'Could not load ' + TAB_LABEL[tab] + '.', 'error');
        if (panel()) panel().replaceChildren(empty('Could not load this section: ' + (error.message || 'request failed')));
        toast(error.message || 'Could not load ' + TAB_LABEL[tab] + '.', 'error');
      }
    }
  }

  async function openAgent(tab = 'memory') {
    if (TABS.includes(tab)) activeTab = tab;
    else if (!TABS.includes(activeTab)) activeTab = 'memory';
    ui.state.screen = 'agent';
    ui.applyScreen();
    ui.updateTopbar?.();
    syncTabs();
    await loadTab(activeTab);
  }

  // Only one place at a time: the panel of the Agent Hub is empty meanwhile.
  async function showDevices(place) {
    if (!place && !host) return;
    clearPoll();
    ++loadSeq;
    clearCredentials();
    panel()?.replaceChildren();
    if (!host) hubTab = activeTab;
    host = place;
    activeTab = place ? 'devices' : hubTab;
    if (shown()) await loadTab(activeTab);
  }

  function clearCredentials() {
    pairCodes = {};
    devicePairing = null;
    issuedToken = '';
  }

  function closeAgent() {
    clearPoll();
    ++loadSeq;
    clearCredentials();
    panel()?.replaceChildren();
    ui.state.screen = 'chat';
    ui.applyScreen();
    byId('prompt')?.focus();
  }

  async function agentTab(target) {
    const tab = target?.dataset?.tab;
    if (!TABS.includes(tab)) return;
    if (activeTab !== tab) clearCredentials();
    activeTab = tab;
    clearPoll();
    if (tab === 'tasks') selectedTaskId = null;
    syncTabs();
    setStatus('Loading ' + TAB_LABEL[tab] + '...');
    if (panel()) panel().replaceChildren(empty('Loading ' + TAB_LABEL[tab] + '...'));
    await loadTab(tab);
  }

  async function agentRefresh() {
    await loadTab(activeTab);
    setStatus(TAB_LABEL[activeTab] + ' refreshed.', 'ok');
  }

  // -------------------------------------------------------------------------
  // Memory
  // -------------------------------------------------------------------------

  function renderMemory() {
    const data = cache.memory || { memories: [], proposals: [] };
    const wrap = el('div', { className: 'agent-section' });
    wrap.append(sectionHead('Memory',
      'Saved memories are stored on this PC. When Memory is enabled, relevant entries can be sent to your selected model. Review proposals from chat or the CLI before saving. Messaging gateways do not receive saved memories.'));

    wrap.append(preference('recall','Recall earlier chats',data.preferences?.recall,
      'Search the same project and local model. For earlier-chat questions, the local model can match paraphrases. Attachments, tools, assistant chats and private turns are excluded.'));
    const add = el('div', { className: 'agent-form agent-form-grid' }, [
      labelled('Type', select('agent-memory-type', MEMORY_TYPES, 'fact', 'Memory type'), 'agent-memory-type'),
      labelled('Memory', input('agent-memory-text', { placeholder: 'For example: Prefers concise answers with metric units', max: 2000 }), 'agent-memory-text'),
      labelled('Tags (optional)', input('agent-memory-tags', { placeholder: 'style, units', max: 160 }), 'agent-memory-tags'),
      el('div', { className: 'agent-form-actions' }, [
        button('agent-memory-add', { className: 'primary-button', label: 'Save memory' }),
        button('agent-memory-export', { className: 'secondary-button', label: 'Export JSON' })
      ])
    ]);
    wrap.append(el('div', { className: 'agent-card' }, [add]));

    const proposals = data.proposals || [];
    if (proposals.length) {
      wrap.append(el('h4', { className: 'agent-subhead', text: 'Pending proposals (' + proposals.length + ')' }));
      for (const item of proposals) {
        wrap.append(card(item.text, [chip('proposed', 'warn'), chip(item.type)], [
          item.tags?.length ? el('p', { className: 'agent-tags', text: item.tags.join(' · ') }) : null,
          el('div', { className: 'agent-actions' }, [
            button('agent-memory-approve', { className: 'primary-button small-button', label: 'Approve', dataset: { id: item.id } }),
            button('agent-memory-reject', { className: 'secondary-button small-button', label: 'Reject', dataset: { id: item.id } })
          ])
        ]));
      }
    }

    const memories = data.memories || [];
    wrap.append(el('h4', { className: 'agent-subhead', text: 'Active memories (' + memories.length + ')' }));
    if (!memories.length) wrap.append(empty('No saved memories yet. Add one above or approve a proposal.'));
    for (const item of memories) {
      wrap.append(card(item.text, [chip(item.type), ...(item.tags || []).slice(0, 5).map(tag => chip('#' + tag))], [
        el('div', { className: 'agent-card-foot' }, [
          el('span', { className: 'agent-meta', text: 'Updated ' + new Date(item.updatedAt).toLocaleString() + (item.source ? ' · ' + item.source : '') }),
          button('agent-memory-delete', {
            className: 'ghost-button small-button agent-danger', label: 'Forget',
            ariaLabel: 'Forget memory: ' + item.text.slice(0, 60), dataset: { id: item.id }
          })
        ])
      ]));
    }
    panel().replaceChildren(wrap);
  }

  async function agentMemoryAdd() {
    const type = byId('agent-memory-type')?.value || 'fact';
    const text = byId('agent-memory-text')?.value || '';
    const tags = String(byId('agent-memory-tags')?.value || '').split(',').map(tag => tag.trim()).filter(Boolean);
    if (!text.trim()) throw new Error('Enter a memory to save.');
    setStatus('Saving memory...');
    await ui.api('/api/agent/memory', { method: 'POST', body: { type, text, tags } });
    setStatus('Memory saved.', 'ok');
    await loadTab('memory', { quiet: true });
    toast('Memory saved');
  }

  async function agentMemoryDelete(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    setStatus('Forgetting memory...');
    await ui.api('/api/agent/memory/' + encodeURIComponent(id), { method: 'DELETE' });
    await loadTab('memory', { quiet: true });
    toast('Memory forgotten');
  }

  async function agentMemoryApprove(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    await ui.api('/api/agent/memory/proposals/' + encodeURIComponent(id) + '/approve', { method: 'POST', body: {} });
    await loadTab('memory', { quiet: true });
    toast('Proposal approved and active');
  }

  async function agentMemoryReject(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    await ui.api('/api/agent/memory/proposals/' + encodeURIComponent(id) + '/reject', { method: 'POST', body: {} });
    await loadTab('memory', { quiet: true });
    toast('Proposal rejected');
  }

  async function agentMemoryExport() {
    const data = await ui.api('/api/agent/memory?export=1');
    for (const item of data.memories || []) item.proposal = false;
    const blob = new Blob([JSON.stringify(data.export || data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = el('a', { attrs: { href: url, download: 'jarvis-memories.json' } });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // -------------------------------------------------------------------------
  // Skills
  // -------------------------------------------------------------------------

  function skillEditor() {
    const skill = editingSkill;
    const fresh = !skill.slug;
    const wrap = el('div', { className: 'agent-card agent-editor' }, [
      el('h4', { text: fresh ? 'New skill' : 'Edit skill: ' + skill.slug }),
      el('div', { className: 'agent-form agent-form-grid' }, [
        labelled('Slug', input('agent-skill-slug', { value: skill.slug || '', placeholder: 'weekly-review', max: 64, }), 'agent-skill-slug',
          fresh ? 'Lowercase letters, numbers and dashes. Created from the name when left empty.' : 'The slug cannot be changed.'),
        labelled('Name', input('agent-skill-name', { value: skill.name || '', placeholder: 'Weekly review', max: 80 }), 'agent-skill-name'),
        labelled('Description', input('agent-skill-description', { value: skill.description || '', placeholder: 'What this workflow does and when to use it', max: 300 }), 'agent-skill-description'),
        labelled('Triggers (comma separated, optional)', input('agent-skill-triggers', { value: (skill.triggers || []).join(', '), placeholder: 'review, planning, weekly', max: 240 }), 'agent-skill-triggers'),
        labelled('Instructions (Markdown)', textarea('agent-skill-instructions', { value: skill.instructions || '', rows: 10, max: 12000, placeholder: 'Step-by-step workflow Jarvis loads when this skill matches.' }), 'agent-skill-instructions')
      ])
    ]);
    if (!fresh) byId('agent-skill-slug')?.setAttribute('readonly', '');
    wrap.append(el('div', { className: 'agent-actions' }, [
      button('agent-skill-save', { className: 'primary-button', label: 'Save skill' }),
      button('agent-skill-cancel', { className: 'secondary-button', label: 'Cancel' })
    ]));
    return wrap;
  }

  function preference(key,label,enabled,detail) {
    return card(label,[chip(enabled?'On':'Off',enabled?'ok':'')],[
      el('p',{className:'agent-meta',text:detail}),
      button('agent-preference',{className:'secondary-button small-button',label:enabled?'Turn off':'Turn on',dataset:{key}})
    ]);
  }
  async function agentPreference(target) {
    const key=target.dataset.key, tab=activeTab;
    await ui.api('/api/agent/preferences',{method:'PUT',body:{[key]:!cache[tab]?.preferences?.[key]}});
    if(activeTab===tab)await loadTab(tab,{quiet:true});
  }
  async function agentDraft(target) {
    const {id,mode}=target.dataset;
    if(mode==='edit'){
      const draft=cache.skills.drafts.find(entry=>entry.id===id);
      if(!draft)return;
      editingSkill={...draft,draftId:id};
      renderSkills();
      byId('agent-skill-name')?.focus();
      return;
    }
    await ui.api('/api/agent/skill-drafts/'+encodeURIComponent(id),{method:'POST',body:{action:mode}});
    await loadTab('skills',{quiet:true});
    toast(mode==='save'?'Skill saved':'Draft dismissed');
  }
  async function draftSkill(chat,assistant) {
    if(!chat?.id)throw new Error('Open a chat with a finished task first.');
    toast('Writing a draft skill from the last task...');
    await ui.api('/api/agent/skill-drafts',{method:'POST',body:{chatId:chat.id,assistant}});
    await ui.openAgent('skills');
  }
  async function agentLearned(target) {
    const {id,mode}=target.dataset;
    if(mode==='forget') {
      await ui.api('/api/agent/learned/forget',{method:'POST',body:{id}});
      return loadTab('skills',{quiet:true});
    }
    const item=cache.skills.learned.find(entry=>entry.id===id);
    if(!item)return;
    editingSkill={...item,slug:'',name:(item.slug?item.name:item.name+' '+item.names.join(' ').slice(0,43)).slice(0,80)};
    renderSkills();
    byId('agent-skill-name')?.focus();
  }
  function renderSkills() {
    const data = cache.skills || { skills: [] };
    const wrap = el('div', { className: 'agent-section' });
    wrap.append(sectionHead('Skills',
      'Reusable SKILL.md workflows in data/skills. Jarvis shows the skills index to the model; it calls load_skill only when a workflow matches. Skills cannot run actions on their own.',
      [button('agent-skill-new', { className: 'primary-button', label: 'New skill' })]));
    if (editingSkill) wrap.append(skillEditor());
    wrap.append(preference('learn','Learn successful workflows',data.preferences?.learn,
      'After two successes Jarvis creates a local skill. Failed steps add recovery guidance. Save an editable copy to keep your own instructions separate.'));
    wrap.append(preference('draft','Suggest skills after longer tasks',data.preferences?.draft,
      'When the local model is idle, it looks back at a finished task and may write a draft here. Nothing is saved or used until you choose Save. Type /learn in a chat to ask for a draft yourself.'));
    for(const draft of data.drafts||[]){
      wrap.append(card((draft.slug?'Improve: ':'New: ')+draft.name,[chip('draft','warn'),...(draft.triggers||[]).slice(0,5).map(t=>chip(t))],[
        el('p',{className:'agent-text',text:draft.description}),
        el('p',{className:'agent-meta',text:draft.reason+' From: '+draft.from}),
        ...(draft.before?[el('details',{className:'agent-options'},[el('summary',{text:'Current text'}),el('pre',{className:'agent-output',text:draft.before})])]:[]),
        el('pre',{className:'agent-output',text:draft.instructions}),
        el('div',{className:'agent-actions'},[
          button('agent-draft',{className:'primary-button small-button',label:'Save',ariaLabel:'Save draft '+draft.name,dataset:{id:draft.id,mode:'save'}}),
          button('agent-draft',{className:'secondary-button small-button',label:'Edit first',dataset:{id:draft.id,mode:'edit'}}),
          button('agent-draft',{className:'ghost-button small-button',label:'Dismiss',dataset:{id:draft.id,mode:'dismiss'}})
        ])
      ]));
    }
    for(const item of data.learned||[]){
      wrap.append(card(item.name,[chip(item.slug?(item.failures>=item.successes?'Paused':'Local skill · v'+item.revision):'Candidate'),chip(item.successes+' successful'),chip(item.failures+' failed')],[
        ...(item.slug?[el('p',{className:'agent-meta',text:item.slug})]:[]),
        el('pre',{className:'agent-output',text:item.instructions}),
        el('div',{className:'agent-actions'},[
          button('agent-learned',{className:'secondary-button small-button',label:'Review as skill',dataset:{id:item.id,mode:'review'}}),
          button('agent-learned',{className:'ghost-button small-button',label:'Forget',dataset:{id:item.id,mode:'forget'}})
        ])
      ]));
    }
    const skills = data.skills || [];
    if (!skills.length) wrap.append(empty('No skills yet. Create one or restore the starter skills.'));
    for (const skill of skills) {
      wrap.append(card(skill.name, [chip(skill.slug), ...(skill.triggers || []).slice(0, 5).map(trigger => chip(trigger))], [
        el('p', { className: 'agent-text', text: skill.description }),
        el('div', { className: 'agent-card-foot' }, [
          el('span', { className: 'agent-meta', text: (skill.instructions || '').split(/\n/).length + ' instruction lines' }),
          el('div', { className: 'agent-actions' }, [
            button('agent-skill-edit', { className: 'secondary-button small-button', label: 'Edit', dataset: { slug: skill.slug } }),
            button('agent-skill-delete', { className: 'ghost-button small-button agent-danger', label: 'Delete', ariaLabel: 'Delete skill ' + skill.name, dataset: { slug: skill.slug } })
          ])
        ])
      ]));
    }
    panel().replaceChildren(wrap);
  }

  async function agentSkillNew() {
    editingSkill = { slug: '', name: '', description: '', triggers: [], instructions: '' };
    if (!cache.skills) await loadTab('skills', { quiet: true });
    else renderSkills();
  }
  function agentSkillEdit(target) {
    const slug = target?.dataset?.slug;
    const found = (cache.skills?.skills || []).find(skill => skill.slug === slug);
    if (!found) throw new Error('That skill is no longer available.');
    editingSkill = { ...found, triggers: [...(found.triggers || [])] };
    renderSkills();
  }
  function agentSkillCancel() { editingSkill = null; renderSkills(); }
  async function agentSkillSave() {
    const slug = String(byId('agent-skill-slug')?.value || '').trim().toLowerCase();
    const payload = {
      name: byId('agent-skill-name')?.value || '',
      description: byId('agent-skill-description')?.value || '',
      triggers: String(byId('agent-skill-triggers')?.value || '').split(',').map(item => item.trim()).filter(Boolean),
      instructions: byId('agent-skill-instructions')?.value || ''
    };
    if (!payload.name.trim()) throw new Error('Give this skill a name.');
    if (!payload.description.trim()) throw new Error('Add a short description.');
    if (!payload.instructions.trim()) throw new Error('Add the skill instructions.');
    setStatus('Saving skill...');
    if (editingSkill?.draftId) {
      await ui.api('/api/agent/skill-drafts/' + encodeURIComponent(editingSkill.draftId), { method: 'POST', body: { action: 'save', skill: payload } });
    } else if (editingSkill?.slug) {
      await ui.api('/api/agent/skills/' + encodeURIComponent(editingSkill.slug), { method: 'PUT', body: payload });
    } else {
      await ui.api('/api/agent/skills', { method: 'POST', body: { ...payload, ...(slug ? { slug } : {}) } });
    }
    editingSkill = null;
    await loadTab('skills', { quiet: true });
    setStatus('Skill saved.', 'ok');
    toast('Skill saved');
  }
  async function agentSkillDelete(target) {
    const slug = target?.dataset?.slug;
    if (!slug) return;
    await ui.api('/api/agent/skills/' + encodeURIComponent(slug), { method: 'DELETE' });
    if (editingSkill?.slug === slug) editingSkill = null;
    await loadTab('skills', { quiet: true });
    toast('Skill deleted');
  }

  // -------------------------------------------------------------------------
  // MCP servers
  // -------------------------------------------------------------------------

  function parseKeyValues(raw, separator) {
    const result = {};
    for (const line of lines(raw)) {
      const index = line.indexOf(separator);
      if (index <= 0) throw new Error('Each line must be ' + (separator === '=' ? 'KEY=value' : 'Header: value') + ': ' + line.slice(0, 60));
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).trim();
      if (!key || !value) continue;
      result[key] = value;
    }
    return result;
  }

  function mcpEditor() {
    const server = editingMcp;
    const fresh = !server.id;
    const transportOptions = [['stdio', 'stdio (local command)'], ['http', 'HTTP (Streamable HTTP)']];
    const wrap = el('div', { className: 'agent-card agent-editor' }, [
      el('h4', { text: fresh ? 'Add MCP server' : 'Edit MCP server: ' + server.name }),
      el('div', { className: 'agent-form agent-form-grid' }, [
        labelled('Name', input('agent-mcp-name', { value: server.name || '', placeholder: 'Filesystem tools', max: 80 }), 'agent-mcp-name'),
        labelled('Transport', select('agent-mcp-transport', transportOptions, server.transport || 'stdio', 'MCP transport'), 'agent-mcp-transport'),
        labelled('Command (stdio)', input('agent-mcp-command', { value: server.command || '', placeholder: 'npx', max: 240 }), 'agent-mcp-command'),
        labelled('Arguments (stdio, one per line)', textarea('agent-mcp-args', { value: (server.args || []).join('\n'), rows: 3, max: 4000, placeholder: '-y\n@modelcontextprotocol/server-filesystem\nD:\\notes' }), 'agent-mcp-args'),
        labelled('Working folder (optional)', input('agent-mcp-cwd', { value: server.cwd || '', placeholder: 'Leave blank to use Jarvis\'s folder', max: 400 }), 'agent-mcp-cwd'),
        labelled('URL (HTTP)', input('agent-mcp-url', { value: server.url || '', placeholder: 'https://mcp.example.com/mcp', max: 1000 }), 'agent-mcp-url'),
        labelled('Secret environment variables (stdio)',
          textarea('agent-mcp-env', { rows: 3, max: 4000, placeholder: server.hasSecrets ? 'Saved secrets are kept. Enter KEY=value lines only to replace them.' : 'API_KEY=...' }), 'agent-mcp-env',
          'Write-only. Values are stored in data/secrets/mcp-<id>.json and never shown again.'),
        labelled('Secret headers (HTTP)',
          textarea('agent-mcp-headers', { rows: 3, max: 4000, placeholder: server.hasSecrets ? 'Saved headers are kept. Enter Header: value lines only to replace them.' : 'Authorization: Bearer ...' }), 'agent-mcp-headers',
          'Write-only. Use headers instead of tokens in the URL.'),
        checkbox('agent-mcp-enabled', 'Enabled (tools appear in Plugins when the MCP tool group is on)', server.enabled !== false),
        server.hasSecrets ? checkbox('agent-mcp-clear-secrets', 'Clear saved secrets for this server') : null
      ]),
      el('div', { className: 'agent-actions' }, [
        button('agent-mcp-save', { className: 'primary-button', label: 'Save MCP server' }),
        button('agent-mcp-cancel', { className: 'secondary-button', label: 'Cancel' })
      ])
    ]);
    return wrap;
  }

  function renderMcp() {
    const data = cache.mcp || { servers: [], tools: [] };
    const wrap = el('div', { className: 'agent-section' });
    wrap.append(sectionHead('MCP servers',
      'Connect Model Context Protocol servers over stdio or Streamable HTTP. Tool calls follow the same Plugins toggle and Ask / Muse Auto-approve policy as built-in tools. Secrets are write-only owner files.',
      [button('agent-mcp-new', { className: 'primary-button', label: 'Add server' })]));
    if (editingMcp) wrap.append(mcpEditor());
    const servers = data.servers || [];
    if (!servers.length) wrap.append(empty('No MCP servers configured. Add a stdio command or an HTTP endpoint.'));
    for (const server of servers) {
      const statusChips = [
        server.enabled ? chip('enabled', 'ok') : chip('disabled'),
        server.connected ? chip('connected', 'ok') : chip('not connected'),
        server.hasSecrets ? chip('secrets saved') : null,
        chip(server.transport)
      ].filter(Boolean);
      const details = [];
      if (server.transport === 'stdio') {
        details.push(el('code', { className: 'agent-code', text: [server.command, ...(server.args || [])].join(' ') }));
        if (server.cwd) details.push(el('p', { className: 'agent-meta', text: 'Working folder: ' + server.cwd }));
      } else {
        details.push(el('code', { className: 'agent-code', text: server.url }));
      }
      if (server.tools?.length) {
        details.push(el('div', { className: 'agent-chips' }, server.tools.slice(0, 12).map(tool => chip(tool.toolName || tool.name))));
      } else {
        details.push(el('p', { className: 'agent-meta', text: 'No tools cached yet. Use Refresh to connect and list tools.' }));
      }
      if (server.lastError) details.push(el('p', { className: 'agent-error', text: server.lastError }));
      details.push(el('div', { className: 'agent-card-foot' }, [
        el('span', { className: 'agent-meta', text: server.tools?.length ? server.tools.length + ' tools' : 'No cached tools' }),
        el('div', { className: 'agent-actions' }, [
          button('agent-mcp-test', { className: 'secondary-button small-button', label: 'Test', dataset: { id: server.id } }),
          button('agent-mcp-refresh', { className: 'secondary-button small-button', label: 'Refresh', dataset: { id: server.id } }),
          button('agent-mcp-edit', { className: 'secondary-button small-button', label: 'Edit', dataset: { id: server.id } }),
          button('agent-mcp-delete', { className: 'ghost-button small-button agent-danger', label: 'Delete', ariaLabel: 'Delete MCP server ' + server.name, dataset: { id: server.id } })
        ])
      ]));
      wrap.append(card(server.name, statusChips, details));
    }
    panel().replaceChildren(wrap);
  }

  function agentMcpNew() {
    editingMcp = { id: '', name: '', transport: 'stdio', command: '', args: [], cwd: '', url: '', enabled: true, hasSecrets: false };
    renderMcp();
  }
  function agentMcpEdit(target) {
    const found = (cache.mcp?.servers || []).find(server => server.id === target?.dataset?.id);
    if (!found) throw new Error('That MCP server is no longer saved.');
    editingMcp = { ...found, args: [...(found.args || [])] };
    renderMcp();
  }
  function agentMcpCancel() { editingMcp = null; renderMcp(); }
  async function agentMcpSave() {
    const name = byId('agent-mcp-name')?.value || '';
    const transport = byId('agent-mcp-transport')?.value || 'stdio';
    const payload = {
      name, transport,
      command: byId('agent-mcp-command')?.value || '',
      args: lines(byId('agent-mcp-args')?.value),
      cwd: byId('agent-mcp-cwd')?.value || '',
      url: byId('agent-mcp-url')?.value || '',
      enabled: Boolean(byId('agent-mcp-enabled')?.checked)
    };
    const envRaw = byId('agent-mcp-env')?.value || '';
    const headersRaw = byId('agent-mcp-headers')?.value || '';
    const clear = Boolean(byId('agent-mcp-clear-secrets')?.checked);
    if (envRaw.trim() || headersRaw.trim() || clear) {
      payload.secrets = {
        env: envRaw.trim() ? parseKeyValues(envRaw, '=') : clear ? {} : undefined,
        headers: headersRaw.trim() ? parseKeyValues(headersRaw, ':') : clear ? {} : undefined
      };
    }
    setStatus('Saving MCP server...');
    let response;
    if (editingMcp?.id) response = await ui.api('/api/agent/mcp/' + encodeURIComponent(editingMcp.id), { method: 'PATCH', body: payload });
    else response = await ui.api('/api/agent/mcp', { method: 'POST', body: payload });
    editingMcp = null;
    await loadTab('mcp', { quiet: true });
    const saved = response?.server;
    if (saved?.lastError) {
      setStatus('Saved, but connection failed: ' + saved.lastError, 'error');
      toast('MCP server saved, but it could not connect', 'error');
    } else {
      setStatus('MCP server saved.', 'ok');
      toast('MCP server saved');
    }
  }
  async function agentMcpDelete(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    await ui.api('/api/agent/mcp/' + encodeURIComponent(id), { method: 'DELETE' });
    if (editingMcp?.id === id) editingMcp = null;
    await loadTab('mcp', { quiet: true });
    toast('MCP server deleted');
  }
  async function agentMcpTest(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    setStatus('Testing MCP server connection...');
    const result = await ui.api('/api/agent/mcp/' + encodeURIComponent(id) + '/test', { method: 'POST', body: {} });
    if (result.ok) {
      setStatus('Connection OK · ' + (result.tools || 0) + ' tool(s)' + (result.names?.length ? ': ' + result.names.join(', ') : ''), 'ok');
      toast('MCP connection OK (' + (result.tools || 0) + ' tools)');
    } else {
      setStatus('Connection failed: ' + (result.error || 'unknown error'), 'error');
      toast('MCP connection failed: ' + (result.error || 'unknown error'), 'error');
    }
  }
  async function agentMcpRefresh(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    setStatus('Connecting and refreshing MCP tools...');
    const result = await ui.api('/api/agent/mcp/' + encodeURIComponent(id) + '/refresh', { method: 'POST', body: {} });
    await loadTab('mcp', { quiet: true });
    const server = result.server;
    if (server?.lastError) {
      setStatus('Refresh failed: ' + server.lastError, 'error');
      toast('MCP refresh failed', 'error');
    } else {
      setStatus('MCP tools refreshed: ' + (server.tools?.length || 0) + ' tool(s).', 'ok');
      toast('MCP tools refreshed');
    }
  }

  // -------------------------------------------------------------------------
  // Subagent tasks
  // -------------------------------------------------------------------------

  function taskStatusTone(status) {
    return status === 'done' ? 'ok' : status === 'failed' || status === 'timeout' ? 'error' : status === 'cancelled' ? '' : 'warn';
  }

  function renderTasks(preserveDraft = false) {
    const data = cache.tasks || { tasks: [] };
    const wrap = el('div', { className: 'agent-section' });
    wrap.append(sectionHead('Subagents',
      'Run tasks while you chat. Give a task a filename to let it save one new file. Local models share a queue. Other providers can run in parallel.'));
    const builder = el('div', { className: 'agent-card agent-form' }, [
      labelled('Objective', textarea('agent-task-objective', { rows: 3, max: 32000, placeholder: 'Compare three sources. Add another independent objective on a new line.' }), 'agent-task-objective'),
      checkbox('agent-parallel','Run each line as a separate task'),
      checkbox('agent-auto-plan','Plan the steps automatically and check the result'),
      labelled('New file to save (optional)',input('agent-output-name',{placeholder:'report.md or report-{n}.csv'}),'agent-output-name',
        'This allows one new file in Saved files without another prompt. Existing files stay untouched. Include {n} to number batch outputs.'),
      el('details',{className:'agent-options'},[
        el('summary',{text:'Models, follow-up stages and restart'}),
        el('p',{className:'agent-hint',text:'Leave all unchecked for the current model. Select one to pin it or several to route by task type and workload. Selected providers may receive the objective and tool results and use credits, including on retries.'}),
        ...(data.routes||[]).map((r,i)=>checkbox('agent-route-'+i,r.label+(r.model && r.label!==r.model?' · '+r.model:''),false,{'data-route':r.id})),
        labelled('Check output fields (optional)',input('agent-fields',{placeholder:'name, email, status'}),'agent-fields','Comma-separated JSON keys or CSV and TSV headers. Header order must match.'),
        labelled('Follow-up stages',textarea('agent-followups',{rows:3,max:30000,placeholder:'Check the evidence\nWrite a short summary'}),'agent-followups','For manual plans only. Each line receives the previous result. Completed stages are saved.'),
        checkbox('agent-durable','Automatically resume unfinished stages after restarting Jarvis')
      ]),
      el('div', { className: 'agent-grid-two' }, [
        labelled('Max turns (optional)', input('agent-task-turns', { type: 'number', placeholder: 'No turn limit', min: 1, step: 1 }), 'agent-task-turns'),
        labelled('Timeout seconds (5–3600)', input('agent-task-timeout', { type: 'number', value: 300, min: 5, maxNum: 3600, step: 5 }), 'agent-task-timeout')
      ]),
      el('fieldset', { className: 'agent-fieldset' }, [
        el('legend', { text: 'Change code' }),
        checkbox('agent-code', ui.state.codeFolder ? 'Let it edit a copy of ' + ui.state.codeFolder.name : 'Let it edit a copy of a code folder (connect one with /folder first)', false, { disabled: !ui.state.codeFolder }),
        labelled('Check it may run (optional)', input('agent-code-command', { placeholder: 'npm test', max: 300 }), 'agent-code-command',
          'You approve this once in a desktop prompt. It then runs as often as needed, with your account permissions. Your folder stays as it is until you review and apply the changes.')
      ]),
      el('fieldset', { className: 'agent-fieldset' }, [
        el('legend', { text: 'Read-only tools' }),
        el('div', { className: 'agent-check-grid' }, SUBAGENT_TOOLS.map(([tool, label]) =>
          checkbox('agent-task-tool-' + tool, label, true)))
      ]),
      el('div', { className: 'agent-actions' }, [
        button('agent-task-create', { className: 'primary-button', label: 'Start subagent' })
      ])
    ]);
    wrap.append((preserveDraft && byId('agent-task-objective')?.closest('.agent-form')) || builder);

    if (selectedTaskId) {
      const detail = taskDetail?.id === selectedTaskId ? taskDetail : null;
      const block = el('div', { className: 'agent-card agent-detail' }, [
        el('h4', { text: 'Task details' }),
        detail ? el('div', {}, [
          el('p', { className: 'agent-meta', text: detail.id }),
          detail.plan ? el('ol',{className:'agent-events'},detail.plan.map((stage,i)=>el('li',{text:(i<detail.completed?'Done · ':'')+stage}))) : null,
          ...(detail.checkpoints||[]).slice(0,detail.result?-1:undefined).map((step,i)=>el('details',{className:'agent-options'},[
            el('summary',{text:'Stage '+(i+1)+' · '+(detail.plan?.[i] || (i===0?detail.objective:detail.followups[i-1]))}),
            el('pre',{className:'agent-output',text:step.text})
          ])),
          detail.result ? el('pre', { className: 'agent-output', text: detail.result }) : null,
          detail.error ? el('p', { className: 'agent-error', text: detail.error }) : null,
          el('h5', { text: 'Events' }),
          el('ol', { className: 'agent-events' }, (detail.events || []).map(event =>
            el('li', { text: new Date(event.at).toLocaleTimeString() + ' · ' + event.kind + (event.data ? ' · ' + JSON.stringify(event.data).slice(0, 160) : '') })))
        ]) : empty('Loading task details...')
      ]);
      wrap.append(block);
    }

    const tasks = data.tasks || [];
    wrap.append(el('h4', { className: 'agent-subhead', text: 'Recent tasks (' + tasks.length + ')' }));
    if (!tasks.length) wrap.append(empty('No subagent tasks yet. Give one an objective above.'));
    for (const task of tasks) {
      const active = task.status === 'queued' || task.status === 'running';
      const count = task.maxTurns ? task.turns + '/' + task.maxTurns : String(task.turns);
      wrap.append(card(task.objective, [chip(task.status, taskStatusTone(task.status)), chip(count + (count === '1' ? ' turn' : ' turns'))], [
        el('p',{className:'agent-meta',text:[task.routing,task.route,task.stages && (task.completed+'/'+task.stages+' stages'),task.durable&&'Auto-resume'].filter(Boolean).join(' · ')}),
        el('p', { className: 'agent-meta', text: 'Created ' + new Date(task.createdAt).toLocaleString() + (task.model ? ' · ' + task.model : '') + (task.tools?.length ? ' · tools: ' + task.tools.join(', ') : '') }),
        task.result ? el('pre', { className: 'agent-output', text: task.result }) : task.error ? el('p', { className: 'agent-error', text: task.error }) : null,
        task.change ? el('p',{className:task.change.check&&!task.change.check.passed?'agent-error':'agent-meta',text:
          'Changed '+task.change.files.length+(task.change.files.length===1?' file':' files')+' in a copy of '+task.change.folder+': '+task.change.files.slice(0,6).join(', ')+(task.change.files.length>6?' and more':'')+'. '+
          (task.change.check?task.change.check.command+(task.change.check.passed?' passed.':' failed.'):'No check was run.')+(task.change.unfinished?' The task stopped early.':'')}) : null,
        task.artifact ? el('a',{className:'agent-text',text:'Download '+task.artifact.name,attrs:{
          download:task.artifact.name,href:'/api/workspace/'+encodeURIComponent(task.artifact.name)+'?version='+encodeURIComponent(task.artifact.version)
        }}) : null,
        el('div', { className: 'agent-card-foot' }, [
          el('span', { className: 'agent-meta', text: task.id.slice(0, 8) }),
          el('div', { className: 'agent-actions' }, [
            button('agent-task-view', { className: 'secondary-button small-button', label: 'View events', dataset: { id: task.id } }),
            task.change ? button('agent-task-patch',{className:'primary-button small-button',label:'Review changes',dataset:{id:task.id}}) : null,
            task.change ? el('a',{className:'secondary-button small-button',text:'Download patch',attrs:{download:'',href:'/api/agent/tasks/'+encodeURIComponent(task.id)+'/patch?download=1'}}) : null,
            task.canResume ? button('agent-task-resume',{className:'secondary-button small-button',label:'Resume',dataset:{id:task.id}}) : null,
            active ? button('agent-task-cancel', { className: 'ghost-button small-button agent-danger', label: 'Cancel', dataset: { id: task.id } }) : null
          ].filter(Boolean))
        ])
      ]));
    }
    panel().replaceChildren(wrap);
    scheduleTaskPoll();
  }

  async function agentTaskCreate() {
    const objective = byId('agent-task-objective')?.value || '';
    if (objective.trim().length < 3) throw new Error('Describe what the subagent should do.');
    const tools = SUBAGENT_TOOLS.map(([tool]) => tool).filter(tool => byId('agent-task-tool-' + tool)?.checked);
    const maxTurns = Number(byId('agent-task-turns')?.value || 0);
    const timeoutSeconds = Number(byId('agent-task-timeout')?.value) || 90;
    setStatus('Starting subagent...');
    const objectives=byId('agent-parallel').checked?lines(objective):[objective];
    const candidates=[...panel().querySelectorAll('input[data-route]:checked')].map(node=>node.dataset.route);
    const code=byId('agent-code').checked && ui.state.codeFolder?{folderId:ui.state.codeFolder.id,command:byId('agent-code-command').value.trim()}:undefined;
    if(code?.command)setStatus('Approve the check in the desktop prompt...');
    const result = await ui.api('/api/agent/tasks', { method: 'POST', body: {
      objectives,candidates,followups:lines(byId('agent-followups').value),durable:byId('agent-durable').checked,
      autoPlan:byId('agent-auto-plan').checked, outputName:byId('agent-output-name').value.trim(),
      fields:byId('agent-fields').value.trim()?byId('agent-fields').value.split(',').map(s=>s.trim()):[],
      tools, maxTurns, timeoutSeconds: code && timeoutSeconds===300 ? 1800 : timeoutSeconds, ...(code && { code }), wait: false } });
    watchAgentTasks(result.started);
    setStatus('Subagent task ' + (result.task?.status || 'queued') + '.', 'ok');
    toast('Subagent started');
    await loadTab('tasks', { quiet: true });
  }
  async function agentTaskResume(target) {
    const {task}=await ui.api('/api/agent/tasks/'+encodeURIComponent(target.dataset.id)+'/resume',{method:'POST',body:{}});
    watchAgentTasks([task]);
    await loadTab('tasks',{quiet:true,poll:true});
  }
  // Send the changes through the normal patch review. It checks them against
  // the files as they are now, asks before writing and can be undone.
  async function agentTaskPatch(target) {
    const { task } = await ui.api('/api/agent/tasks/' + encodeURIComponent(target.dataset.id));
    if (!task.change) return;
    if (!ui.state.codeFolder || ui.state.codeFolder.path !== task.change.root) throw new Error('Connect the folder ' + task.change.folder + ' with /folder first, then review the changes.');
    const response = await fetch('/api/agent/tasks/' + encodeURIComponent(task.id) + '/patch');
    const diff = await response.text();
    if (!response.ok) throw new Error('Could not load the changes.');
    if (diff.length > 80000) throw new Error('These changes are too large to review in chat. Use Download patch.');
    ui.closeAgent();
    await ui.sendPatch(diff);
  }
  async function agentTaskCancel(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    await ui.api('/api/agent/tasks/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} });
    await loadTab('tasks', { quiet: true });
    toast('Subagent cancelled');
  }
  async function agentTaskView(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    selectedTaskId = id;
    taskDetail = null;
    renderTasks(true);
    await loadTab('tasks', { poll: true });
  }

  // -------------------------------------------------------------------------
  // Messaging gateways
  // -------------------------------------------------------------------------

  function gatewayCard(platform) {
    const id = platform.id;
    const config = platform.config || {};
    const chips = [
      platform.enabled ? chip('enabled', 'ok') : chip('disabled'),
      platform.running ? chip(platform.connected ? 'running' : 'connecting', platform.connected ? 'ok' : 'warn') : null,
      platform.secretsConfigured ? chip('credentials saved') : chip('no credentials', 'warn'),
      config.tools ? chip('read-only tools') : null,
      chip(platform.pairedCount + ' paired')
    ].filter(Boolean);
    const body = [
      el('p', { className: 'agent-note', text: platform.hint }),
      platform.detail ? el('p', { className: 'agent-meta', text: platform.detail }) : null,
      platform.error ? el('p', { className: 'agent-error', text: platform.error }) : null
    ];

    const fields = [
      checkbox('gw-' + id + '-enabled', 'Enabled (connect this gateway when saved)', platform.enabled)
    ];
    if (id === 'email') {
      fields.push(
        el('div', { className: 'agent-grid-two' }, [
          labelled('Mailbox folder', input('gw-email-mailbox', { value: config.mailbox || '', placeholder: 'INBOX', max: 60 }), 'gw-email-mailbox'),
          labelled('Poll interval seconds (3-300)', input('gw-email-poll', { type: 'number', value: config.pollSeconds ?? 30, min: 3, maxNum: 300, step: 1 }), 'gw-email-poll')
        ]),
        labelled('From address (optional)', input('gw-email-from', { value: config.from || '', placeholder: 'jarvis@example.com', max: 180 }), 'gw-email-from'),
        el('h5', { text: 'IMAP inbox credentials' }),
        el('div', { className: 'agent-grid-three' }, [
          labelled('Host', input('gw-email-imap-host', { placeholder: platform.secretsConfigured ? 'Saved - fill all IMAP fields to replace' : 'imap.example.com', max: 200 }), 'gw-email-imap-host'),
          labelled('Port', input('gw-email-imap-port', { type: 'number', value: 993, min: 1, maxNum: 65535, step: 1 }), 'gw-email-imap-port'),
          labelled('Username', input('gw-email-imap-user', { placeholder: 'jarvis@example.com', max: 200 }), 'gw-email-imap-user')
        ]),
        labelled('Password', input('gw-email-imap-pass', { type: 'password', placeholder: platform.secretsConfigured ? 'Saved - leave blank to keep' : 'App password', max: 400 }), 'gw-email-imap-pass'),
        checkbox('gw-email-imap-secure', 'IMAP TLS (recommended)', true),
        el('h5', { text: 'SMTP sending credentials (optional when same as IMAP)' }),
        el('div', { className: 'agent-grid-three' }, [
          labelled('Host', input('gw-email-smtp-host', { placeholder: platform.secretsConfigured ? 'Saved - fill SMTP host, user and password to replace' : 'smtp.example.com', max: 200 }), 'gw-email-smtp-host'),
          labelled('Port', input('gw-email-smtp-port', { type: 'number', value: 465, min: 1, maxNum: 65535, step: 1 }), 'gw-email-smtp-port'),
          labelled('Username', input('gw-email-smtp-user', { placeholder: 'jarvis@example.com', max: 200 }), 'gw-email-smtp-user')
        ]),
        labelled('Password', input('gw-email-smtp-pass', { type: 'password', placeholder: 'SMTP password', max: 400 }), 'gw-email-smtp-pass'),
        checkbox('gw-email-smtp-secure', 'SMTP TLS (recommended)', true)
      );
    } else {
      fields.push(
        checkbox('gw-' + id + '-tools', 'Let paired chats use read-only tools', config.tools),
        el('small', { className: 'agent-hint', text: 'Web search, web pages, workspace files, calculations and time zones. Jarvis asks in that chat before each step. File text and results go to the messaging app and the selected model.' }),
        checkbox('gw-' + id + '-write', 'Also create new files and schedules', config.write),
        el('small', { className: 'agent-hint', text: 'Needs the option above. Jarvis shows the full text or time in the chat and asks each time. It never changes existing files, runs programs or controls the desktop from a chat.' })
      );
      fields.push(labelled('API base URL (optional)', input('gw-' + id + '-apiBase', { value: config.apiBase || '', placeholder: 'Leave blank for the default endpoint', max: 400 }), 'gw-' + id + '-apiBase'));
      if (id === 'discord') fields.push(labelled('Gateway WebSocket URL (optional)', input('gw-discord-gatewayUrl', { value: config.gatewayUrl || '', placeholder: 'wss://gateway.discord.gg', max: 400 }), 'gw-discord-gatewayUrl'));
      if (id === 'telegram') fields.push(labelled('Long-poll timeout seconds (0-60)', input('gw-telegram-pollTimeout', { type: 'number', value: config.pollTimeout ?? 25, min: 0, maxNum: 60, step: 1 }), 'gw-telegram-pollTimeout'));
      for (const field of GATEWAY_FIELDS[id] || []) {
        fields.push(labelled(field.label, input('gw-' + id + '-' + field.key, {
          type: field.type, max: 400,
          placeholder: platform.secretsConfigured ? 'Saved - leave blank to keep' : (field.key === 'number' ? '+919876543210' : 'Paste token')
        }), 'gw-' + id + '-' + field.key));
      }
    }
    body.push(el('div', { className: 'agent-form' }, fields));
    body.push(el('div', { className: 'agent-actions' }, [
      button('agent-gateway-save', { className: 'primary-button', label: 'Save gateway', dataset: { platform: id } }),
      button('agent-gateway-pair', { className: 'secondary-button', label: 'New pairing code', dataset: { platform: id } }),
      button('agent-gateway-remove', { className: 'ghost-button small-button agent-danger', label: 'Remove gateway & secrets', ariaLabel: 'Remove ' + platform.label + ' gateway and saved credentials', dataset: { platform: id } })
    ]));
    const pairing = pairCodes[id];
    if (pairing) {
      body.push(el('div', { className: 'agent-pairing' }, [
        el('strong', { text: 'Send this in the messaging app: /pair ' + pairing.code }),
        el('p', { className: 'agent-meta', text: 'Expires ' + new Date(pairing.expiresAt).toLocaleTimeString() + '. Pairing codes work once and only for senders you control.' })
      ]));
    }
    if (platform.paired?.length) {
      body.push(el('h5', { text: 'Paired senders' }));
      for (const sender of platform.paired) {
        body.push(el('div', { className: 'agent-row' }, [
          el('span', { text: (sender.displayName || 'Sender') + ' · ' + sender.externalId + ' · paired ' + new Date(sender.pairedAt).toLocaleString() }),
          button('agent-gateway-unpair', { className: 'ghost-button small-button agent-danger', label: 'Unpair', ariaLabel: 'Unpair ' + (sender.displayName || sender.externalId), dataset: { platform: id, externalId: sender.externalId } })
        ]));
      }
    }
    body.push(el('p', { className: 'agent-meta', text: id === 'email'
      ? 'Email replies are text-only and never run tools or desktop actions. Commands from paired senders: /pair CODE, /new, /status, /help.'
      : 'Desktop actions never run from this chat. Paired senders can answer a step with allow CODE or deny. Commands: /pair CODE, /new, /status, /help.' }));
    return card(platform.label, chips, body);
  }

  function renderGateways() {
    const data = cache.gateways || { platforms: [], audit: [] };
    const wrap = el('div', { className: 'agent-section' });
    wrap.append(sectionHead('Messaging gateways',
      'Answer paired senders from Telegram, Discord, Slack, Signal or Email using the model selected on the desktop. Replies use no tools unless you turn on read-only tools for a gateway. Each step then needs an answer in the same chat. Desktop actions never run from chat apps. Inbound senders must pair once with a code.'));
    for (const platform of data.platforms || []) wrap.append(gatewayCard(platform));
    const audit = data.audit || [];
    if (audit.length) {
      wrap.append(el('h4', { className: 'agent-subhead', text: 'Recent gateway activity' }));
      wrap.append(el('ul', { className: 'agent-audit' }, audit.slice(0, 12).map(entry =>
        el('li', { text: new Date(entry.at).toLocaleString() + ' · ' + entry.kind + (entry.platform ? ' · ' + entry.platform : '') + (entry.externalId ? ' · ' + entry.externalId : '') }))));
    }
    panel().replaceChildren(wrap);
  }

  function gatewaySavePayload(platform, label) {
    const body = { enabled: Boolean(byId('gw-' + platform + '-enabled')?.checked), config: {} };
    if (platform === 'email') {
      const mailbox = byId('gw-email-mailbox')?.value.trim();
      if (mailbox) body.config.mailbox = mailbox;
      const poll = byId('gw-email-poll')?.value;
      if (poll !== '' && poll !== undefined) body.config.pollSeconds = Number(poll);
      const from = byId('gw-email-from')?.value.trim();
      if (from) body.config.from = from;
      const secrets = {};
      const imapHost = byId('gw-email-imap-host')?.value.trim() || '';
      const imapUser = byId('gw-email-imap-user')?.value.trim() || '';
      const imapPass = byId('gw-email-imap-pass')?.value || '';
      if (imapHost || imapUser || imapPass) {
        if (!imapHost || !imapUser || !imapPass) throw new Error('Fill the IMAP host, username and password together to update inbox credentials.');
        secrets.imap = { host: imapHost, port: Number(byId('gw-email-imap-port')?.value) || 993, secure: Boolean(byId('gw-email-imap-secure')?.checked), user: imapUser, pass: imapPass };
      }
      const smtpHost = byId('gw-email-smtp-host')?.value.trim() || '';
      const smtpUser = byId('gw-email-smtp-user')?.value.trim() || '';
      const smtpPass = byId('gw-email-smtp-pass')?.value || '';
      if (smtpHost || smtpUser || smtpPass) {
        if (!smtpHost || !smtpUser || !smtpPass) throw new Error('Fill the SMTP host, username and password together to update sending credentials.');
        secrets.smtp = { host: smtpHost, port: Number(byId('gw-email-smtp-port')?.value) || 465, secure: Boolean(byId('gw-email-smtp-secure')?.checked), user: smtpUser, pass: smtpPass };
      }
      if (Object.keys(secrets).length) body.secrets = secrets;
      return body;
    }
    body.config.tools = Boolean(byId('gw-' + platform + '-tools')?.checked);
    body.config.write = Boolean(byId('gw-' + platform + '-write')?.checked);
    const base = byId('gw-' + platform + '-apiBase')?.value.trim();
    if (base) body.config.apiBase = base;
    if (platform === 'discord') {
      const gatewayUrl = byId('gw-discord-gatewayUrl')?.value.trim();
      if (gatewayUrl) body.config.gatewayUrl = gatewayUrl;
    }
    if (platform === 'telegram') {
      const poll = byId('gw-telegram-pollTimeout')?.value;
      if (poll !== '' && poll !== undefined) body.config.pollTimeout = Number(poll);
    }
    const secrets = {};
    for (const field of GATEWAY_FIELDS[platform] || []) {
      const value = String(byId('gw-' + platform + '-' + field.key)?.value || '').trim();
      if (value) secrets[field.key] = value;
    }
    if (Object.keys(secrets).length) body.secrets = secrets;
    return body;
  }

  async function agentGatewaySave(target) {
    const platform = target?.dataset?.platform;
    if (!platform) return;
    const body = gatewaySavePayload(platform, platform);
    setStatus('Saving gateway...');
    await ui.api('/api/agent/gateways/' + encodeURIComponent(platform), { method: 'PUT', body });
    delete pairCodes[platform];
    await loadTab('gateways', { quiet: true });
    const saved = cache.gateways?.platforms?.find(item => item.id === platform);
    if (saved?.enabled && saved.error) {
      setStatus('Saved, but the gateway could not start: ' + saved.error, 'error');
      toast('Gateway saved, but it could not start', 'error');
    } else {
      setStatus('Gateway saved' + (saved?.enabled ? ' and enabled.' : ' (disabled).'), 'ok');
      toast('Gateway saved');
    }
  }
  async function agentGatewayRemove(target) {
    const platform = target?.dataset?.platform;
    if (!platform) return;
    await ui.api('/api/agent/gateways/' + encodeURIComponent(platform), { method: 'DELETE' });
    delete pairCodes[platform];
    await loadTab('gateways', { quiet: true });
    toast('Gateway removed');
  }
  async function agentGatewayPair(target) {
    const platform = target?.dataset?.platform;
    if (!platform) return;
    const pairing = await ui.api('/api/agent/gateways/' + encodeURIComponent(platform) + '/pair', { method: 'POST', body: {} });
    if (!shown() || activeTab !== 'gateways') return;
    pairCodes[platform] = pairing;
    renderGateways();
    setStatus('Pairing code created. It expires in ' + Math.round((pairing.expiresInSeconds || 600) / 60) + ' minutes.', 'ok');
  }
  async function agentGatewayUnpair(target) {
    const platform = target?.dataset?.platform;
    const externalId = target?.dataset?.externalId;
    if (!platform || !externalId) return;
    await ui.api('/api/agent/gateways/' + encodeURIComponent(platform) + '/unpair', { method: 'POST', body: { externalId } });
    await loadTab('gateways', { quiet: true });
    toast('Sender unpaired');
  }

  // -------------------------------------------------------------------------
  // Sandbox
  // -------------------------------------------------------------------------

  function renderSandbox() {
    const data = cache.sandbox || {};
    const wrap = el('div', { className: 'agent-section' });
    wrap.append(sectionHead('Sandbox',
      'Local programs can access files and the network on your PC. Use trusted code only. Auto asks before falling back to local execution. Select Docker only to require container isolation.'));
    const host = [
      el('div', { className: 'agent-chips' }, [
        chip('configured: ' + (data.configured || 'auto')),
        chip('effective: ' + (data.effective || 'local'), data.effective === 'unavailable' ? 'error' : 'ok'),
        chip('Docker ' + (data.docker?.available ? 'available ' + (data.docker.version || '') : 'unavailable'), data.docker?.available ? 'ok' : 'warn'),
        chip('WSL ' + (data.wsl?.available ? (data.wsl.distros || []).join(', ') : 'no distro'), data.wsl?.available ? 'ok' : 'warn')
      ]),
      el('p', { className: 'agent-meta', text: 'Isolation: ' + (data.local?.isolation || 'scrubbed environment and temporary folder') + (data.image ? ' · container image: ' + data.image : '') }),
      ...(data.notes || []).map(note => el('p', { className: 'agent-note', text: note }))
    ];
    if (data.jobs?.length) wrap.append(el('div', { className: 'agent-card' }, [
      el('h4', { text: 'Background programs in the code folder' }),
      ...data.jobs.map(job => el('div', { className: 'agent-row' }, [
        el('span', { text: job.id + ' · ' + job.state + ' · ' + job.command.slice(0, 160) }),
        job.state === 'Running' ? button('agent-job-stop', { className: 'ghost-button small-button agent-danger', label: 'Stop', ariaLabel: 'Stop program ' + job.id, dataset: { id: String(job.id) } }) : null
      ].filter(Boolean)))
    ]));
    wrap.append(el('div', { className: 'agent-card' }, [el('h4', { text: 'Host and backend' }), ...host]));
    const configCard = el('div', { className: 'agent-card agent-form' }, [
      el('h4', { text: 'Sandbox settings' }),
      el('div', { className: 'agent-grid-three' }, [
        labelled('Backend', select('sb-backend', [['auto', 'Auto (Docker if available, else local)'], ['local', 'Local scrubbed process'], ['docker', 'Docker container only']], data.configured || 'auto', 'Sandbox backend'), 'sb-backend'),
        labelled('Container image', input('sb-image', { value: data.image || 'node:24-alpine', max: 160 }), 'sb-image'),
        checkbox('sb-allow-network', 'Allow Docker network access', Boolean(data.allowNetwork))
      ]),
      el('div', { className: 'agent-actions' }, [
        button('agent-sandbox-save', { className: 'secondary-button', label: 'Save sandbox settings' })
      ])
    ]);
    wrap.append(configCard);

    const runCard = el('div', { className: 'agent-card agent-form' }, [
      el('h4', { text: 'Run a sandboxed program' }),
      el('div', { className: 'agent-grid-two' }, [
        labelled('Program on PATH', input('sb-command', { placeholder: 'node', max: 200 }), 'sb-command'),
        labelled('Timeout seconds (1-60)', input('sb-timeout', { type: 'number', value: 30, min: 1, maxNum: 60, step: 1 }), 'sb-timeout')
      ]),
      labelled('Arguments (one per line, literal)', textarea('sb-args', { rows: 3, max: 4000, placeholder: '-e\nconsole.log(2 + 2)' }), 'sb-args'),
      el('div', { className: 'agent-grid-two' }, [
        labelled('Optional workspace file name', input('sb-file-name', { placeholder: 'input.txt', max: 64 }), 'sb-file-name'),
        labelled('Optional file content', textarea('sb-file-content', { rows: 2, max: 24000, placeholder: 'Text written to the temporary workspace before running.' }), 'sb-file-content')
      ]),
      checkbox('sb-network', 'Request network for this Docker run', false),
      el('div', { className: 'agent-actions' }, [
        button('agent-sandbox-run', { className: 'primary-button', label: sandboxBusy ? 'Running...' : 'Run in sandbox', disabled: sandboxBusy })
      ])
    ]);
    // Re-rendering while awaiting permission must preserve the user's input.
    for (const field of runCard.querySelectorAll('input, textarea')) {
      const previous = byId(field.id);
      if (!previous) continue;
      if (field.type === 'checkbox') field.checked = previous.checked;
      else field.value = previous.value;
    }
    wrap.append(runCard);

    if (lastSandboxRun) {
      const result = lastSandboxRun;
      const out = [];
      if (result.error) out.push(el('p', { className: 'agent-error', text: result.error }));
      else {
        out.push(el('div', { className: 'agent-chips' }, [
          chip('backend: ' + (result.backend || 'unknown')),
          chip(result.timedOut ? 'timed out' : 'exit code ' + (result.exitCode ?? 'none'), result.timedOut || result.exitCode ? 'warn' : 'ok')
        ]));
        if (result.workspace?.length) out.push(el('p', { className: 'agent-meta', text: 'Workspace files: ' + result.workspace.join(', ') }));
        if (result.stdout) out.push(el('h5', { text: 'stdout' }), el('pre', { className: 'agent-output', text: result.stdout }));
        if (result.stderr) out.push(el('h5', { text: 'stderr' }), el('pre', { className: 'agent-output is-error', text: result.stderr }));
      }
      wrap.append(el('div', { className: 'agent-card agent-detail' }, [el('h4', { text: 'Last sandbox run' }), ...out]));
    }
    panel().replaceChildren(wrap);
  }

  async function agentSandboxSave() {
    const body = {
      backend: byId('sb-backend')?.value || 'auto',
      image: byId('sb-image')?.value || '',
      allowNetwork: Boolean(byId('sb-allow-network')?.checked)
    };
    setStatus('Saving sandbox settings...');
    cache.sandbox = await ui.api('/api/agent/sandbox', { method: 'PUT', body });
    setStatus('Sandbox settings saved.', 'ok');
    if (ui.state.screen === 'agent' && activeTab === 'sandbox') renderSandbox();
    toast('Sandbox settings saved');
  }

  async function agentJobStop(target) {
    const { jobs } = await ui.api('/api/project-jobs/' + encodeURIComponent(target.dataset.id) + '/stop', { method: 'POST', body: {} });
    cache.sandbox = { ...cache.sandbox, jobs };
    renderSandbox();
    toast('Program stopped');
  }
  async function agentSandboxRun() {
    if (sandboxBusy) return;
    const command = byId('sb-command')?.value.trim() || '';
    if (!command) throw new Error('Enter a program name such as node or python.');
    const args = lines(byId('sb-args')?.value);
    const timeoutSeconds = Number(byId('sb-timeout')?.value) || 30;
    const fileName = byId('sb-file-name')?.value.trim() || '';
    const fileContent = byId('sb-file-content')?.value || '';
    const network = Boolean(byId('sb-network')?.checked);
    const body = { command, args, timeoutSeconds, network };
    if (fileName || fileContent) {
      if (!fileName) throw new Error('Add a file name for the workspace file.');
      body.files = [{ name: fileName, content: fileContent }];
    }
    sandboxBusy = true;
    setStatus('Waiting for approval or running in sandbox...');
    renderSandbox();
    try {
      const result = await ui.api('/api/agent/sandbox/run', { method: 'POST', body, museKey: ui.museKey?.() });
      lastSandboxRun = result;
      if (ui.state.screen === 'agent' && activeTab === 'sandbox') {
        setStatus(result.summary || 'Sandbox run finished.', result.failed ? 'error' : 'ok');
      }
    } catch (error) {
      lastSandboxRun = { error: error.message || 'Sandbox run failed.' };
      if (ui.state.screen === 'agent' && activeTab === 'sandbox') setStatus(lastSandboxRun.error, 'error');
      throw error;
    } finally {
      sandboxBusy = false;
      if (ui.state.screen === 'agent' && activeTab === 'sandbox') renderSandbox();
    }
  }

  // -------------------------------------------------------------------------
  // Devices, remote access and CLI tokens
  // -------------------------------------------------------------------------

  const TAILSCALE = {
    missing: 'Tailscale was not found on this PC. Install it from tailscale.com, sign in and check again.',
    disconnected: 'Tailscale is installed on this PC but not connected. Open it, connect and check again.',
    connected: 'Tailscale is connected. The command in step 2 is still missing.',
    ready: 'Ready. Your phone can connect.',
    unknown: 'Tailscale did not answer. Open it on this PC and check again.'
  };

  function pairingBox() {
    return devicePairing && el('div', { className: 'agent-pairing' }, [
      el('strong', { text: 'Pairing code: ' + devicePairing.code }),
      el('p', { className: 'agent-meta', text: 'Enter this code on the other device within ' + Math.round((devicePairing.expiresInSeconds || 600) / 60) + ' minutes. It works once.' })
    ]);
  }

  // How to reach this PC from a phone. Tailscale's own settings stay with the
  // user: Jarvis shows the command and reads the result, but never runs it.
  function phoneSteps() {
    const { state, address, signIn, funnel, rawTcp, taken } = phone.tailscale || {};
    const command = 'tailscale serve --bg ' + phone.port;
    const warn = text => el('p', { className: 'agent-warning', text });
    return [
      phone.port !== phone.usualPort && warn('Jarvis uses port ' + phone.port + ' instead of ' + phone.usualPort + ', probably because another copy is already running. This number can change at the next start. Close the other copy and restart Jarvis before you set up your phone.'),
      el('div', { className: 'agent-actions' }, [
        el('p', { id: 'agent-phone-state', className: 'agent-text', attrs: { role: 'status' }, text: signIn ? 'Tailscale is installed on this PC but nobody is signed in. Open it, sign in and check again.' : TAILSCALE[state] || TAILSCALE.unknown }),
        button('agent-phone-check', { className: 'ghost-button small-button', id: 'agent-phone-check', label: 'Check again' })
      ]),
      el('ol', { className: 'agent-steps' }, [
        el('li', {}, ['Install Tailscale on this PC and on your phone. Sign in to both with the same account.']),
        el('li', {}, ['Run this command once in a terminal on this PC:', el('div', { className: 'agent-command' }, [
          el('code', { className: 'agent-code', text: command }),
          button('agent-phone-copy', { className: 'secondary-button small-button', label: 'Copy', ariaLabel: 'Copy the command', dataset: { text: command } })
        ]), el('p', { className: 'agent-hint', text: 'It makes Jarvis reachable with encryption, but only for devices in your own Tailscale network. The first time, Tailscale may show a link to turn on HTTPS. To undo it, run: tailscale serve reset. That also removes anything else you serve with Tailscale.' }),
        taken && state === 'connected' && warn('Tailscale already serves something else at this address. The command would replace it.')]),
        el('li', {}, address ? ['Type this address in the Jarvis app, or open it in the phone browser:', el('code', { className: 'agent-code', id: 'agent-phone-address', text: address }),
          state === 'connected' && el('p', { className: 'agent-hint', text: 'It works after step 2.' })] : ['Type the address in the Jarvis app. It appears here as soon as Tailscale is connected on this PC.']),
        el('li', {}, ['Create a pairing code and enter it on your phone:', el('div', { className: 'agent-actions' }, [button('agent-device-pair', { className: 'primary-button', label: 'New pairing code' })]), pairingBox()])
      ]),
      funnel && warn('Tailscale Funnel is on for Jarvis. Anyone on the internet can open its pairing page. Run tailscale funnel reset, then the command in step 2.'),
      rawTcp && warn('Tailscale also forwards Jarvis as plain TCP. Devices that connect that way count as this PC and need no pairing code. Run tailscale serve reset, then the command in step 2.')
    ];
  }

  function phoneCard(data) {
    if (!data.onThisPc) return card('Your phone', [], [el('p', { className: 'agent-note', text: 'Access for other devices is turned on and off on the PC that runs Jarvis.' })]);
    const on = phone ? phone.enabled : Boolean(data.remoteAccess);
    const forced = phone?.forced;
    return card('Your phone', [chip(on ? 'on' : 'off', on ? 'ok' : '')], [
      el('div', { className: 'agent-switch' }, [
        button('agent-phone-access', {
          className: 'switch' + (on ? ' is-on' : ''), id: 'agent-phone-access', role: 'switch', disabled: !phone || Boolean(forced),
          ariaLabel: 'Let my phone and other paired devices connect', attrs: { 'aria-checked': String(on), 'aria-describedby': 'agent-phone-note' }, html: '<span class="switch-knob"></span>'
        }),
        el('span', { text: 'Let my phone and other paired devices connect' })
      ]),
      el('p', { className: 'agent-note', id: 'agent-phone-note', text: 'A paired device can do everything you can do in Jarvis: read your chats, use your files and approve steps. Pair only devices that you control and lock with a PIN. Turning this off disconnects all of them at once.' }),
      forced && el('p', { className: 'agent-note', text: forced === 'environment'
        ? 'The environment variable JARVIS_ALLOW_REMOTE=1 turned this on. Remove it and restart Jarvis to use the switch.'
        : 'This copy of Jarvis was started with access for other devices, so the switch has no effect.' }),
      ...(on && phone ? phoneSteps() : [])
    ]);
  }

  async function loadPhone(fresh = false) {
    const result = await ui.api('/api/agent/phone-access' + (fresh ? '?fresh=1' : '')).catch(() => null);
    if (result) showPhone(result);
  }

  function showPhone(result) {
    phone = result;
    if (cache.devices) cache.devices.remoteAccess = result.enabled;
    if (!shown() || activeTab !== 'devices') return;
    // Drawing the panel again must not take the keyboard focus away.
    const focused = document.activeElement?.id;
    renderDevices();
    if (focused?.startsWith('agent-phone')) byId(focused)?.focus();
  }

  async function agentPhoneAccess(target) {
    if (target.disabled) return;
    const enabled = !phone?.enabled;
    target.disabled = true;
    try {
      showPhone(await ui.api('/api/agent/phone-access', { method: 'PUT', body: { enabled } }));
      byId('agent-phone-access')?.focus();
      setStatus(enabled ? 'Paired devices can connect now.' : 'Other devices can no longer connect.', 'ok');
    } catch (error) {
      target.disabled = false;
      throw error;
    }
  }

  async function agentPhoneCheck() {
    setStatus('Asking Tailscale...');
    await loadPhone(true);
    setStatus('');
  }

  async function agentPhoneCopy(target) {
    const { text } = target.dataset;
    if (window.jarvisDesktop?.copyText) await window.jarvisDesktop.copyText(text);
    else await navigator.clipboard.writeText(text);
    toast('Command copied');
  }

  function renderDevices() {
    const data = cache.devices || { devices: [], audit: [] };
    const wrap = el('div', { className: 'agent-section' });
    const steps = Boolean(data.onThisPc && phone?.enabled);
    wrap.append(sectionHead('Devices',
      'Connect your phone or another browser to Jarvis on this PC, or create a token for the command line. Access from other devices is off until you turn it on.'));
    wrap.append(phoneCard(data));
    const info = [
      el('div', { className: 'agent-chips' }, [
        chip('host: ' + (data.hostname || 'this PC')),
        chip('served at ' + window.location.origin)
      ]),
      el('p', { className: 'agent-note', text: 'Programs on this PC do not need to pair. Another device needs a pairing code or a token. Jarvis stores only fingerprints of them, so each one is shown once.' }),
      el('div', { className: 'agent-actions' }, [
        !steps && button('agent-device-pair', { className: 'primary-button', label: 'New pairing code' }),
        button('agent-device-token', { className: 'secondary-button', label: 'Create CLI token' })
      ])
    ];
    if (devicePairing && !steps) info.push(pairingBox());
    if (issuedToken) {
      info.push(el('div', { className: 'agent-pairing is-secret' }, [
        el('strong', { text: 'CLI token (shown once - copy it now)' }),
        el('pre', { className: 'agent-output', text: issuedToken }),
        el('p', { className: 'agent-meta', text: 'Use this token for Bearer authentication with /api/cli/chat. Store it securely. Anyone with this token can access Jarvis.' })
      ]));
    }
    wrap.append(el('div', { className: 'agent-card' }, [el('h4', { text: 'Pairing and tokens' }), ...info]));

    const devices = data.devices || [];
    wrap.append(el('h4', { className: 'agent-subhead', text: 'Paired browsers and CLI tokens (' + devices.length + ')' }));
    if (!devices.length) wrap.append(empty('No paired browsers or CLI tokens yet.'));
    for (const device of devices) {
      wrap.append(card(device.name, [device.active ? chip('active', 'ok') : chip('revoked', 'error'), chip(device.lastUsedAt ? 'last used ' + new Date(device.lastUsedAt).toLocaleString() : 'never used')], [
        el('p', { className: 'agent-meta', text: 'Created ' + new Date(device.createdAt).toLocaleString() + ' · ' + device.id }),
        el('div', { className: 'agent-card-foot' }, [
          el('span', { className: 'agent-meta', text: device.active ? 'Session or token is valid' : 'Revoked ' + new Date(device.revokedAt).toLocaleString() }),
          device.active ? button('agent-device-revoke', { className: 'ghost-button small-button agent-danger', label: 'Revoke', ariaLabel: 'Revoke ' + device.name, dataset: { id: device.id } }) : null
        ])
      ]));
    }
    const audit = data.audit || [];
    if (audit.length) {
      wrap.append(el('h4', { className: 'agent-subhead', text: 'Recent web and CLI access' }));
      wrap.append(el('ul', { className: 'agent-audit' }, audit.slice(0, 12).map(entry =>
        el('li', { text: new Date(entry.at).toLocaleString() + ' · ' + entry.kind }))));
    }
    panel().replaceChildren(wrap);
  }

  async function agentDevicePair() {
    const pairing = await ui.api('/api/agent/devices/pairing', { method: 'POST', body: {} });
    if (!shown() || activeTab !== 'devices') return;
    devicePairing = pairing;
    renderDevices();
    setStatus('Pairing code created.', 'ok');
  }
  async function agentDeviceToken() {
    const created = await ui.api('/api/agent/devices/token', { method: 'POST', body: { name: 'Jarvis CLI' } });
    if (!shown() || activeTab !== 'devices') return;
    issuedToken = created.token || '';
    await loadTab('devices', { quiet: true });
    setStatus('CLI token created. Copy it now; it will not be shown again.', 'ok');
  }
  async function agentDeviceRevoke(target) {
    const id = target?.dataset?.id;
    if (!id) return;
    await ui.api('/api/agent/devices/' + encodeURIComponent(id) + '/revoke', { method: 'POST', body: {} });
    issuedToken = '';
    await loadTab('devices', { quiet: true });
    toast('Access revoked');
  }

  // -------------------------------------------------------------------------
  // Panel dispatch
  // -------------------------------------------------------------------------

  function renderPanel() {
    if (!panel() || !shown()) return;
    syncTabs();
    switch (activeTab) {
      case 'memory': renderMemory(); break;
      case 'skills': renderSkills(); break;
      case 'mcp': renderMcp(); break;
      case 'tasks': renderTasks(); break;
      case 'gateways': renderGateways(); break;
      case 'sandbox': renderSandbox(); break;
      case 'devices': renderDevices(); break;
      default: renderMemory();
    }
  }

  function resetForTests() {
    for (const key of Object.keys(cache)) delete cache[key];
    editingSkill = editingMcp = null;
    selectedTaskId = taskDetail = null;
    pairCodes = {};
    devicePairing = null;
    issuedToken = '';
    phone = null;
    lastSandboxRun = null;
    sandboxBusy = false;
    clearPoll();
  }

  return {
    openAgent, closeAgent, agentRefresh, agentTab, showDevices,
    agentPreference, agentLearned, agentDraft, draftSkill, agentTaskResume, watchAgentTasks,
    agentMemoryAdd, agentMemoryDelete, agentMemoryApprove, agentMemoryReject, agentMemoryExport,
    agentSkillNew, agentSkillEdit, agentSkillSave, agentSkillCancel, agentSkillDelete,
    agentMcpNew, agentMcpEdit, agentMcpSave, agentMcpCancel, agentMcpDelete, agentMcpRefresh, agentMcpTest,
    agentTaskCreate, agentTaskCancel, agentTaskView, agentTaskPatch,
    agentGatewaySave, agentGatewayRemove, agentGatewayPair, agentGatewayUnpair,
    agentSandboxSave, agentSandboxRun, agentJobStop,
    agentDevicePair, agentDeviceToken, agentDeviceRevoke, agentPhoneAccess, agentPhoneCheck, agentPhoneCopy,
    agentTabKeys: event => {
      const tabs = TABS.map(tab => byId('agent-tab-' + tab)).filter(Boolean);
      const index = tabs.indexOf(event.target);
      if (index < 0) return false;
      let next = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next < 0) return false;
      event.preventDefault();
      const target = tabs[next];
      agentTab(target).then(() => byId('agent-tab-' + target.dataset.tab)?.focus()).catch(() => {});
      return true;
    },
    resetForTests
  };
}
