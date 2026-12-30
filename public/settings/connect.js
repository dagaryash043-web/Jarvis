import { el } from '../ui.js';
import { icon } from './icons.js';
import { press, field, logo, search, chunks, spinner, badge, copy, count, empty, price, tokens, focusBack } from './parts.js';

// Connecting a provider, step by step in one dialog. Each start gets a number.
// An answer that belongs to an earlier number is thrown away.
let turn = 0, dialog = null, cancel = null, pending = false;
const ICONS = { key: 'key', browser: 'browser', program: 'program' };

function openDialog({ title, back, wide = false }) {
  if (!dialog) {
    dialog = el('dialog', { id: 'connect-dialog', className: 'set-dialog', attrs: { 'aria-labelledby': 'connect-title' } });
    dialog.addEventListener('click', event => { if (event.target === dialog && !pending) dialog.close(); });
    dialog.addEventListener('close', () => { turn++; pending = false; cancel?.(); cancel = null; focusBack(dialog.opener); });
    document.body.append(dialog);
  }
  dialog.classList.toggle('is-wide', wide);
  const body = el('div', { className: 'set-dialog-body' });
  dialog.replaceChildren(el('header', { className: 'set-dialog-head' }, [
    back && press('connect-back', back, { className: 'set-icon-button', icon: 'back', ariaLabel: 'Back' }),
    el('h2', { id: 'connect-title' }, [title]),
    press('connect-close', () => dialog.close(), { className: 'set-icon-button', icon: 'close', ariaLabel: 'Close' })
  ]), body);
  if (!dialog.open) { dialog.opener = document.activeElement; dialog.showModal(); }
  return body;
}
const link = (text, url) => /^https?:\/\//.test(url || '') && el('a', { className: 'set-anchor', attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } }, [text, icon('open', 14)]);
const problem = text => el('p', { className: 'set-row-error', text, attrs: { role: 'alert' } });

export function connect(kit, provider, { done }) {
  const url = '/api/providers/' + encodeURIComponent(provider.id), methods = provider.methods || [];
  const heading = () => [logo(provider.id), 'Connect ' + provider.name];
  const stop = () => { turn++; pending = false; cancel?.(); cancel = null; };

  function choose() {
    stop();
    const body = openDialog({ title: heading() });
    if (!methods.length) { body.append(empty('Jarvis has no way to connect this provider yet.')); return; }
    body.append(el('p', { className: 'set-row-note', text: 'How do you want to connect?' }), el('div', { className: 'set-methods' }, methods.map(method =>
      press('method', () => use(method), { className: 'set-method', icon: ICONS[method.type] || 'plug', disabled: Boolean(method.unavailable), dataset: { id: method.id }, children: [
        el('span', { className: 'set-row-text' }, [el('span', { className: 'set-row-title', text: method.label }), el('span', { className: 'set-row-note', text: method.unavailable || method.description || '' })]), icon('chevron')] }))));
    body.querySelector('.set-method:not(:disabled)')?.focus();
  }
  function use(method) {
    stop();
    if (method.type === 'browser') return signIn(method);
    return form(method);
  }
  const frame = () => openDialog({ title: heading(), back: methods.length > 1 && choose });

  // An API key, or a program on this PC that is already signed in.
  function form(method, kept = {}, error = '') {
    const body = frame(), program = method.type === 'program';
    const fields = method.fields || [], key = fields.some(item => item.name === 'key');
    const inputs = new Map();
    const line = item => {
      const id = 'connect-' + item.name, input = field(id, { type: item.secret ? 'password' : 'text', value: kept[item.name] ?? item.value ?? '', max: 8000 });
      inputs.set(item, input);
      return el('div', { className: 'set-field' }, [el('label', { attrs: { for: id }, text: item.label + (item.optional ? ' (optional)' : '') }), input, item.hint && el('p', { className: 'set-row-note', text: item.hint })]);
    };
    const go = el('button', { type: 'submit', className: 'set-button is-main', text: program ? 'Use this program' : 'Connect', attrs: { disabled: Boolean(method.unavailable) } });
    const note = el('div', { className: 'set-result-line' }, [error && problem(error)]);
    const node = el('form', { className: 'set-form', attrs: { novalidate: true } }, [
      method.description && el('p', { className: 'set-row-note', text: method.description }),
      method.unavailable && el('p', { className: 'set-callout', text: method.unavailable }),
      method.command && el('div', { className: 'set-copy' }, [el('code', { text: method.command }), press('copy-command', async target => { await copy(method.command); target.lastChild.textContent = 'Copied'; }, { label: 'Copy' })]),
      ...fields.map(line), key && link('Get a key', method.keyUrl), note,
      el('div', { className: 'set-dialog-foot' }, [method.unavailable && press('check-again', async target => {
        target.disabled = true;
        const fresh = (await kit.api('/api/providers').catch(() => ({}))).providers?.find(item => item.id === provider.id);
        if (!dialog.open) return;
        const next = fresh?.methods?.find(item => item.id === method.id) || method;
        methods.splice(methods.indexOf(method), 1, next);
        form(next);
      }, { label: 'Check again' }), go])
    ]);
    node.addEventListener('submit', async event => {
      event.preventDefault();
      const missing = [...inputs].find(([item, input]) => !item.optional && !input.value.trim());
      for (const [item, input] of inputs) input.setAttribute('aria-invalid', String(missing?.[0] === item));
      if (missing) { note.replaceChildren(problem('Enter ' + (missing[0].name === 'key' ? 'the API key.' : 'this: ' + missing[0].label + '.'))); missing[1].focus(); return; }
      const mine = ++turn, values = Object.fromEntries([...inputs].map(([item, input]) => [item.name, input.value.trim()]));
      go.disabled = true;
      note.replaceChildren(el('p', { className: 'set-wait', attrs: { role: 'status' } }, [spinner(), 'Checking with ' + provider.name + '…']));
      try {
        const result = await kit.api(url + '/connect', { method: 'POST', body: { method: method.id, fields: values } });
        // Closed meanwhile: the provider is connected all the same, so show it.
        if (mine === turn) finished(result?.warning); else done();
      } catch (failure) {
        if (mine !== turn) return;
        go.disabled = false;
        note.replaceChildren(problem(failure.message));
        const input = [...inputs.values()][0];
        input?.setAttribute('aria-invalid', 'true');
        input?.focus();
      }
    });
    body.append(node);
    (inputs.values().next().value || go).focus();
  }

  // Sign in with an account in the browser. The page is opened from here, the
  // answer arrives at Jarvis, so this step only asks how far it is.
  async function signIn(method) {
    const mine = ++turn, current = () => mine === turn && dialog.open, body = frame();
    pending = true;
    const fail = text => {
      pending = false; cancel = null;
      body.replaceChildren(el('div', { className: 'set-outcome is-bad' }, [icon('alert', 24), problem(text)]),
        el('div', { className: 'set-dialog-foot' }, [press('retry-sign-in', () => use(method), { className: 'set-button is-main', label: 'Try again' })]));
      body.querySelector('button').focus();
    };
    body.append(el('p', { className: 'set-wait', attrs: { role: 'status' } }, [spinner(), 'Starting the sign-in…']));
    let session;
    try { session = await kit.api(url + '/sign-in', { method: 'POST', body: { method: method.id } }); }
    catch (error) { if (current()) fail(error.message); return; }
    const base = url + '/sign-in/' + encodeURIComponent(session.attempt);
    const abandon = () => { kit.api(base, { method: 'DELETE' }).catch(() => {}); };
    if (!current()) { abandon(); return; }
    cancel = abandon;
    const safe = /^https?:\/\//.test(session.url || ''), openPage = () => { if (safe) window.open(session.url, '_blank', 'noopener,noreferrer'); };
    openPage();

    const state = el('span', { text: 'Waiting for you to finish in the browser…' });
    const code = field('connect-code', { placeholder: 'Code or full address', label: 'Code or address from the browser', max: 8000 });
    const answer = el('div', { className: 'set-result-line' });
    const send = el('button', { type: 'submit', className: 'set-button', text: 'Continue' });
    const paste = el('form', { className: 'set-form', attrs: { novalidate: true } }, [
      el('p', { className: 'set-row-note', text: 'After signing in, copy the code you see there. If the page does not load, copy its whole address. Paste it here:' }),
      el('div', { className: 'set-copy' }, [code, send]), answer]);
    const byHand = session.paste || kit.remote;
    const more = el('details', { className: 'set-details' }, [el('summary', { text: 'The browser did not come back?' }), paste]);
    body.replaceChildren(
      el('p', { className: 'set-row-note', text: method.description || 'Sign in on the page that has just opened, then come back here.' }),
      el('p', { className: 'set-wait', attrs: { role: 'status' } }, [spinner(), state]),
      ...session.code ? [el('div', { className: 'set-user-code' }, [el('span', { className: 'set-row-note', text: 'Enter this code there' }), el('div', { className: 'set-copy' }, [el('code', { text: session.code }),
        press('copy-code-text', async target => { await copy(session.code); target.lastChild.textContent = 'Copied'; }, { label: 'Copy' })])])] : [],
      byHand ? paste : more,
      el('div', { className: 'set-dialog-foot' }, [safe && press('copy-address', async target => { await copy(session.url); target.lastChild.textContent = 'Copied'; }, { className: 'set-button is-quiet', label: 'Copy address' }),
        safe && press('open-again', openPage, { icon: 'open', label: 'Open again' })]));
    if (byHand) code.focus(); else body.querySelector('[data-press="open-again"]')?.focus();

    const settle = result => {
      if (!current() || result.status === 'waiting') return false;
      pending = false; cancel = null;
      if (result.status === 'done') finished();
      else fail(result.error || (result.status === 'cancelled' ? 'The sign-in was cancelled.' : 'The sign-in did not work. Try again.'));
      return true;
    };
    paste.addEventListener('submit', async event => {
      event.preventDefault();
      if (!code.value.trim()) { answer.replaceChildren(problem('Paste the code or the address first.')); code.focus(); return; }
      send.disabled = true;
      answer.replaceChildren();
      try { settle(await kit.api(base, { method: 'POST', body: { code: code.value.trim() } })); }
      catch (error) { if (current()) { answer.replaceChildren(problem(error.message)); code.focus(); } }
      send.disabled = false;
    });
    while (current()) {
      await new Promise(resolve => setTimeout(resolve, 1200));
      if (!current()) return;
      try {
        if (settle(await kit.api(base))) return;
        if (current()) state.textContent = 'Waiting for you to finish in the browser…';
      } catch (error) {
        if (!current()) return;
        if (error.status === 404) { fail('This sign-in has expired. Try again.'); return; }
        state.textContent = 'Jarvis did not answer. Trying again…';
      }
    }
  }

  function finished(warning) {
    turn++;
    pending = false; cancel = null;
    done();
    const body = openDialog({ title: [logo(provider.id), provider.name + ' is connected'], wide: true });
    body.append(el('div', { className: 'set-outcome' }, [el('span', { className: 'set-tick' }, [icon('check', 22)]), el('p', { text: warning || 'Choose a model to use it now, or do it later.', attrs: { role: 'status' } })]));
    showModels(kit, provider, body, 'Later');
  }

  if (methods.length === 1) use(methods[0]); else choose();
}

// The models of one connected provider, newest first. Picking one uses it.
async function showModels(kit, provider, body, leaveLabel) {
  const mine = turn, list = el('div', { className: 'set-models' }, [el('p', { className: 'set-wait' }, [spinner(), 'Loading the models…'])]);
  const foot = el('div', { className: 'set-dialog-foot' }, [press('connect-later', () => dialog.close(), { label: leaveLabel })]);
  body.append(list, foot);
  foot.firstChild.focus();
  const result = await kit.api('/api/providers/' + encodeURIComponent(provider.id) + '/models').catch(error => ({ models: [], error: error.message }));
  if (mine !== turn || !dialog.open) return;
  const models = result.models || [], now = kit.state.settings.activeModel?.id;
  if (!models.length) { list.replaceChildren(result.error ? problem(result.error) : empty('The model list is empty.')); return; }
  models.sort((a, b) => Number(b.shown !== false) - Number(a.shown !== false) || String(b.released || '').localeCompare(String(a.released || '')));
  const rows = el('div', { className: 'set-model-list' });
  const show = text => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean), found = models.filter(item => words.every(word => (item.name + ' ' + item.model).toLowerCase().includes(word)));
    if (!found.length) { rows.replaceChildren(empty('No model matches.')); return; }
    chunks(rows, found, item => press('use-model', async () => {
      if (!await kit.save({ activeModel: { type: 'cloud', id: item.id } })) return;
      kit.ui.rememberModel(item);
      dialog.close();
      kit.again();
      kit.ui.showToast('Now using ' + item.name);
    }, { className: 'set-model', dataset: { id: item.id }, children: [el('span', { className: 'set-model-name', text: item.name }), item.id === now && badge('Active', 'on'), item.free && badge('Free', 'ok'), item.latest && badge('Latest'),
      el('span', { className: 'set-model-facts', text: [tokens(item.context), item.free ? '' : price(item.cost)].filter(Boolean).join(' · ') })].filter(Boolean) }), 40);
  };
  const find = search('connect-model-search', 'Search ' + count(models.length, 'model'), show);
  list.replaceChildren(...models.length > 8 ? [find.box] : [], rows);
  show('');
  if (matchMedia('(pointer: fine)').matches) (models.length > 8 ? find.input : rows.querySelector('button')).focus();
}
export function chooseFrom(kit, provider) {
  turn++;
  pending = false;
  showModels(kit, provider, openDialog({ title: [provider.custom ? icon('plug') : logo(provider.id), provider.name], wide: true }), 'Close');
}

// Your own provider: address, key, models and extra headers.
export async function customProvider(kit, { provider, done }) {
  const mine = ++turn;
  const body = openDialog({ title: provider ? 'Edit ' + provider.name : 'Add your own provider', wide: true });
  const name = field('custom-name', { value: provider?.name || '', max: 80, placeholder: 'My server' });
  const address = field('custom-base-url', { type: 'url', value: provider?.baseUrl || '', max: 600, placeholder: 'https://example.com/v1' });
  const key = field('custom-key', { type: 'password', max: 8000, placeholder: provider ? 'Leave empty to keep the saved key' : '' });
  const line = (label, input, hint) => el('div', { className: 'set-field' }, [el('label', { attrs: { for: input.id }, text: label }), input, hint && el('p', { className: 'set-row-note', text: hint })]);
  const wrong = (input, text) => {
    input.setAttribute('aria-invalid', 'true');
    const place = input.closest('.set-pair, .set-field');
    place.after(problem(text));
    input.focus();
  };
  function pairs(id, labels, start, addLabel) {
    let made = 0;
    const list = el('div', { className: 'set-pairs' });
    const add = (first = '', second = '', secret = false) => {
      const n = ++made, inputs = labels.map((label, i) => field(id + '-' + ['a', 'b'][i] + n, { value: [first, second][i], label, placeholder: secret ? label : ['gpt-6-luna', label][i], max: i && secret ? 4000 : 300, type: i && secret ? 'password' : 'text' }));
      if (secret && first) inputs[1].placeholder = 'Saved. Type to replace it';
      const item = el('div', { className: 'set-pair' }, [...inputs, press('remove-pair', () => { const next = item.nextElementSibling || item.previousElementSibling; item.remove(); (next?.querySelector?.('input') || more).focus(); }, { className: 'set-icon-button', icon: 'close', ariaLabel: 'Remove this line' })]);
      item.read = () => inputs.map(input => input.value.trim());
      item.inputs = inputs;
      list.append(item);
      return item;
    };
    const more = press('add-pair', () => add('', '', id === 'custom-header').inputs[0].focus(), { className: 'set-link', icon: 'plus', label: addLabel });
    for (const [a, b] of start) add(a, b, id === 'custom-header');
    return { list, more, add, items: () => [...list.children].filter(node => node.read) };
  }
  const savedModels = provider ? provider.models || await kit.api('/api/providers/' + encodeURIComponent(provider.id) + '/models').then(result => result.models.map(item => ({ id: item.model, name: item.name })), () => []) : [];
  if (mine !== turn || !dialog.open) return;
  const models = pairs('custom-model', ['Model ID', 'Name (optional)'], savedModels.length ? savedModels.map(item => [item.id, item.name === item.id ? '' : item.name || '']) : [['', '']], 'Add a model');
  const headers = pairs('custom-header', ['Header name', 'Value'], (provider?.headers || []).map(item => [item.name, item.value || '']), 'Add a header');
  const note = el('div', { className: 'set-result-line' });
  const clean = () => { for (const node of body.querySelectorAll('.set-row-error')) node.remove(); for (const node of body.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute('aria-invalid'); };
  const goodAddress = () => {
    try { const url = new URL(address.value.trim()); if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return true; } catch { /* reported below */ }
    wrong(address, 'Enter the full address. It must start with http:// or https://');
    return false;
  };
  const lookUp = press('find-models', async node => {
    clean();
    if (!goodAddress()) return;
    node.disabled = true;
    note.replaceChildren(el('p', { className: 'set-wait', attrs: { role: 'status' } }, [spinner(), 'Asking the server…']));
    const result = await kit.api('/api/models/test', { method: 'POST', body: { baseUrl: address.value.trim(), apiKey: key.value.trim() } }).catch(error => ({ error: error.message }));
    node.disabled = false;
    if (mine !== turn) return;
    const found = result.ok ? result.models || [] : [];
    const have = new Set(models.items().map(item => item.read()[0]));
    for (const item of models.items()) if (!item.read()[0]) item.remove();
    for (const id of found.map(item => item.id || item).filter(id => !have.has(id)).slice(0, 200)) models.add(id);
    if (!models.items().length) models.add();
    note.replaceChildren(found.length ? el('p', { className: 'set-row-note', attrs: { role: 'status' }, text: 'Found ' + found.length + '. Remove the ones you do not need.' }) : problem(result.error || 'The server listed no models. Type the model ID yourself.'));
  }, { label: 'Find models on the server' });
  const go = el('button', { type: 'submit', className: 'set-button is-main', text: provider ? 'Save' : 'Add provider' });
  const form = el('form', { id: 'custom-form', className: 'set-form', attrs: { novalidate: true } }, [
    line('Name', name), line('Address (base URL)', address, 'The part before /chat/completions.'), line('API key (optional)', key),
    el('fieldset', { className: 'set-fields' }, [el('legend', { text: 'Models' }), models.list, el('div', { className: 'set-line' }, [models.more, lookUp])]),
    el('fieldset', { className: 'set-fields' }, [el('legend', { text: 'Extra headers (optional)' }), headers.list, headers.more]),
    note, el('div', { className: 'set-dialog-foot' }, [press('connect-close', () => dialog.close(), { label: 'Cancel', className: 'set-button is-quiet' }), go])
  ]);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    clean();
    if (!name.value.trim()) return wrong(name, 'Enter a name.');
    if (!goodAddress()) return;
    const wantedModels = models.items().filter(item => item.read().some(Boolean));
    if (!wantedModels.length) { if (!models.items().length) models.add(); return wrong(models.items()[0].inputs[0], 'Add at least one model ID.'); }
    const seen = new Set();
    for (const item of wantedModels) {
      const [id] = item.read();
      if (!id) return wrong(item.inputs[0], 'Enter the model ID.');
      if (seen.has(id)) return wrong(item.inputs[0], 'This model is already in the list.');
      seen.add(id);
    }
    const wantedHeaders = headers.items().filter(item => item.read().some(Boolean));
    for (const item of wantedHeaders) if (!/^[\w!#$%&'*+.^`|~-]+$/.test(item.read()[0])) return wrong(item.inputs[0], 'Use letters, numbers and dashes for a header name.');
    const serial = ++turn;
    go.disabled = true;
    try {
      const result = await kit.api('/api/providers/custom', { method: 'POST', body: {
        ...(provider && { id: provider.id }), name: name.value.trim(), baseUrl: address.value.trim(), ...(key.value.trim() && { key: key.value.trim() }),
        headers: wantedHeaders.map(item => ({ name: item.read()[0], value: item.read()[1] })),
        models: wantedModels.map(item => ({ id: item.read()[0], ...(item.read()[1] && { name: item.read()[1] }) }))
      } });
      if (serial !== turn) return;
      done(result?.warning);
      dialog.close();
      kit.ui.showToast((result?.provider?.name || name.value.trim()) + (provider ? ' saved' : ' added. Choose its models in the model picker.'));
    } catch (error) {
      if (serial !== turn) return;
      go.disabled = false;
      note.replaceChildren(problem(error.message));
    }
  });
  body.append(form);
  name.focus();
}
