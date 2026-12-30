import { el } from '../ui.js';
import { icon } from './icons.js';
import { press, field, choice, toggle, badge, section, empty, spinner, explain, row } from './parts.js';

// Models that run on this PC, at the top of the Models page: load one, and
// choose how it is loaded and how it answers. Every value starts as automatic.
// Load settings are saved at once and used by the next load.
let unfolded = null, timer = null;
const known = new Map(), extras = new Set();
export const openFile = id => { unfolded = id; };

const LOAD = {
  contextSize: { title: 'Context length', note: 'How many tokens the model can see at once. 1,000 tokens are about 750 words. More context needs more memory.' },
  gpuLayers: { title: 'GPU layers', note: 'How much of the model runs on the graphics card. Automatic fits as much as possible.' },
  batchSize: { title: 'Batch size', note: 'Tokens read in one step. A higher number can read long texts faster and needs more memory.', min: 32, max: 4096, more: true },
  threads: { title: 'CPU threads', note: 'For the layers that run on the processor.', min: 1, more: true },
  flashAttention: { title: 'Flash attention', note: 'Faster and lighter on most models.', switch: true, more: true },
  mmap: { title: 'Memory mapping', note: 'Lets Windows read the file piece by piece. Off reads it completely before the first answer.', switch: true, more: true },
  cacheType: { title: 'Context memory', note: 'Compressed needs about half the memory for the context. It is experimental and can make a model less exact or stop it from working.', more: true },
  keepInMemory: { title: 'Keep in memory', note: 'Windows may not move the model out of the RAM.', more: true }
};
const ANSWER = {
  temperature: { title: 'Temperature', note: 'Low values are predictable, high values are more surprising.', min: 0, max: 2, step: 0.05, slide: true },
  maxTokens: { title: 'Longest reply', note: 'In tokens.', min: 1, max: 32768 },
  topK: { title: 'Top K', note: 'The model picks each word from this many likely ones. 0 turns the limit off.', min: 0, max: 1000 },
  topP: { title: 'Top P', note: 'Leaves out unlikely words. 1 turns it off.', min: 0, max: 1, step: 0.01, slide: true },
  minP: { title: 'Min P', note: 'Leaves out words far less likely than the best one. 0 turns it off.', min: 0, max: 1, step: 0.01, slide: true },
  repeatPenalty: { title: 'Repeat penalty', note: 'Higher values repeat less. 1 turns it off.', min: 1, max: 2, step: 0.05, slide: true },
  presencePenalty: { title: 'Presence penalty', note: 'Favours words that were not used yet. 0 turns it off.', min: 0, max: 2, step: 0.05, slide: true, more: true },
  frequencyPenalty: { title: 'Frequency penalty', note: 'Makes a word less likely each time it is used. 0 turns it off.', min: 0, max: 2, step: 0.05, slide: true, more: true },
  seed: { title: 'Seed', note: 'The same number gives the same answer to the same question. Automatic changes it every time.', min: 0, max: 4294967295, more: true },
  stop: { title: 'Stop at', note: 'The answer ends where one of these texts appears. Separate them with commas.', more: true }
};
const nice = n => Number(n).toLocaleString('en-US');
const gigabytes = bytes => bytes < 1024 ** 3 / 10 ? Math.ceil(bytes / 1024 ** 2) + ' MB' : (bytes / 1024 ** 3).toFixed(1) + ' GB';
// Below this, Jarvis's own instructions and tools (about 8,000 tokens) leave little room.
const ROOMY = 16384;
const stops = max => [...[...max > 8192 ? [] : [512, 1024], 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576, 2097152].filter(n => n < max), max];

export const words = 'local gguf load unload lm studio context length window gpu layers offload batch threads flash attention mmap memory cache temperature top k top p min p repeat presence frequency penalty seed stop';

export function stopFiles() { clearTimeout(timer); timer = null; }

export function filesSection(kit) {
  const { state, api, ui } = kit, alive = kit.visit(), list = el('div', { className: 'set-stack is-tight' });
  let status = null, cards = [];

  // ---- One model --------------------------------------------------------------
  function file(model) {
    const { id } = model, url = '/api/local-models/' + id;
    const marks = el('span', { className: 'set-marks' }), note = el('p', { className: 'set-row-note' }), problem = el('p', { className: 'set-row-error', attrs: { role: 'alert' } });
    const panel = el('div', { className: 'set-file-panel', id: 'file-settings-' + id });
    let data = known.get(id), paint = null, last = '';

    const load = press('file-load', node => start(node), { label: 'Load', ariaLabel: 'Load ' + model.title, dataset: { id } });
    const unload = press('file-unload', async node => {
      node.disabled = true;
      await kit.attempt(() => api(url + '/unload', { method: 'POST' }), node, 'Unloaded');
      node.disabled = false;
      void look();
    }, { className: 'set-button is-quiet', label: 'Unload', ariaLabel: 'Unload ' + model.title, dataset: { id } });
    const gear = press('file-settings', () => fold(unfolded !== id), { className: 'set-button is-quiet', icon: 'general', label: 'Settings', ariaLabel: 'Settings of ' + model.title, dataset: { id }, attrs: { 'aria-expanded': 'false', 'aria-controls': panel.id } });

    async function start(node) {
      node.disabled = true;
      problem.hidden = true;
      const active = state.settings.activeModel;
      if (active?.type === 'gguf' && active.id === id) await kit.attempt(() => api(url + '/use', { method: 'POST', body: { apply: true } }), node, '');
      else await ui.useLocalModel(id, { apply: true });
      node.disabled = false;
      void look();
    }
    async function fold(open) {
      if (open) for (const other of cards) if (other.id !== id) other.close();
      unfolded = open ? id : unfolded === id ? null : unfolded;
      gear.setAttribute('aria-expanded', String(open));
      panel.hidden = !open;
      if (!open) { paint = null; panel.replaceChildren(); return; }
      if (data) build(); else panel.replaceChildren(el('p', { className: 'set-empty is-waiting', attrs: { role: 'status' } }, [spinner(), 'Reading the limits of this model…']));
      await fetchData();
    }
    async function fetchData() {
      try { data = await api(url + '/settings'); }
      catch (error) { if (!paint) panel.replaceChildren(el('p', { className: 'set-row-error', text: error.message, attrs: { role: 'alert' } })); return; }
      known.set(id, data);
      if (!alive() || panel.hidden) return;
      if (paint) paint(); else build();
    }

    // ---- Its settings -----------------------------------------------------------
    function build() {
      const { limits } = data, paints = [], sizes = stops(limits.contextSize || 262144);
      const meter = el('div', { className: 'set-memory', attrs: { role: 'status' } }), callout = el('div', { className: 'set-callout' });
      let auto = {}, turn = 0, delay = null;

      async function save(kind, key, value, node) {
        const saved = await kit.attempt(() => api(url + '/settings', { method: 'PUT', body: { [kind]: { [key]: value } } }), node);
        if (saved) { data = saved; known.set(id, data); }
        if (!panel.hidden && alive()) paint?.();
        return Boolean(saved);
      }
      // What a value is while it is automatic.
      const usual = key => key === 'gpuLayers' ? auto.layers : key === 'temperature' || key === 'maxTokens' ? state.settings[key] : data.automatic[key];

      function estimate(wishes = data.load, wait = 0) {
        const mine = ++turn;
        clearTimeout(delay);
        if (meter.childElementCount) meter.setAttribute('aria-busy', 'true'); else meter.replaceChildren(el('p', { text: 'Estimating the memory use…' }));
        delay = setTimeout(async () => {
          const found = await api(url + '/estimate', { method: 'POST', body: { load: wishes } }).catch(error => ({ error: error.message }));
          if (mine !== turn || !alive() || panel.hidden) return;
          meter.removeAttribute('aria-busy');
          if (found.busy) { meter.replaceChildren(el('p', { text: 'The memory use is shown when loading is finished.' })); estimate(wishes, 2500); return; }
          if (found.error) { meter.replaceChildren(el('p', { text: found.error })); return; }
          if (wishes.gpuLayers === undefined) { auto.layers = found.layers; for (const draw of paints) draw.layers?.(); }
          const part = found.gpuTotal ? Math.min(1, found.gpu / found.gpuTotal) : Math.min(1, found.ram / found.ramTotal);
          const bar = el('i');
          bar.style.setProperty('--part', part * 100 + '%');
          // Windows then swaps to the drive, and everything on the PC waits for it.
          const heavy = found.ram > found.ramFree;
          meter.classList.toggle('is-over', found.gpuTotal ? !found.fits : heavy);
          meter.replaceChildren(...[
            el('p', {}, [el('strong', { text: found.gpuTotal ? 'About ' + gigabytes(found.gpu) + ' of graphics memory' : 'About ' + gigabytes(found.ram) + ' of memory' }),
              found.gpuTotal ? ' · ' + gigabytes(found.gpuFree) + ' of ' + gigabytes(found.gpuTotal) + ' available · ' + gigabytes(found.ram) + ' of RAM' : ' of ' + gigabytes(found.ramTotal)]),
            el('div', { className: 'set-meter', attrs: { 'aria-hidden': 'true' } }, [bar]),
            found.contextSize < ROOMY && el('p', { text: 'A short context: Jarvis’s own instructions and tools already take about 8,000 tokens. Below ' + nice(ROOMY) + ', longer chats and tasks can fail. Questions with /ask need far less.' }),
            heavy && el('p', { className: 'set-over', text: 'Only ' + gigabytes(found.ramFree) + ' of RAM is free now, so the whole PC can become very slow. Choose a shorter context' + (found.gpuTotal && data.load.gpuLayers !== undefined ? ' or more GPU layers.' : '.') }),
            found.gpuTotal > 0 && !found.fits && el('p', { className: 'set-over', text: 'This does not fit. Choose a shorter context or fewer GPU layers.' })].filter(Boolean));
        }, wait);
      }

      // A number with an Automatic button and, where it helps, a slider.
      function dial(kind, key, spec) {
        const name = 'file-' + key, { min, max, step = 1 } = spec, fromStop = spec.sizes ? i => spec.sizes[i] : Number;
        const box = field(name, { type: 'number', className: 'is-short', min, max, step: step === 1 ? 1 : 'any', inputmode: step === 1 ? 'numeric' : 'decimal' });
        const free = press('file-auto', node => { box.value = ''; void save(kind, key, null, node); }, { className: 'set-auto', label: 'Automatic', ariaLabel: spec.title + ': automatic', dataset: { id: key } });
        const slider = !spec.slide && !(spec.sizes?.length > 1) ? null : el('input', { type: 'range', className: 'set-slider', attrs: { 'aria-label': spec.title + ' slider', min: spec.sizes ? 0 : min, max: spec.sizes ? spec.sizes.length - 1 : max, step: spec.sizes ? 1 : step } });
        const line = row({ id: name, title: spec.title, note: spec.note }, [free, box]);
        if (slider) line.append(el('div', { className: 'set-slide' }, [slider, el('div', { className: 'set-slide-ends', attrs: { 'aria-hidden': 'true' } }, [el('span', { text: nice(fromStop(spec.sizes ? 0 : min)) }), el('span', { text: nice(spec.sizes ? spec.sizes.at(-1) : max) })])]));
        const place = value => {
          if (!slider || value === undefined) return;
          slider.value = spec.sizes ? spec.sizes.reduce((best, n, i) => Math.abs(Math.log(n / value)) < Math.abs(Math.log(spec.sizes[best] / value)) ? i : best, 0) : value;
          slider.style.setProperty('--at', (slider.value - slider.min) / (slider.max - slider.min || 1) * 100 + '%');
          slider.setAttribute('aria-valuetext', nice(value));
        };
        const draw = () => {
          const own = data[kind][key], shown = own ?? usual(key);
          if (document.activeElement !== box || box.value === '') box.value = own ?? '';
          box.placeholder = shown === undefined ? key === 'seed' ? 'Random' : '' : String(shown);
          free.setAttribute('aria-pressed', String(own === undefined));
          line.classList.toggle('is-auto', own === undefined);
          place(shown);
        };
        box.addEventListener('change', async () => {
          const text = box.value.trim(), value = Number(text);
          if (!text && !box.validity.badInput) { explain(box, ''); if (data[kind][key] !== undefined) await save(kind, key, null, box); return; }
          if (!text || !Number.isFinite(value) || value < min || value > max || step === 1 && !Number.isInteger(value)) {
            explain(box, spec.title + ' must be ' + (step === 1 ? 'a whole number ' : '') + 'between ' + nice(min) + ' and ' + nice(max) + '.');
            box.value = data[kind][key] ?? '';
            return;
          }
          if (!await save(kind, key, value, box)) { box.value = data[kind][key] ?? ''; draw(); }
        });
        slider?.addEventListener('input', () => {
          const value = fromStop(slider.value);
          box.value = value;
          free.setAttribute('aria-pressed', 'false');
          line.classList.remove('is-auto');
          place(value);
          if (kind === 'load') estimate({ ...data.load, [key]: value }, 180);
        });
        slider?.addEventListener('change', () => void save(kind, key, fromStop(slider.value), box));
        if (key === 'gpuLayers') draw.layers = () => { if (data.load.gpuLayers === undefined) draw(); };
        paints.push(draw);
        return line;
      }
      function pick(kind, key, spec, options, read, write) {
        const node = choice('file-' + key, options, read(data[kind][key]), value => save(kind, key, write(value), node));
        paints.push(() => { node.value = read(data[kind][key]); });
        return row({ id: 'file-' + key, title: spec.title, note: spec.note }, node);
      }
      const onOff = (key, spec) => pick('load', key, spec, [['', 'Automatic'], ['on', 'On'], ['off', 'Off']], value => value === undefined ? '' : value ? 'on' : 'off', value => value ? value === 'on' : null);

      function control(kind, key, spec) {
        if (key === 'contextSize') return dial(kind, key, { ...spec, min: 512, max: limits.contextSize || 4194304, sizes });
        if (key === 'gpuLayers') return limits.gpu ? dial(kind, key, { ...spec, min: 0, max: limits.gpuLayers || 1000, slide: Boolean(limits.gpuLayers) }) : null;
        if (key === 'threads') return dial(kind, key, { ...spec, max: limits.threads });
        if (key === 'flashAttention' && limits.flashAttention === false) return null;
        if (spec.switch) return onOff(key, spec);
        if (key === 'cacheType') return pick(kind, key, spec, [['', 'Full'], ['q8', 'Compressed']], value => value || '', value => value || null);
        if (key === 'keepInMemory') {
          if (!limits.memoryLock) return null;
          const node = toggle('file-keep', data.load.keepInMemory === true, (on, button) => save(kind, key, on || null, button));
          paints.push(() => node.setAttribute('aria-checked', String(data.load.keepInMemory === true)));
          return row({ id: 'file-keep', title: spec.title, note: spec.note }, node);
        }
        if (key === 'stop') {
          const node = field('file-stop', { placeholder: 'None', max: 520 }), show = () => { if (document.activeElement !== node) node.value = (data.answer.stop || []).join(', '); };
          node.addEventListener('change', () => { const texts = node.value.split(',').map(text => text.trim()).filter(Boolean); void save(kind, key, texts.length ? texts : null, node); });
          paints.push(show);
          return row({ id: 'file-stop', title: spec.title, note: spec.note }, node);
        }
        return dial(kind, key, spec);
      }
      function group(kind, title, note, specs, ...after) {
        const rows = more => Object.entries(specs).filter(([, spec]) => Boolean(spec.more) === more).map(([key, spec]) => control(kind, key, spec)).filter(Boolean);
        const rest = el('div', { id: 'file-more-' + kind }, rows(true)), key = kind + id;
        const fold = press('file-more', node => {
          rest.hidden = !rest.hidden;
          node.setAttribute('aria-expanded', String(!rest.hidden));
          if (rest.hidden) extras.delete(key); else extras.add(key);
        }, { className: 'set-fold', dataset: { id: kind }, attrs: { 'aria-expanded': String(extras.has(key)), 'aria-controls': rest.id }, children: [icon('chevron'), el('span', { text: kind === 'load' ? 'More load settings' : 'More answer settings' })] });
        rest.hidden = !extras.has(key);
        return el('section', { className: 'set-file-group' }, [el('h4', { text: title }), el('p', { className: 'set-row-note', text: note }), rows(false), after, fold, rest]);
      }

      paint = () => {
        for (const draw of paints) draw();
        const { current, unfinished } = data;
        callout.hidden = !unfinished && !current?.changed;
        callout.replaceChildren(el('p', { text: unfinished ? 'The last load with these settings did not finish. Until you load the model here again, Jarvis loads it the automatic way.'
          : 'The model still runs with its earlier load settings. ' + (current?.changed === 'context' ? 'Changing over takes a few seconds.' : 'To change over, the file is read again.') }),
        press('file-apply', node => start(node), { className: 'set-button is-main', label: unfinished && !current ? 'Load again' : 'Reload now', dataset: { id } }));
        reset.disabled = !Object.keys(data.load).length && !Object.keys(data.answer).length;
        estimate();
      };
      const reset = press('file-reset', node => kit.attempt(async () => {
        const none = kind => Object.fromEntries(Object.keys(data[kind]).map(key => [key, null]));
        data = await api(url + '/settings', { method: 'PUT', body: { load: none('load'), answer: none('answer') } });
        known.set(id, data);
        paint?.();
      }, node), { label: 'Set everything to automatic', dataset: { id } });
      panel.replaceChildren(...[
        data.problem && el('div', { className: 'set-callout is-bad', text: data.problem }), callout,
        group('load', 'Loading', 'Used the next time this model loads.', LOAD, meter),
        group('answer', 'Answers', 'Used from the next message. Only for this model.', ANSWER), reset
      ].filter(Boolean));
      paint();
    }

    // ---- Its state ----------------------------------------------------------------
    function show() {
      const mine = status?.id === id ? status : null, loading = mine?.phase === 'loading', ready = mine?.phase === 'ready';
      const active = state.settings.activeModel?.type === 'gguf' && state.settings.activeModel.id === id;
      marks.replaceChildren(...[active && badge('Active', 'on'),
        loading ? badge(mine.preparing ? 'Preparing context' : 'Loading ' + Math.round((mine.progress || 0) * 100) + '%', 'warn') : ready && badge('Loaded', 'ok')].filter(Boolean));
      note.textContent = [model.name, model.sizeLabel, ready && mine.contextSize && nice(mine.contextSize) + ' context', ready && mine.gpuLayers > 0 && mine.gpuLayers + ' GPU layers'].filter(Boolean).join(' · ');
      problem.hidden = mine?.phase !== 'error';
      if (!problem.hidden && problem.textContent !== mine.error) problem.textContent = mine.error;
      load.hidden = loading || ready;
      unload.hidden = !ready;
      const now = [mine?.phase, mine?.contextSize, mine?.gpuLayers].join();
      // Loading has ended or the model was freed: read again what is in use.
      if (last && last !== now && !loading && !panel.hidden) void fetchData();
      last = now;
    }
    show();
    panel.hidden = true;
    const node = el('div', { className: 'set-card', dataset: { row: 'file-' + id } }, [el('div', { className: 'set-row' }, [
      el('div', { className: 'set-row-text' }, [el('div', { className: 'set-row-title' }, [model.title, marks]), note]),
      el('div', { className: 'set-row-control' }, [load, unload, gear]), problem]), panel]);
    if (unfolded === id) void fold(true);
    return { id, node, show, close: () => { if (!panel.hidden) void fold(false); } };
  }

  // ---- All of them --------------------------------------------------------------
  let drawn = '';
  function draw() {
    const key = state.localModels.map(item => item.id).join();
    if (drawn === key && cards.length) return;
    drawn = key;
    cards = state.localModels.map(file);
    list.replaceChildren(...cards.length ? cards.map(card => card.node) : [empty(state.localLoaded ? 'No GGUF models found yet. Download one under Local models.' : 'Looking for GGUF files…')]);
  }
  async function look() {
    clearTimeout(timer);
    status = await api('/api/gpu', { signal: AbortSignal.timeout(6000) }).catch(() => status);
    if (!alive()) return;
    for (const card of cards) card.show();
    timer = setTimeout(look, status?.phase === 'loading' ? 700 : 2500);
  }
  draw();
  void ui.rescanLocalModels().then(() => { if (alive()) { draw(); void look(); } });
  const part = section('On this PC', list);
  part.dataset.row = 'files';
  return part;
}
