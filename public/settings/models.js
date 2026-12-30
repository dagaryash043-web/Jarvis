import { el } from '../ui.js';
import { icon } from './icons.js';
import { filesSection, stopFiles, words as fileWords } from './files.js';
import { press, toggle, badge, section, empty, search, chunks, logo, waiting, tokens, price, count } from './parts.js';

// Which models of the connected providers the model picker shows. Hidden ones
// are still found by its search.
const KEY = 'jarvis.models.open';
const remembered = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
let stops = [];

export const modelFacts = item => [tokens(item.context) && tokens(item.context) + ' context', price(item.free ? { input: 0, output: 0 } : item.cost)].filter(Boolean).join(' · ');

export const models = {
  id: 'models', icon: 'models', title: 'Models', note: 'Set up the models on this PC, and choose which online models the picker lists. Hidden models can still be found there by search.',
  words: 'show hide list free price context',
  rows: { files: { title: 'Load and answer settings', note: 'For each model on this PC.', words: fileWords } },
  leave() { stopFiles(); models.stop(); },
  stop() { for (const stop of stops) stop(); stops = []; },
  async render(kit, page) {
    const alive = kit.visit(), body = section('');
    page.append(filesSection(kit), body);
    body.append(waiting('Loading models…'));
    let list;
    try { list = (await kit.api('/api/model-picker')).models; }
    catch (error) {
      if (alive()) body.replaceChildren(el('div', { className: 'set-callout is-bad', attrs: { role: 'alert' } }, ['The models did not load. ' + error.message, press('retry', () => kit.again(), { label: 'Try again' })]));
      return;
    }
    if (!alive()) return;
    if (!list.length) {
      body.replaceChildren(el('h3', { text: 'Online' }), empty('Connect a provider first. Its models appear here.'), el('div', { className: 'set-line' }, [press('to-providers', () => kit.show('providers'), { label: 'Open providers' })]));
      return;
    }
    const groups = Map.groupBy(list, item => item.provider), open = remembered(), many = list.length > 120;
    const holder = el('div', { className: 'set-stack' });
    let words = [];

    async function change(items, on, node) {
      const before = items.map(item => item.shown);
      for (const item of items) item.shown = on;
      const done = await kit.attempt(() => kit.api('/api/model-picker', { method: 'PUT', body: { shown: { ids: items.map(item => item.id), on } } }), node);
      if (!done) items.forEach((item, i) => { item.shown = before[i]; });
      return Boolean(done);
    }
    const line = (item, sync) => el('div', { className: 'set-row is-short', dataset: { row: item.id } }, [
      el('div', { className: 'set-row-text' }, [el('div', { className: 'set-row-title' }, [el('span', { className: 'set-model-name', text: item.name, title: item.model }), item.free && badge('Free', 'ok'), item.status === 'beta' && badge('Beta', 'warn'), item.latest && badge('Latest')])]),
      el('span', { className: 'set-model-facts', text: modelFacts(item) }),
      toggle('model-shown', item.shown, async (on, node) => { const done = await change([item], on, node); sync(); return done; }, { label: 'Show ' + item.name, dataset: { id: item.id } })
    ]);

    function group([id, items], index) {
      const found = words.length ? items.filter(item => words.every(word => (item.name + ' ' + item.model + ' ' + item.providerName).toLowerCase().includes(word))) : items;
      if (!found.length) return null;
      const name = items[0].providerName, rows = el('div', { className: 'set-card', id: 'models-of-' + index });
      const amount = el('span', { className: 'set-hint' });
      let unfolded = words.length > 0 || (open[id] ?? (!many || index === 0)), drawn = null;
      const all = toggle('provider-shown', false, async (on, node) => { const done = await change(items, on, node); sync(); if (done && unfolded) paint(); return done; }, { label: 'Show the models of ' + name, dataset: { id } });
      const sync = () => {
        const shown = items.filter(item => item.shown).length;
        amount.textContent = shown + ' of ' + items.length;
        all.setAttribute('aria-checked', String(shown > 0));
      };
      const paint = () => { drawn?.(); drawn = chunks(rows, found, item => line(item, sync), 40); stops.push(drawn); };
      const fold = press('fold', () => {
        unfolded = !unfolded;
        fold.setAttribute('aria-expanded', String(unfolded));
        rows.hidden = !unfolded;
        if (unfolded) paint();
        if (words.length) return;
        open[id] = unfolded;
        try { localStorage.setItem(KEY, JSON.stringify(open)); } catch { /* Storage is optional. */ }
      }, { className: 'set-fold', dataset: { id }, attrs: { 'aria-expanded': String(unfolded), 'aria-controls': rows.id }, children: [icon('chevron'), logo(id), el('span', { text: name })] });
      rows.hidden = !unfolded;
      sync();
      if (unfolded) paint();
      return el('section', { className: 'set-models-group', dataset: { row: 'models-' + id } }, [el('div', { className: 'set-group-head' }, [fold, amount, all]), rows]);
    }
    function draw(text) {
      models.stop();
      words = text.toLowerCase().split(/\s+/).filter(Boolean);
      const nodes = [...groups].map(group).filter(Boolean);
      holder.replaceChildren(...nodes.length ? nodes : [empty('No model matches.')]);
    }
    body.replaceChildren(el('h3', { text: 'Online' }), search('model-filter', 'Search ' + count(list.length, 'model'), draw).box, holder);
    draw('');
  }
};
