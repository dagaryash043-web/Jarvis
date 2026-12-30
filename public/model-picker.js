import { el, button } from './ui.js';
import { icon } from './settings/icons.js';
import { press, badge, logo, tokens, price, focusBack } from './settings/parts.js';

// Choosing the model for both chats: search first, then favourites, recent
// ones, models on this PC and every connected provider. Only the rows in view
// exist in the page, so thousands of models stay quick.
const byId = id => document.getElementById(id);
const plain = text => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, ' ').trim();
const hostOf = value => { try { return new URL(value).host; } catch { return value || ''; } };

// One wrong, missing or extra letter, compared with the start of a word.
function almost(word, text) {
  if (word.length < 4) return false;
  return text.split(' ').some(part => [word.length - 1, word.length, word.length + 1].some(size => {
    const other = part.slice(0, size);
    if (other.length < word.length - 1) return false;
    let i = 0;
    while (i < word.length && word[i] === other[i]) i++;
    let a = word.length, b = other.length;
    while (a > i && b > i && word[a - 1] === other[b - 1]) { a--; b--; }
    return a - i <= 1 && b - i <= 1;
  }));
}
export function rank(items, query) {
  const words = plain(query).split(' ').filter(Boolean), tight = words.join('');
  const score = item => {
    if (!words.every(word => item.find.includes(word)) && !(tight.length > 2 && item.tight.includes(tight))) return -1;
    const name = plain(item.name);
    return name === words.join(' ') ? 0 : name.startsWith(words[0]) ? 1 : (' ' + name).includes(' ' + words[0]) ? 2 : name.includes(words[0]) ? 3 : 4;
  };
  let found = items.map(item => [score(item), item]).filter(([points]) => points >= 0);
  if (found.length < 3) {
    const have = new Set(found.map(([, item]) => item));
    found.push(...items.filter(item => !have.has(item) && words.every(word => item.find.includes(word) || almost(word, item.find))).map(item => [9, item]));
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, item]) => item);
}

export function createModelPicker(ui) {
  const { state, api, showToast, closeDialog } = ui, dialog = byId('model-dialog');
  const names = new Map();
  let magma = null;
  let data = null, items = [], rows = [], marked = 0, opener = null, server = null, turn = 0, drawn = '', rowSize = 34, total = 0, pointer = [0, 0];

  // ---- Names, also used by the chips of both chats ----------------------------
  function nameOfModel(id) {
    const own = (state.settings?.cloudModels || []).find(item => item.id === id);
    return own?.name || names.get(id) || (String(id).startsWith('p:') ? String(id).split('/').at(-1) : 'Cloud model');
  }
  function rememberModel(item) { names.set(item.id, item.name); ui.updateModelChip(); }
  const isActive = (type, id) => {
    const now = state.settings?.activeModel || { type: 'local' };
    if (type === 'magma') return now.type === 'local' && state.settings.model === id && state.settings.baseUrl === magma?.baseUrl;
    if (type === 'local' && magma?.ready && state.settings.model === magma.model && state.settings.baseUrl === magma.baseUrl) return false;
    if (type === 'endpoint') return now.type === 'local' && state.settings.model === id;
    return now.type === type && (type === 'local' || type === 'agent' || (type === 'account' ? now.provider : now.id) === id);
  };

  // ---- Frame ----------------------------------------------------------------
  const query = el('input', { id: 'model-search', type: 'search', className: 'set-filter-input', attrs: { role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'model-list', 'aria-autocomplete': 'list', 'aria-label': 'Search models', placeholder: 'Search models', autocomplete: 'off', spellcheck: 'false' } });
  const list = el('div', { id: 'model-list', className: 'pick-list', attrs: { role: 'listbox', 'aria-label': 'Models' } });
  const sticky = el('div', { className: 'pick-sticky', attrs: { 'aria-hidden': 'true' } });
  const view = el('div', { className: 'pick-view' }, [sticky, list]);
  const facts = el('aside', { className: 'pick-facts', attrs: { 'aria-label': 'About the marked model' } });
  const status = el('p', { id: 'agent-check', className: 'pick-status', attrs: { role: 'status' } });
  const scanButton=press('scan-pc',async()=>{
    scanButton.disabled=true;
    const opening=turn;
    status.textContent='Looking for GGUF files on your PC…';
    try{
      const result=await ui.rescanLocalModels();
      if(!dialog.open || opening!==turn)return;
      if(!result){status.textContent='Could not scan your PC. Try again.';return;}
      query.value='';
      refresh();
      const index=rows.findIndex(r=>r.item?.type==='gguf');
      view.scrollTop=0;
      mark(index<0?1:index);
      status.textContent=result.models.length
        ? result.models.length+' GGUF file'+(result.models.length===1?'':'s')+' found. Select a file to load it on your PC.'
        : 'No GGUF files found. Save a .gguf model in Downloads or Models on your PC, then scan again.';
    }finally{scanButton.disabled=false;}
  },{className:'set-button is-quiet',id:'picker-scan',label:'Scan PC'});
  dialog.append(el('div', { className: 'pick' }, [
    el('header', { className: 'pick-head' }, [el('h2', { id: 'model-dialog-title', className: 'sr-only', text: 'Choose model' }), el('div', { className: 'set-filter' }, [icon('search'), query]),
      scanButton,button('close-model-dialog', { className: 'set-icon-button', ariaLabel: 'Close model picker', title: 'Close', children: [icon('close')] })]),
    el('div', { className: 'pick-middle' }, [view, facts]), status,
    el('footer', { className: 'pick-foot' }, [
      button('browse-endpoint', { id: 'browse-endpoint', className: 'set-button is-quiet', label: 'Browse server models', title: 'List the models of your local server' }),
      button('open-settings', { className: 'set-button is-quiet', label: 'Connect a provider', dataset: { page: 'providers' } }),
      button('open-settings', { className: 'set-button is-quiet', label: 'Manage models', dataset: { page: 'models' } }),
      el('span', { className: 'pick-keys', attrs: { 'aria-hidden': 'true' } }, [el('kbd', { text: '↵' }), 'use', el('kbd', { text: 'Ctrl F' }), 'favourite'])])
  ]));

  // ---- What there is to choose ----------------------------------------------
  function collect() {
    const { settings } = state, all = [], likes = new Set(data?.favourites || []), own = new Map((settings.cloudModels || []).map(item => [item.id, item]));
    const add = (group, type, id, name, sub, more = {}) => all.push({ group, type, id, name, sub, ...more });
    add('On this PC', 'local', '', 'Local model', (settings.model || 'Auto') + ' · ' + hostOf(settings.baseUrl), { about: 'Your local server' });
    if (magma?.ready) add('On this PC', 'magma', magma.model, magma.model, 'AMD GPU · 262K · experimental', {
      about: 'Runs on this PC and sets your local server to 127.0.0.1:3218. Keep Magma running while you chat.'
    });
    const files = state.localLoaded || state.localModels.length ? state.localModels.map(item => ({ id: item.id, name: item.title, size: item.sizeLabel })) : data?.local || [];
    for (const item of files) add('On this PC', 'gguf', item.id, item.name, typeof item.size === 'number' ? (item.size / 1024 ** 3).toFixed(1) + ' GB' : item.size, { about: 'GGUF file, run by Jarvis', liked: likes.has(item.id), likeable: true });
    for (const id of server || []) add('Server models', 'endpoint', id, id, hostOf(settings.baseUrl), { about: 'Your local server' });
    // Until the full list is there, the connections known from the settings are enough.
    for (const item of data ? [] : own.values()) add('Your connections', 'cloud', item.id, item.name, item.model + ' · ' + hostOf(item.baseUrl), { about: hostOf(item.baseUrl) });
    const { activeModel } = settings;
    if (activeModel?.type === 'account') add('Accounts', 'account', activeModel.provider, ui.modelLabel(), 'Your account', { about: 'An account connected earlier' });
    if (state.codexInstalled || settings.activeModel?.type === 'agent') add('Accounts', 'agent', '', 'Codex agent', 'Cloud · multi-step tasks, images and files', { about: 'Uses your signed-in Codex and its cloud allowance. New turns, custom assistant instructions, attachments and permitted tool results are sent to the service.' });
    for (const item of data?.models || []) { names.set(item.id, item.name); const mine = own.get(item.id); add(mine ? 'Your connections' : item.providerName, 'cloud', item.id, item.name, mine ? mine.model + ' · ' + hostOf(mine.baseUrl) : item.providerName, { model: item, hidden: item.shown === false, liked: likes.has(item.id), likeable: true }); }
    for (const item of all) { item.find = plain([item.name, item.sub, item.id, item.model?.family].join(' ')); item.tight = item.find.replaceAll(' ', ''); }
    items = all;
  }

  function arrange() {
    const wanted = plain(query.value), out = [], used = new Set();
    const group = (title, entries, show) => { if (!entries.length) return; out.push({ title }); for (const item of entries) { used.add(item); out.push({ item, show }); } };
    if (wanted) {
      const found = rank(items, query.value);
      group(found.length + (found.length === 1 ? ' result' : ' results'), found, true);
    } else {
      const byKey = new Map(items.filter(item => item.id && item.type !== 'endpoint').map(item => [item.id, item]));
      group('Favourites', (data?.favourites || []).map(id => byKey.get(id)).filter(Boolean), true);
      group('Recent', (data?.recent || []).map(id => byKey.get(id)).filter(item => item && !used.has(item)).slice(0, 5), true);
      const groups = Map.groupBy(items.filter(item => !item.hidden && !used.has(item)), item => item.group);
      for (const [title, entries] of groups) group(title, entries, false);
    }
    rowSize = matchMedia('(pointer: coarse)').matches || innerWidth < 640 ? 46 : 34;
    let y = 6;
    total = 0;
    rows = out.map(entry => { const row = { ...entry, y, order: entry.item ? ++total : 0 }; y += entry.title ? 30 : rowSize; return row; });
    list.style.height = y + 6 + 'px';
    drawn = '';
  }

  // ---- Drawing --------------------------------------------------------------
  function draw() {
    const top = view.scrollTop, bottom = top + view.clientHeight;
    let from = 0, to = rows.length;
    while (from < to) { const middle = (from + to) >> 1; if (rows[middle].y + rowSize < top - 200) from = middle + 1; else to = middle; }
    let end = from;
    while (end < rows.length && rows[end].y < bottom + 200) end++;
    const heading = rows.findLast(row => row.title && row.y < top + 1)?.title || '';
    if (sticky.textContent !== heading) sticky.textContent = heading;
    sticky.hidden = !heading;
    const key = [from, end, marked].join();
    if (key === drawn) return;
    drawn = key;
    list.replaceChildren(...rows.slice(from, end).map((row, i) => line(row, from + i)));
    const active = rows[marked]?.item;
    if (active) query.setAttribute('aria-activedescendant', 'model-row-' + marked); else query.removeAttribute('aria-activedescendant');
  }
  const own = item => item.group === 'Your connections';
  function line(row, index) {
    if (row.title) { const head = el('div', { className: 'pick-title', text: row.title, attrs: { role: 'presentation' } }); head.style.transform = 'translateY(' + row.y + 'px)'; return head; }
    const { item } = row, on = isActive(item.type, item.id);
    const main = button('pick-model', { className: 'pick-row' + (index === marked ? ' is-marked' : '') + (on ? ' is-active' : ''), id: 'model-row-' + index, role: 'option',
      dataset: { type: item.type, id: item.id, index }, attrs: { 'aria-selected': String(on), tabindex: '-1', 'aria-setsize': total, 'aria-posinset': row.order },
      children: [el('span', { className: 'pick-check' }, on ? [icon('check', 14)] : []), item.model && !/^(?:custom-|[0-9a-f]{8}-[0-9a-f]{4}-)/.test(item.model.provider) ? logo(item.model.provider) : icon(item.type === 'agent' || item.type === 'account' ? 'browser' : item.type === 'cloud' ? 'plug' : 'chip', 14),
        el('span', { className: 'pick-name', text: item.name }), item.type==='gguf' && !on && badge('Load','on'),
        item.model?.free && badge('Free', 'ok'), item.model?.status === 'beta' && badge('Beta', 'warn'), item.model?.latest && badge('Latest'), on && badge('Active', 'on'),
        (row.show || !item.model || own(item)) && el('span', { className: 'pick-sub', text: row.show && item.group !== item.sub ? [item.group, item.model ? '' : item.sub].filter(Boolean).join(' · ') : item.sub })].filter(Boolean) });
    const parts = [main];
    if (item.likeable) parts.push(press('favourite', () => { like(item); query.focus(); }, { className: 'pick-star' + (item.liked ? ' is-on' : ''), icon: 'star', ariaLabel: (item.liked ? 'Remove favourite ' : 'Add favourite ') + item.name, attrs: { tabindex: '-1', 'aria-pressed': String(item.liked) } }));
    const node = el('div', { className: 'pick-line', attrs: { role: 'presentation' } }, parts);
    node.style.transform = 'translateY(' + row.y + 'px)';
    node.style.height = rowSize - 2 + 'px';
    return node;
  }
  function mark(index, { scroll = true } = {}) {
    marked = Math.max(0, Math.min(index, rows.length - 1));
    if (rows[marked]?.title) marked++;
    const row = rows[marked];
    if (scroll && row) {
      if (row.y < view.scrollTop + 34) view.scrollTop = rows[marked - 1]?.title ? row.y - 36 : row.y - 34;
      else if (row.y + rowSize > view.scrollTop + view.clientHeight) view.scrollTop = row.y + rowSize - view.clientHeight + 6;
    }
    draw();
    describe();
  }
  function describe() {
    const item = rows[marked]?.item, model = item?.model;
    if (!item) { facts.replaceChildren(el('p', { className: 'set-empty', text: query.value ? 'No model matches. Try a shorter word.' : '' })); return; }
    const line = (label, value) => value ? [el('dt', { text: label }), el('dd', { text: value })] : [];
    const has = (label, yes) => el('li', { className: yes ? 'is-yes' : 'is-no' }, [icon(yes ? 'check' : 'close', 14), label, el('span', { className: 'sr-only', text: yes ? ': yes' : ': no' })]);
    facts.replaceChildren(el('h3', { text: item.name }), el('p', { className: 'set-row-note', text: model ? model.providerName + ' · ' + model.model : item.about }), el('dl', {}, model ? [
      ...line('Context', tokens(model.context)), ...line('Longest reply', tokens(model.output)), ...line('Price per million tokens', model.free ? 'Free' : price(model.cost)), ...line('Released', model.released)] : line('Details', item.sub)),
    model ? el('ul', { className: 'pick-can' }, [...['image', 'pdf', 'audio', 'video'].map(kind => has({ image: 'Images', pdf: 'PDF', audio: 'Audio', video: 'Video' }[kind], model.input?.includes(kind))), has('Reasoning', model.reasoning), has('Tools', model.tools)]) : '');
  }

  // ---- Actions --------------------------------------------------------------
  async function like(item) {
    if (!item?.likeable) return;
    const on = !item.liked;
    data.favourites = on ? [...data.favourites, item.id] : data.favourites.filter(id => id !== item.id);
    const at = view.scrollTop, stay = marked;
    const redraw = () => { collect(); arrange(); view.scrollTop = at; const same = rows.findIndex(row => row.item?.type === item.type && row.item.id === item.id); mark(query.value ? same : Math.min(stay, rows.length - 1), { scroll: false }); };
    redraw();
    try { await api('/api/model-picker', { method: 'PUT', body: { favourite: { id: item.id, on } } }); status.textContent = item.name + (on ? ' is a favourite now.' : ' is no longer a favourite.'); }
    catch (error) {
      data.favourites = on ? data.favourites.filter(id => id !== item.id) : [...data.favourites, item.id];
      redraw();
      status.textContent = error.message;
    }
  }

  async function chooseModelOption(type, id) {
    const mine = ++turn;
    if (!state.settings) return;
    if (type === 'gguf') {
      status.textContent='Checking the model file…';
      return ui.useLocalModel(id,{verifyHeader:true});
    }
    if (type === 'account') return ui.useAccountModel(id);
    const activeModel = type === 'cloud' ? { type: 'cloud', id } : { type: type === 'agent' ? 'agent' : 'local' };
    try {
      if (type === 'agent') {
        status.textContent = 'Checking Codex connection…';
        const { model } = await api('/api/agent/check', { method: 'POST' });
        if (!dialog.open || mine !== turn) return;
        status.textContent = 'Connected to ' + model;
      }
      let next = type === 'endpoint' ? { activeModel, model: id } : { activeModel };
      if (type === 'magma') {
        const service = await api('/api/magma');
        if (!dialog.open || mine !== turn) return;
        if (!service.ready || service.model !== id) throw Error('Magma is no longer available.');
        next = { activeModel, model: id, baseUrl: service.baseUrl };
      }
      state.settings = await api('/api/settings', { method: 'PUT', body: next });
      ui.updateModelChip();
      ui.settingsChanged();
      closeDialog('model-dialog');
      showToast('Now using ' + ui.modelLabel());
    } catch (error) {
      status.textContent = error.message;
      if (!dialog.open) showToast(error.message, 'error');
    }
  }
  function pickModel(target) {
    const { type, id } = target.dataset;
    return Promise.resolve(chooseModelOption(type, id)).catch(error => { status.textContent = error.message; });
  }
  async function browseEndpoint() {
    status.textContent = 'Loading models…';
    const result = await api('/api/models?baseUrl=' + encodeURIComponent(state.settings.baseUrl)).catch(error => ({ error: error.message }));
    if (!result.models?.length) { status.textContent = result.error || 'No models available on this server.'; return; }
    server = result.models.map(item => typeof item === 'string' ? item : item.id);
    status.textContent = server.length + ' models on ' + hostOf(state.settings.baseUrl);
    query.value = '';
    refresh();
    mark(rows.findIndex(row => row.item?.type === 'endpoint'));
    query.focus();
  }

  // ---- Opening and keys -----------------------------------------------------
  function refresh() { collect(); arrange(); }
  function refreshOpenModels(){
    if(!dialog.open)return;
    const current=rows[marked]?.item;
    refresh();
    mark(Math.max(1,rows.findIndex(r=>r.item?.type===current?.type && r.item?.id===current?.id)),{scroll:false});
  }
  function openModelDialog() {
    if (!state.settings) return;
    opener = document.activeElement;
    ui.closeComposerMenu();
    ++turn;
    server = null;
    magma = null;
    query.value = '';
    status.textContent = '';
    ui.openDialog('model-dialog');
    for(const chip of document.querySelectorAll('.composer-model-switch'))delete chip.dataset.new;
    refresh();
    const current = () => { const at = rows.findIndex(row => row.item && isActive(row.item.type, row.item.id)); return at < 0 ? 1 : at; };
    view.scrollTop = 0;
    mark(current());
    if(innerWidth<640 || matchMedia('(pointer: coarse)').matches)scanButton.focus();
    else query.focus();
    const late = () => { if (!dialog.open) return; const item = rows[marked]?.item, moved = query.value || marked !== current(); refresh(); mark(moved ? Math.max(1, rows.findIndex(row => row.item?.type === item?.type && row.item?.id === item?.id)) : current()); };
    api('/api/model-picker').then(result => { data = { favourites: [], recent: [], ...result }; late(); }, () => {});
    ui.loadModelGroups().then(late, () => {});
    const opening = turn;
    api('/api/magma').then(result => {
      if (dialog.open && opening === turn && result?.ready) { magma = result; late(); }
    }, () => {});
  }
  query.addEventListener('input', () => { arrange(); view.scrollTop = 0; mark(1); });
  view.addEventListener('scroll', draw, { passive: true });
  // The list also moves under a still pointer. Only a real move marks a row.
  view.addEventListener('pointermove', event => {
    if(event.pointerType==='touch' || event.buttons)return;
    if (event.clientX === pointer[0] && event.clientY === pointer[1]) return;
    pointer = [event.clientX, event.clientY];
    const index = Number(event.target.closest?.('.pick-line')?.firstChild.dataset.index);
    if (index >= 0 && index !== marked) mark(index, { scroll: false });
  });
  window.addEventListener('resize', () => { if (dialog.open) { arrange(); mark(marked); } });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const step = to => { event.preventDefault(); let next = to; if (rows[next]?.title) next += to < marked ? -1 : 1; mark(next < 1 ? 1 : next); }, page = Math.max(1, Math.floor(view.clientHeight / rowSize) - 1);
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') { event.preventDefault(); void like(rows[marked]?.item); return; }
    if (event.key === 'ArrowDown') step(marked + 1);
    else if (event.key === 'ArrowUp') step(marked - 1);
    else if (event.key === 'PageDown') step(marked + page);
    else if (event.key === 'PageUp') step(marked - page);
    else if (event.ctrlKey && event.key === 'Home') step(0);
    else if (event.ctrlKey && event.key === 'End') step(rows.length - 1);
    else if (event.key === 'Escape' && query.value) { event.preventDefault(); query.value = ''; arrange(); mark(1); query.focus(); }
    else if (event.key === 'Enter' && event.target === query) { event.preventDefault(); const row = byId('model-row-' + marked); if (row) void pickModel(row); }
  });
  dialog.addEventListener('close', () => focusBack(opener));
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.repeat) return;
    const model = event.key === "'" || event.code === 'Quote';
    if (!model && event.key !== ',') return;
    const open = document.querySelector('dialog[open]');
    if (open && open !== dialog || !byId('pair-screen').hidden) return;
    event.preventDefault();
    if (model) { if (open) closeDialog('model-dialog'); else openModelDialog(); }
    else if (!open) ui.openSettings();
  });

  async function nameActiveModel() {
    const { activeModel } = state.settings || {};
    if (activeModel?.type !== 'cloud' || !String(activeModel.id).startsWith('p:') || names.has(activeModel.id)) return;
    const result = await api('/api/model-picker').catch(() => null);
    if (!result) return;
    data = { favourites: [], recent: [], ...result };
    for (const item of result.models) names.set(item.id, item.name);
    ui.updateModelChip();
  }

  return { openModelDialog, refreshOpenModels, chooseModelOption, pickModel, browseEndpoint, nameOfModel, rememberModel, nameActiveModel,
    // For /model <name>: everything else is already in the list of commands.js.
    providerChoices: async () => { data = await api('/api/model-picker').catch(() => data); return (data?.models || []).map(item => ({ type: 'cloud', id: item.id, name: item.name })); } };
}
