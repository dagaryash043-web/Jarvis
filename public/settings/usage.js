import { el } from '../ui.js';
import { choice, section, empty, waiting, press, dollars, count } from './parts.js';

// What the connected providers were asked in the last days. Local models are free.
let days = 30;
const number = n => Math.round(n || 0).toLocaleString('en');
const short = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'K' : number(n);
const sum = (list, key) => list.reduce((total, item) => total + (Number(item[key]) || 0), 0);
const total = item => (Number(item.input) || 0) + (Number(item.output) || 0);
const key = date => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');

export const usage = {
  id: 'usage', icon: 'usage', title: 'Usage', note: 'Requests and tokens sent to connected providers. The cost is an estimate from list prices.', words: 'cost price money tokens spending bill statistics',
  async render(kit, body) {
    const alive = kit.visit();
    const range = choice('usage-days', [['7', '7 days'], ['30', '30 days'], ['90', '90 days']], String(days), value => { days = Number(value); kit.again(); }, 'Period');
    kit.actions(range);
    body.append(waiting('Adding it up…'));
    let list;
    try { list = (await kit.api('/api/usage?days=' + days)).days || []; }
    catch (error) {
      if (alive()) body.replaceChildren(el('div', { className: 'set-callout is-bad', attrs: { role: 'alert' } }, ['The usage did not load. ' + error.message, press('retry', () => kit.again(), { label: 'Try again' })]));
      return;
    }
    if (!alive()) return;
    if (!list.length) { body.replaceChildren(empty('No requests to connected providers in the last ' + days + ' days. Local models are not counted.')); return; }

    const priced = list.some(item => Number.isFinite(item.cost)), missing = list.some(item => !Number.isFinite(item.cost));
    const tile = (label, value) => el('div', { className: 'set-tile' }, [el('span', { text: label }), el('strong', { text: value })]);
    const tiles = el('div', { className: 'set-tiles' }, [tile('Requests', number(sum(list, 'requests'))), tile('Tokens read', short(sum(list, 'input'))), tile('Tokens written', short(sum(list, 'output'))),
      tile('Cost', priced ? (missing ? 'at least ' : '') + dollars(sum(list, 'cost')) : 'Unknown')]);

    const byDay = Map.groupBy(list, item => String(item.day).slice(0, 10)), last = new Date();
    const series = Array.from({ length: days }, (_, i) => { const date = new Date(last.getFullYear(), last.getMonth(), last.getDate() - days + 1 + i); return { date, items: byDay.get(key(date)) || [] }; });
    const top = Math.max(1, ...series.map(day => day.items.reduce((n, item) => n + total(item), 0)));
    const said = el('p', { className: 'set-row-note', attrs: { 'aria-live': 'polite' }, text: 'Point at a day to see its numbers.' });
    const bars = el('div', { className: 'set-bars', attrs: { role: 'img', 'aria-label': 'Tokens per day for the last ' + days + ' days. The highest day has ' + number(top) + ' tokens. The table below has the numbers per model.' } }, series.map(({ date, items }) => {
      const tokens = items.reduce((n, item) => n + total(item), 0), bar = el('span', { className: 'set-bar' + (tokens ? '' : ' is-empty') }, [el('i')]);
      bar.style.setProperty('--part', (tokens / top * 100).toFixed(2) + '%');
      const text = date.toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' }) + ': ' + (tokens ? number(tokens) + ' tokens in ' + count(sum(items, 'requests'), 'request') : 'nothing');
      bar.addEventListener('pointerenter', () => { said.textContent = text; });
      return bar;
    }));
    const day = date => date.toLocaleDateString('en', { day: 'numeric', month: 'short' });
    const chart = el('div', { className: 'set-card set-chart' }, [el('div', { className: 'set-chart-top' }, [el('span', { text: short(top) })]), bars, el('div', { className: 'set-chart-axis' }, [el('span', { text: day(series[0].date) }), el('span', { text: 'Today' })]), said]);

    const perModel = [...Map.groupBy(list, item => item.provider + ' ' + item.model).values()].map(items => ({ model: items[0].model, provider: items[0].provider, requests: sum(items, 'requests'), input: sum(items, 'input'), output: sum(items, 'output'),
      cost: items.some(item => Number.isFinite(item.cost)) ? sum(items, 'cost') : null })).sort((a, b) => (b.cost || 0) - (a.cost || 0) || total(b) - total(a));
    const head = ['Model', 'Requests', 'Read', 'Written', 'Cost'];
    const table = el('table', { className: 'set-table' }, [el('thead', {}, [el('tr', {}, head.map((text, i) => el('th', { text, attrs: { scope: 'col', class: i ? 'is-number' : null } })))]),
      el('tbody', {}, perModel.map(item => el('tr', {}, [el('th', { attrs: { scope: 'row' } }, [item.model, el('small', { text: item.provider })]),
        ...[number(item.requests), short(item.input), short(item.output), item.cost === null ? '–' : dollars(item.cost)].map((text, i) => el('td', { className: 'is-number', text, attrs: { 'data-label': head[i + 1] } }))])))]);
    body.replaceChildren(tiles, section('Tokens per day', chart), section('By model', el('div', { className: 'set-card is-flush' }, [table])));
  }
};
