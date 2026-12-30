import { el } from '../ui.js';
import { icon } from './icons.js';
import { press, badge, card, section, empty, search, chunks, logo, row, leave, count, waiting } from './parts.js';
import { connect, chooseFrom, customProvider } from './connect.js';

// Services that run models. Connected ones first, then the popular ones, and
// behind "Show all providers" the whole catalogue with a search.
let all = false, wanted = '', notice = null;

const byName = (a, b) => a.name.localeCompare(b.name);
const popularFirst = (a, b) => (a.popular ?? 1e6) - (b.popular ?? 1e6) || byName(a, b);

export const providers = {
  id: 'providers', icon: 'plug', title: 'Providers', note: 'Connect a service with your account or an API key. Keys stay on the PC that runs Jarvis and are never shown again.',
  words: 'api key account sign in login connect openai anthropic google gemini openrouter claude chatgpt cloud',
  rows: {
    custom: { title: 'Add your own provider', note: 'Any server that speaks the OpenAI format, with your address, key and models.', words: 'custom openai compatible base url headers endpoint' },
    refresh: { title: 'Provider and model list', words: 'update catalogue refresh models.dev' }
  },
  // The settings search opens the page with this provider in view.
  find(item) { if (!item.connection && item.popular == null) { all = true; wanted = item.name; } },
  leave() { all = false; wanted = ''; notice = null; },
  async render(kit, body) {
    const alive = kit.visit();
    if (!providers.cache) body.append(waiting('Loading providers…'));
    else draw(kit, body, providers.cache, alive);
    const fresh = await kit.api('/api/providers').catch(error => ({ error: error.message, providers: [] }));
    if (!alive() || providers.cache && !fresh.error && JSON.stringify(fresh) === JSON.stringify(providers.cache)) return;
    providers.cache = fresh.error ? null : fresh;
    const target = document.activeElement?.closest?.('[data-row]')?.dataset.row;
    draw(kit, body, fresh, alive);
    if (target) body.querySelector('[data-row="' + CSS.escape(target) + '"] button')?.focus({ preventScroll: true });
  }
};

function draw(kit, body, info, alive) {
  const { state } = kit, list = info.providers || [], reload = () => { providers.cache = null; kit.again(); };
  const start = (item, extra) => connect(kit, item, { ...extra, done: reload });
  const used = item => { const now = state.settings.activeModel || {}; return now.type === 'cloud' && (now.id === item.id || String(now.id).startsWith('p:' + item.id + '/')); };
  const sign = item => item.custom ? icon('plug') : logo(item.id);

  const connected = list.filter(item => item.connection).sort(popularFirst).map(item => {
    const { label, detail, needsSignIn, manageUrl } = item.connection, dataset = { id: item.id };
    const quiet = (name, run, text) => press(name, run, { label: text, ariaLabel: text + ' ' + item.name, className: 'set-button is-quiet', dataset });
    return row({ id: item.id, title: [sign(item), item.name], note: [detail, count(item.modelCount || 0, 'model')].filter(Boolean).join(' · '),
      marks: [badge(label), item.custom && badge('Your own'), used(item) && badge('In use', 'on'), needsSignIn && badge('Needs sign-in', 'warn')].filter(Boolean) }, [
      needsSignIn ? press('sign-in-again', () => start(item), { label: 'Connect again', ariaLabel: 'Connect ' + item.name + ' again', className: 'set-button is-warn', dataset })
        : press('choose-model', () => chooseFrom(kit, item), { label: 'Choose model', ariaLabel: 'Choose a model of ' + item.name, dataset }),
      /^https:\/\//.test(manageUrl || '') && el('a', { className: 'set-anchor', text: 'Manage', attrs: { href: manageUrl, target: '_blank', rel: 'noopener noreferrer' } }),
      item.custom && quiet('edit-provider', () => customProvider(kit, { provider: item, done: text => { notice = text ? { text } : null; reload(); } }), 'Edit'),
      quiet('disconnect', () => disconnect(kit, item, reload), item.custom ? 'Remove' : 'Disconnect')
    ]);
  });

  const offer = item => {
    const node = row({ id: item.id, title: [sign(item), item.name], note: item.supported === false ? item.reason : item.note || count(item.modelCount || 0, 'model'), },
      item.connection ? badge('Connected', 'on') : item.supported === false ? el('span', { className: 'set-hint', text: 'Not supported yet' })
        : press('connect', () => start(item), { icon: 'plus', label: 'Connect', ariaLabel: 'Connect ' + item.name, dataset: { id: item.id } }));
    node.classList.add('is-provider');
    return node;
  };
  const open = list.filter(item => !item.connection), popular = open.filter(item => item.popular != null).sort(popularFirst);

  const parts = [];
  if (info.error) parts.push(el('div', { className: 'set-callout is-bad', attrs: { role: 'alert' } }, ['The provider list did not load. ' + info.error, press('retry', reload, { label: 'Try again' })]));
  if (notice) parts.push(el('p', { className: 'set-callout', attrs: { role: 'status' } }, [notice.text, notice.url && el('a', { className: 'set-anchor', text: 'Open your account there', attrs: { href: notice.url, target: '_blank', rel: 'noopener noreferrer' } })]));
  if (!info.error) parts.push(section('Connected', card(...connected.length ? connected : [empty('Nothing is connected yet. Pick a service below. Local models work without one.')])));

  if (list.length) {
    const rows = el('div', { className: 'set-card', id: 'provider-list' });
    let stop = null;
    const show = text => {
      wanted = text;
      const words = text.toLowerCase().split(/\s+/).filter(Boolean);
      const found = (words.length ? list.filter(item => words.every(word => (item.name + ' ' + item.id).toLowerCase().includes(word))) : open).sort(words.length ? popularFirst : byName);
      stop?.();
      if (found.length) stop = chunks(rows, found, offer, 40);
      else rows.replaceChildren(empty('No provider matches. You can add your own below.'));
    };
    if (all) {
      const find = search('provider-search', 'Search ' + count(list.length, 'provider'), show, { value: wanted });
      show(wanted);
      parts.push(section('All providers', find.box, rows));
    } else {
      rows.append(...popular.map(offer));
      parts.push(section('Popular', rows, press('all-providers', () => { all = true; kit.again(); document.getElementById('provider-search')?.focus(); }, { className: 'set-link', label: 'Show all ' + count(list.length, 'provider') })));
    }
  }
  parts.push(section('More', card(
    row({ id: 'custom', ...providers.rows.custom }, press('custom-provider', () => customProvider(kit, { done: reload }), { icon: 'plus', label: 'Add' })),
    row({ id: 'refresh', title: providers.rows.refresh.title, note: (info.updatedAt ? 'Updated ' + new Date(info.updatedAt).toLocaleString() + '. ' : '') + (info.offline ? 'Jarvis is offline and uses the saved list.' : 'New models appear by themselves about once a day.') },
      press('refresh-providers', async node => {
        node.disabled = true;
        const result = await kit.attempt(() => kit.api('/api/providers/refresh', { method: 'POST' }), node, 'List updated');
        node.disabled = false;
        if (result) reload();
      }, { label: 'Update now' })))));
  body.replaceChildren(...parts);
}

function disconnect(kit, item, reload) {
  kit.ui.openConfirm({
    title: (item.custom ? 'Remove ' : 'Disconnect ') + item.name + '?',
    message: (item.connection.label === 'Environment' ? 'Jarvis no longer reads this key. The environment variable itself stays on this PC.' : 'What Jarvis saved for it on this PC is deleted.')
      + ' Its models are no longer available, and Jarvis goes back to the local model if one of them is in use.',
    confirmLabel: item.custom ? 'Remove' : 'Disconnect',
    onConfirm: async () => {
      const result = await kit.api('/api/providers/' + encodeURIComponent(item.id), { method: 'DELETE' });
      kit.state.settings = await kit.api('/api/settings');
      kit.ui.updateModelChip();
      const url = /^https:\/\//.test(result?.revokeUrl || '') && result.revokeUrl;
      if (url || result?.warning) notice = { url, text: result.warning || 'Jarvis has forgotten your access to ' + item.name + '. To end it at the service too, remove it there.' };
      void leave(document.querySelector('#settings-page [data-row="' + CSS.escape(item.id) + '"]')).then(() => {
        reload();
        kit.saved(item.custom ? 'Removed' : 'Disconnected');
      });
    }
  });
}
