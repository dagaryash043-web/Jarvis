import { el } from '../ui.js';
import { icon } from './icons.js';
import { press, runPress, row, explain, toggle, focusBack } from './parts.js';
import { general, appearance, background, shortcuts, answers, tools, devices, data, about } from './basics.js';
import { providers } from './providers.js';
import { models } from './models.js';
import { local } from './local.js';
import {market,migrate,whatsapp} from './setup.js';
import { usage } from './usage.js';

// Settings fill the window: pages on the left, one page on the right. Every
// change is saved at once. A change that fails goes back to what is stored.
const GROUPS = [[general, appearance, background, shortcuts], [providers, models, local, market, answers], [tools, devices, whatsapp, migrate], [usage, data, about]];
const PAGES = GROUPS.flat();
const byId = id => document.getElementById(id);

export function createSettings(ui) {
  const { state, api } = ui, dialog = byId('settings-dialog');
  let page = null, visit = 0, opener = null, queue = Promise.resolve(), hintTimer = null, remote = false;

  // ---- Frame ----------------------------------------------------------------
  const tab = item => press('page', () => show(item.id), {
    className: 'set-tab', id: 'tab-' + item.id, role: 'tab', label: item.title, icon: item.icon,
    dataset: { page: item.id }, attrs: { 'aria-controls': 'settings-page', 'aria-selected': 'false', tabindex: '-1' }
  });
  const marker = el('span', { className: 'set-marker', attrs: { 'aria-hidden': 'true' } });
  const tabs = el('div', { className: 'set-tabs', attrs: { role: 'tablist', 'aria-label': 'Settings pages', 'aria-orientation': 'vertical' } },
    [marker, ...GROUPS.map(group => el('div', { className: 'set-group', attrs: { role: 'presentation' } }, group.map(tab)))]);
  const query = el('input', { id: 'settings-search', type: 'search', className: 'set-filter-input', attrs: { placeholder: 'Search settings', 'aria-label': 'Search settings and providers', autocomplete: 'off', spellcheck: 'false', 'aria-controls': 'settings-results' } });
  const results = el('div', { id: 'settings-results', className: 'set-results', attrs: { role: 'group', 'aria-label': 'Search results' } });
  results.hidden = true;
  const picker = el('select', { id: 'settings-page-picker', className: 'set-select', attrs: { 'aria-label': 'Settings page' } });
  const closeButton = extra => press('close', close, { className: 'set-back', icon: 'back', label: 'Back to Jarvis', ...extra });
  const hint = el('span', { id: 'settings-saved', className: 'set-saved', attrs: { role: 'status' } });
  const title = el('h2', { id: 'settings-title' }), note = el('p', { className: 'set-page-note' });
  const headActions = el('div', { className: 'set-head-actions' });
  const body = el('div', { className: 'set-body' });
  const panel = el('section', { id: 'settings-page', className: 'set-page', attrs: { role: 'tabpanel', tabindex: '-1' } }, [
    el('header', { className: 'set-head' }, [el('div', { className: 'set-head-text' }, [title, note]), hint, headActions]), body
  ]);
  const shell = el('div', { className: 'set-shell' }, [
    el('div', { className: 'set-top' }, [closeButton({ ariaLabel: 'Back to Jarvis' }), picker]),
    el('aside', { className: 'set-rail', attrs: { 'aria-label': 'Settings' } }, [
      closeButton({ id: 'settings-back' }),
      el('div', { className: 'set-filter is-quiet' }, [icon('search'), query]),
      el('div', { className: 'set-rail-list' }, [tabs, results])
    ]),
    panel
  ]);
  dialog.append(shell);

  // ---- Saving ---------------------------------------------------------------
  function saved(text = 'Saved') {
    clearTimeout(hintTimer);
    hint.textContent = text;
    hint.classList.add('is-on');
    hintTimer = setTimeout(() => { hint.classList.remove('is-on'); hintTimer = setTimeout(() => { hint.textContent = ''; }, 250); }, 1600);
  }
  function failed(control, message) {
    if (!control?.isConnected || !explain(control, message)) ui.showToast(message, 'error');
  }
  // One after the other: a slow answer never brings back an older value.
  function save(patch, control) {
    explain(control, '');
    const run = queue.then(() => api('/api/settings', { method: 'PUT', body: patch }));
    queue = run.catch(() => {});
    return run.then(settings => {
      state.settings = settings;
      ui.updateModelChip();
      ui.renderUser();
      saved();
      return true;
    }, error => { failed(control, error.message); return false; });
  }
  // For work that is not a plain setting, with the same hint and the same errors.
  async function attempt(work, control, done = 'Saved') {
    explain(control, '');
    try { const value = await work(); if (done) saved(done); return value ?? true; }
    catch (error) { failed(control, error.message); return false; }
  }

  const kit = {
    ui, state, api, save, saved, failed, attempt, show, close, again, visit: () => { const mine = visit; return () => mine === visit && dialog.open; },
    get remote() { return remote; },
    row: (id, control, extra = {}) => { const { title, note } = page.rows[id]; return row({ id, title, note, ...extra }, control); },
    switchFor: (id, key, label) => toggle(id, state.settings[key] === true || key === 'releaseGpu' && state.settings[key] !== false, (on, node) => save({ [key]: on }, node), { label }),
    actions: (...nodes) => headActions.replaceChildren(...nodes)
  };

  // ---- Pages ----------------------------------------------------------------
  function mark() {
    const active = byId('tab-' + page.id);
    marker.style.setProperty('--y', active.offsetTop + 'px');
    marker.classList.toggle('is-ready', active.offsetHeight > 0);
  }
  function draw() {
    visit++;
    headActions.replaceChildren();
    body.replaceChildren();
    title.textContent = page.title;
    note.textContent = page.note || '';
    note.hidden = !page.note;
    page.render(kit, body);
  }
  function show(id, rowId, { focus = true } = {}) {
    const next = PAGES.find(item => item.id === id) || general, changed = next !== page;
    if (changed) page?.leave?.(kit);
    page = next;
    for (const item of PAGES) {
      const node = byId('tab-' + item.id), active = item === page;
      node.setAttribute('aria-selected', String(active));
      node.tabIndex = active ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', 'tab-' + page.id);
    picker.value = page.id;
    draw();
    mark();
    if (changed) {
      shell.scrollTop = 0;
      body.classList.remove('is-new');
      void body.offsetWidth;
      body.classList.add('is-new');
    }
    if (rowId) return point(rowId);
    if (focus && document.activeElement?.closest('.set-results')) byId('tab-' + page.id).focus();
  }
  // Draw the same page again and keep the place and the focus of the reader.
  function again() {
    if (!dialog.open || !page) return;
    const active = body.contains(document.activeElement) ? document.activeElement : null, top = shell.scrollTop;
    const { press: name, id } = active?.dataset || {};
    draw();
    shell.scrollTop = top;
    if (!active) return;
    (active.id && byId(active.id) || name && body.querySelector('[data-press="' + name + '"]' + (id ? '[data-id="' + CSS.escape(id) + '"]' : '')) || panel).focus({ preventScroll: true });
  }
  function point(rowId) {
    const target = body.querySelector('[data-row="' + CSS.escape(rowId) + '"]');
    if (!target) { panel.focus({ preventScroll: true }); return; }
    target.scrollIntoView({ block: 'center' });
    target.classList.add('is-found');
    setTimeout(() => target.classList.remove('is-found'), 1900);
    (target.querySelector('input,select,textarea,button') || panel).focus({ preventScroll: true });
  }

  // ---- Search ---------------------------------------------------------------
  let known = [];
  async function loadKnown() {
    const list = await api('/api/providers').then(result => result.providers, () => []);
    known = Array.isArray(list) ? list : [];
    if (query.value.trim()) find();
  }
  function find() {
    const words = query.value.toLowerCase().split(/\s+/).filter(Boolean);
    results.hidden = !words.length;
    tabs.hidden = words.length > 0;
    if (!words.length) { mark(); return; }
    const fits = text => { const low = text.toLowerCase(); return words.every(word => low.includes(word)); };
    const hit = (label, about, drawing, run) => press('result', run, { className: 'set-result', icon: drawing, children: [
      el('span', { className: 'set-result-text' }, [el('span', { text: label }), about && el('small', { text: about })])] });
    const pages = offered().filter(item => fits(item.title + ' ' + (item.words || ''))).map(item => hit(item.title, '', item.icon, () => show(item.id)));
    const rows = offered().flatMap(item => Object.entries(item.rows || {})
      .filter(([, info]) => fits([info.title, info.note, info.words].join(' ')))
      .map(([id, info]) => hit(info.title, item.title, item.icon, () => show(item.id, id))));
    const services = known.filter(item => fits(item.name + ' ' + item.id)).slice(0, 12)
      .map(item => hit(item.name, item.connection ? 'Connected' : 'Connect', 'plug', () => { providers.find(item); show('providers', item.id); }));
    const group = (label, hits) => hits.length ? [el('h3', { text: label }), ...hits] : [];
    const all = [...group('Pages', pages), ...group('Settings', rows.slice(0, 20)), ...group('Providers', services)];
    results.replaceChildren(...all.length ? all : [el('p', { className: 'set-empty', text: 'Nothing found. Try another word.' })]);
  }
  query.addEventListener('input', find);
  query.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && query.value) { event.preventDefault(); event.stopPropagation(); query.value = ''; find(); }
    if (event.key === 'Enter') { event.preventDefault(); results.querySelector('button')?.click(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); (results.hidden ? byId('tab-' + page.id) : results.querySelector('button'))?.focus(); }
  });

  // ---- Keyboard -------------------------------------------------------------
  shell.addEventListener('keydown', event => {
    const inTabs = event.target.closest?.('.set-tab'), inResults = event.target.closest?.('.set-result');
    if (!inTabs && !inResults) return;
    const list = [...shell.querySelectorAll(inTabs ? '.set-tab:not([hidden])' : '.set-result')], at = list.indexOf(inTabs || inResults);
    const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (inResults && to < 0) return query.focus();
    const next = list[(to + list.length) % list.length];
    if (inTabs) show(next.dataset.page, null, { focus: false });
    next.focus();
  });
  // Pages that only the desktop app has are missing in a paired browser.
  const offered = () => PAGES.filter(item => !byId('tab-' + item.id).hidden);
  picker.addEventListener('change', () => { show(picker.value, null, { focus: false }); picker.focus(); });

  // ---- Open and close -------------------------------------------------------
  function open(id, rowId) {
    if (!state.settings) return;
    ui.closeComposerMenu();
    ui.closeChatMenu();
    if (!dialog.open) {
      opener = document.activeElement;
      ui.openDialog('settings-dialog');
      if (query.value) { query.value = ''; find(); }
      api('/api/web/session').then(session => { remote = session?.remote === true; }, () => {});
      picker.replaceChildren(...offered().map(item => el('option', { text: item.title, attrs: { value: item.id } })));
      void loadKnown();
    }
    show(id || page?.id || 'general', rowId);
    if (!rowId) (byId('tab-' + page.id).offsetParent ? byId('tab-' + page.id) : picker).focus();
  }
  // A text that is still being typed is saved when its field loses the focus.
  const settle = () => { if (body.contains(document.activeElement)) document.activeElement.blur(); };
  function close() { settle(); ui.closeDialog('settings-dialog'); }
  dialog.addEventListener('cancel', settle);
  dialog.addEventListener('close', () => {
    page?.leave?.(kit);
    visit++;
    focusBack(opener);
  });

  return {
    openSettings: open, settingsPress: runPress, settingsChanged: again,
    openLocalModelsTab: () => open('local'), refreshModelsFromInput: () => local.refresh(kit), testConnection: () => local.test(kit)
  };
}
