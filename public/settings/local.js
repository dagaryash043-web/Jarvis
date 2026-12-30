import { el, button } from '../ui.js';
import { press, field, choice, badge, card, section, empty, row, explain } from './parts.js';

// Models that run on this PC: GGUF files that Jarvis starts itself, and an
// optional server such as LM Studio or Ollama that is already running.
const byId = id => document.getElementById(id);
let call = 0;

function validAddress(value) {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error('Base URL is required');
  let url;
  try { url = new URL(raw); } catch { throw new Error('Base URL is not a valid URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Base URL must start with http:// or https://');
  if (url.username || url.password) throw new Error('Base URL must not contain a username or password');
  if (url.hash || url.search) throw new Error('Base URL must not contain a query string or fragment');
  return url.href.replace(/\/+$/, '');
}

export const local = {
  id: 'local', icon: 'chip', title: 'Local models', note: 'These run on this PC. Nothing you write leaves it.',
  words: 'gguf offline llama.cpp',
  rows: {
    files: { title: 'Models on this computer', words: 'gguf rescan find scan huggingface' },
    download: { title: 'Download a model', note: 'Paste a direct Hugging Face link to a .gguf file. It is stored in data/models and can be removed here later.', words: 'hugging face url get' },
    server: { title: 'Server address', note: 'Any OpenAI-compatible server on this computer, for example LM Studio or Ollama.', words: 'base url endpoint lm studio ollama port' },
    model: { title: 'Model of the server', note: 'Automatic uses the first one it offers.', words: 'endpoint server models browse' }
  },
  leave() { call++; },
  render(kit, body) {
    const { ui, state, api } = kit, { settings } = state, rows = this.rows;
    ui.els.localRuntimeInfo.className = 'set-row-note';
    const list = el('div', { id: 'local-models-list', className: 'set-card' });
    ui.els.localModelsList = list;
    ui.els.localModelsStatus = el('p', { id: 'local-models-status', className: 'status-line', attrs: { role: 'status' } });
    const files = section('', el('div', { className: 'set-card' }, [row({ id: 'files', ...rows.files, note: 'Jarvis looks in Downloads, Models, the Hugging Face cache and data/models.' },
      button('rescan-local-models', { id: 'rescan-local-models', className: 'set-button', label: 'Look again' }))]), list, ui.els.localModelsStatus, ui.els.localRuntimeInfo);

    const url = field('local-download-url', { type: 'url', max: 1200, placeholder: 'https://huggingface.co/…/model.gguf', label: 'Link to the GGUF file' });
    const name = field('local-download-name', { max: 140, placeholder: 'File name (optional)', label: 'File name (optional)' });
    const go = el('button', { type: 'submit', id: 'local-download-button', className: 'set-button', text: 'Download' });
    Object.assign(ui.els, { localDownloadUrl: url, localDownloadName: name, localDownloadButton: go, localDownloadStatus: el('p', { id: 'local-download-status', className: 'status-line', attrs: { role: 'status' } }) });
    const form = el('form', { id: 'local-download-form', className: 'set-inline-form', attrs: { novalidate: true } }, [url, name, go]);
    ui.els.localDownloadForm = form;
    form.addEventListener('submit', event => { event.preventDefault(); void ui.downloadLocal(); });

    const base = field('settings-base-url', { type: 'url', value: settings.baseUrl || '', placeholder: 'http://127.0.0.1:3215/v1', className: 'is-long' });
    base.addEventListener('change', async () => {
      let address;
      try { address = validAddress(base.value); } catch (error) { explain(base, error.message); return; }
      if (address !== state.settings.baseUrl && !await kit.save({ baseUrl: address }, base)) { base.value = state.settings.baseUrl; return; }
      explain(base, '');
      base.value = address;
      void local.refresh(kit);
    });
    const model = choice('settings-model', [], '', async (value, node) => { if (!await kit.save({ model: value }, node)) fill(kit); });
    body.append(card(row({id:'store-link',title:'Model store',note:'Check hardware, optimize a GGUF or start Magma.'},
      press('open-market',()=>kit.show('market'),{label:'Browse models'}))),files,
      section('', card(row({ id: 'download', ...rows.download, wide: true }, form), ui.els.localDownloadStatus)),
      section('Server on this computer', card(
        kit.row('server', [base, button('test-connection', { className: 'set-button', label: 'Test' })]),
        kit.row('model', [model, button('refresh-models', { className: 'set-button is-quiet', label: 'Refresh' })])),
      el('p', { id: 'model-status', className: 'status-line', attrs: { role: 'status' } }),
      el('div', { className: 'set-line' }, [settings.activeModel?.type === 'local' ? badge('Jarvis uses this server now', 'on')
        : press('use-server', async node => { if (await kit.save({ activeModel: { type: 'local' } }, node)) kit.again(); }, { label: 'Use this server' })])));
    fill(kit);
    ui.renderLocal();
    void ui.rescanLocalModels();
    void local.refresh(kit);
  },
  refresh: kit => ask(kit, 'Loading models...', address => kit.api('/api/models?baseUrl=' + encodeURIComponent(address)), n => 'Found ' + n + ' model' + (n === 1 ? '' : 's') + '.'),
  test: kit => ask(kit, 'Testing connection...', baseUrl => kit.api('/api/models/test', { method: 'POST', body: { baseUrl } }), n => 'Connected. ' + n + ' model' + (n === 1 ? '' : 's') + ' available.')
};

function fill(kit) {
  const node = byId('settings-model');
  if (!node) return;
  const { model = '' } = kit.state.settings, ids = (kit.state.lastModels || []).map(item => item.id || item);
  const options = [['', 'Automatic'], ...ids.map(id => [id, id])];
  if (model && !ids.includes(model)) options.push([model, model + ' (saved)']);
  node.replaceChildren(...options.map(([value, text]) => el('option', { text, attrs: { value } })));
  node.value = model;
}

async function ask(kit, busy, request, success) {
  const status = byId('model-status'), { setStatus } = kit.ui, mine = ++call;
  if (!status) return;
  let address;
  try { address = validAddress(byId('settings-base-url').value); } catch (error) { setStatus(status, error.message, 'error'); return; }
  setStatus(status, busy, 'pending');
  const result = await request(address).catch(error => ({ error: error.message }));
  if (mine !== call) return;
  const models = (Array.isArray(result?.models) ? result.models : []).map(item => item?.id || item);
  if (result?.error || result?.ok === false) { kit.state.lastModels = []; fill(kit); setStatus(status, result.error || 'Connection failed.', 'error'); return; }
  kit.state.lastModels = models.map(id => ({ id, name: id }));
  fill(kit);
  setStatus(status, models.length ? success(models.length) : 'Connected, but the server listed no models.', models.length ? 'ok' : 'error');
}
