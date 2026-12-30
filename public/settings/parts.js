import { el, button } from '../ui.js';
import { icon } from './icons.js';

// The building blocks of every settings page: rows in cards, small controls
// and lists that stay quick with thousands of entries.

const presses = new WeakMap();
// A button whose work lives next to it. The click still goes through actions.js.
export function press(name, run, { label, icon: drawing, className = 'set-button', dataset, children = [], ...rest } = {}) {
  const node = button('settings-press', {
    ...rest, className, dataset: { press: name, ...dataset },
    children: [drawing && icon(drawing), label && el('span', { text: label }), ...children].filter(Boolean)
  });
  presses.set(node, run);
  return node;
}
export const runPress = node => presses.get(node)?.(node);

export function toggle(name, on, run, { label, disabled, dataset } = {}) {
  const node = press(name, async () => {
    if (node.getAttribute('aria-busy') === 'true') return;
    const wanted = node.getAttribute('aria-checked') !== 'true';
    node.setAttribute('aria-checked', String(wanted));
    node.setAttribute('aria-busy', 'true');
    let kept = false;
    try { kept = await run(wanted, node) !== false; }
    finally {
      if (!kept) node.setAttribute('aria-checked', String(!wanted));
      node.removeAttribute('aria-busy');
    }
  }, { className: 'set-switch', role: 'switch', ariaLabel: label, disabled, dataset, attrs: { 'aria-checked': String(on) }, children: [el('span', { className: 'set-thumb' })] });
  return node;
}

export function choice(id, options, value, run, label) {
  const node = el('select', { id, className: 'set-select', attrs: { 'aria-label': label } },
    options.map(([key, text]) => el('option', { text, attrs: { value: key } })));
  node.value = value;
  node.addEventListener('change', () => run(node.value, node));
  return node;
}

export function field(id, { type = 'text', value = '', placeholder, max, label, invalid, className = '', ...attrs } = {}) {
  const node = el('input', { id, type, className: 'set-input ' + className, attrs: {
    autocomplete: type === 'password' ? 'new-password' : 'off', spellcheck: 'false', placeholder, maxlength: max, 'aria-label': label, 'aria-invalid': invalid, ...attrs
  } });
  node.value = value;
  return node;
}

// Real radio buttons, so arrow keys and screen readers work by themselves.
export function radios(name, options, value, run) {
  return options.map(([key, title, note]) => {
    const input = el('input', { type: 'radio', className: 'set-radio', attrs: { name, value: key } });
    input.checked = key === value;
    input.addEventListener('change', () => { if (input.checked) run(key, input); });
    return el('label', { className: 'set-row set-pick' }, [
      el('span', { className: 'set-row-text' }, [el('span', { className: 'set-row-title', text: title }), note && el('span', { className: 'set-row-note', text: note })]),
      input
    ]);
  });
}

export const badge = (text, tone = '') => el('span', { className: 'set-badge' + (tone ? ' is-' + tone : ''), text });
export const card = (...rows) => el('div', { className: 'set-card' }, rows);
export const section = (title, ...parts) => el('section', { className: 'set-section' }, [title && el('h3', { text: title }), ...parts]);
export const empty = text => el('p', { className: 'set-empty', text });
export const spinner = () => el('span', { className: 'set-spinner', attrs: { 'aria-hidden': 'true' } });
export const waiting = text => el('p', { className: 'set-empty is-waiting', attrs: { role: 'status' } }, [spinner(), text]);

// The logo is a mask, so it always has the colour of the text beside it.
export function logo(id) {
  const node = el('span', { className: 'set-logo', attrs: { 'aria-hidden': 'true' } });
  node.style.setProperty('--logo', 'url("/api/providers/' + encodeURIComponent(id) + '/logo")');
  return node;
}

export function row({ id, title, note, marks = [], wide }, control) {
  const parts = [control].flat().filter(Boolean), target = parts.find(node => node.matches?.('input,select,textarea,[role="switch"]'));
  const name = 'set-name-' + id, about = 'set-note-' + id;
  if (target) {
    if (!target.hasAttribute('aria-label')) target.setAttribute('aria-labelledby', name);
    if (note) target.setAttribute('aria-describedby', about);
  }
  return el('div', { className: 'set-row' + (wide ? ' is-wide' : ''), dataset: { row: id } }, [
    el('div', { className: 'set-row-text' }, [
      el(target?.id ? 'label' : 'div', { className: 'set-row-title', id: name, attrs: { for: target?.id } }, [title, marks].flat()),
      note && el('p', { className: 'set-row-note', id: about, text: note })
    ]),
    parts.length > 0 && el('div', { className: 'set-row-control' }, parts)
  ]);
}

// An error stays below the control it belongs to until the next attempt.
export function explain(control, message) {
  const place = control?.closest('.set-row, .set-field');
  place?.querySelector(':scope > .set-row-error')?.remove();
  if (!message || !place) return Boolean(place);
  place.append(el('p', { className: 'set-row-error', text: message, attrs: { role: 'alert' } }));
  return true;
}

export function search(id, label, run, { value = '', placeholder = label } = {}) {
  const input = field(id, { type: 'search', placeholder, label, value });
  input.className = 'set-filter-input';
  const box = el('div', { className: 'set-filter' }, [icon('search'), input]);
  input.addEventListener('input', () => run(input.value));
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (!input.value) return;
    // The first Escape empties the field, only the next one closes the window.
    event.preventDefault();
    event.stopPropagation();
    input.value = '';
    run('');
  });
  return { box, input };
}

// Long lists arrive in pieces: the next piece is built when the end comes near.
export function chunks(list, items, build, size = 60) {
  let next = 0;
  const end = el('div', { className: 'set-more', attrs: { 'aria-hidden': 'true' } });
  const add = () => {
    end.before(...items.slice(next, next + size).map(build));
    next += size;
    if (next >= items.length) { watcher.disconnect(); end.remove(); }
  };
  const watcher = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) add(); }, { rootMargin: '600px' });
  list.replaceChildren(end);
  add();
  if (end.isConnected || end.parentNode) watcher.observe(end);
  return () => watcher.disconnect();
}

// Close the gap softly, then remove the row.
export async function leave(node) {
  if (!node?.isConnected) return;
  node.style.setProperty('--height', node.offsetHeight + 'px');
  node.classList.add('is-leaving');
  await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
  node.remove();
}

export const count = (n, one, many = one + 's') => n.toLocaleString('en') + ' ' + (n === 1 ? one : many);
export function tokens(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1e6) return Number((n / 1e6).toFixed(n % 1e6 && n < 1e7 ? 1 : 0)) + 'M';
  return n >= 1000 ? Math.round(n / 1000) + 'K' : String(n);
}
export const dollars = n => '$' + (n >= 100 ? Math.round(n).toLocaleString('en') : n === 0 ? '0' : n < 0.01 ? n.toPrecision(1) : Number.isInteger(n) ? n : n.toFixed(2));
export const price = cost => cost ? cost.input || cost.output ? dollars(cost.input) + ' in · ' + dollars(cost.output) + ' out' : 'Free' : '';
export async function copy(text) {
  if (window.jarvisDesktop?.copyText) await window.jarvisDesktop.copyText(text);
  else await navigator.clipboard.writeText(text);
}

// A window gives the focus back by itself, except when the button that opened
// it sits in a menu that has closed. Then the button of that menu gets it.
export function focusBack(opener) {
  setTimeout(() => {
    if (document.activeElement !== document.body && document.activeElement?.checkVisibility?.() || document.querySelector('dialog[open]')) return;
    const menu = opener?.closest?.('[id][role="menu"],[id][popover]');
    const places = [opener, menu && document.querySelector('[aria-controls="' + menu.id + '"]'), document.getElementById('prompt'), document.getElementById('assistant-prompt')];
    places.find(node => node?.isConnected && node !== document.body && node.checkVisibility?.({ visibilityProperty: true }))?.focus();
  });
}
