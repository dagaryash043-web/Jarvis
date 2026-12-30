import { el, button } from './ui.js';
import { press } from './settings/parts.js';
import { openFile } from './settings/files.js';

// GGUF files: finding them, choosing one and the work behind their buttons.
// Older account connections are only read for the name of the active model.
// The pages are in public/settings.
export function createProviders(ui) {
  const { state, els, api, openConfirm, closeDialog, setStatus, updateModelChip, showToast } = ui;
  const active = () => state.settings?.activeModel || {};
  // The page with the message can be gone by the time an answer arrives.
  const say = (node, text, kind) => { if (node?.isConnected) setStatus(node, text, kind); else if (kind === 'error') showToast(text, 'error'); };

  async function syncSelection(settings) {
    state.settings = settings || await api('/api/settings');
    updateModelChip();
    ui.settingsChanged();
  }

  async function select(url, body) {
    try {
      const result = await api(url, { method: 'POST', body });
      await syncSelection(result.settings);
      closeDialog('model-dialog');
      showToast(state.settings.activeModel?.type==='gguf'?'Selected '+ui.modelLabel()+'. Check load status before sending.':'Now using ' + ui.modelLabel());
    } catch (error) {
      if (document.getElementById('model-dialog').open) throw error;
      say(els.localModelsStatus, error.message, 'error');
    }
  }

  function renderLocal() {
    const list = els.localModelsList;
    if (!list?.isConnected) return;
    list.replaceChildren(...state.localModels.length ? state.localModels.map(model => {
      const dataset = { id: model.id }, selected = active().type === 'gguf' && active().id === model.id;
      return el('div', { className: 'set-row', dataset: { row: 'gguf-' + model.id } }, [
        el('div', { className: 'set-row-text' }, [
          el('div', { className: 'set-row-title' }, [model.title, selected && el('span', { className: 'set-badge is-on', text: 'Active' })]),
          el('p', { className: 'set-row-note', text: model.name + ' · ' + model.sizeLabel + ' · ' + model.folder })
        ]),
        el('div', { className: 'set-row-control' }, [
          !selected && button('use-local-model', { className: 'set-button', label: 'Use', ariaLabel: 'Use ' + model.title, dataset }),
          press('to-file-settings', () => { openFile(model.id); ui.openSettings('models', 'file-' + model.id); }, { className: 'set-button is-quiet', label: 'Settings', ariaLabel: 'Settings of ' + model.title, dataset }),
          button('test-local-model', { className: 'set-button is-quiet', label: 'Test', ariaLabel: 'Test ' + model.title, dataset }),
          model.managed && button('remove-local-model', { className: 'set-button is-quiet', label: 'Remove', ariaLabel: 'Remove ' + model.title, dataset })
        ])
      ]);
    }) : [el('p', { id: 'local-models-empty', className: 'set-empty', text: state.localLoaded ? 'No GGUF models found yet. Download one below or copy a .gguf file into your Downloads or Models folder.' : 'Looking for GGUF files…' })]);
  }

  let scan;
  async function rescanLocalModels() {
    if (scan) return scan;
    say(els.localModelsStatus, 'Looking for GGUF files…', 'pending');
    const again = document.getElementById('rescan-local-models');
    if (again) again.disabled = true;
    scan = (async () => {
      try {
        const data = await api('/api/local-models?catalog=1');
        const added = state.localLoaded && data.models.some(model=>!state.localModels.some(old=>old.id===model.id));
        state.localModels = data.models;
        state.localLoaded = true;
        if(added && !document.getElementById('model-dialog').open){
          for(const chip of document.querySelectorAll('.composer-model-switch'))chip.dataset.new='true';
          showToast('New GGUF model found. Choose a model in the message box to load it.');
        }
        say(els.localModelsStatus, data.models.length + (data.models.length === 1 ? ' model found.' : ' models found.'), 'ok');
        renderLocal();
        updateModelChip();
        return data;
      } catch (error) {
        if (els.localModelsStatus?.isConnected) setStatus(els.localModelsStatus, error.message, 'error');
      } finally {
        const button = document.getElementById('rescan-local-models');
        if (button) button.disabled = false;
        scan = null;
      }
    })();
    return scan;
  }

  async function downloadLocal() {
    const { localDownloadStatus: status, localDownloadUrl, localDownloadName, localDownloadButton: go, localDownloadForm: form } = els;
    const url = localDownloadUrl.value.trim();
    if (!url) { setStatus(status, 'Enter the model URL.', 'error'); localDownloadUrl.focus(); return; }
    go.disabled = true;
    setStatus(status, 'Downloading model…', 'pending');
    try {
      const model = await api('/api/local-models/download', { method: 'POST', body: { url, name: localDownloadName.value.trim() } });
      form.reset();
      say(status, 'Downloaded ' + model.name, 'ok');
      if (!status.isConnected) showToast('Downloaded ' + model.name);
      await rescanLocalModels();
    } catch (error) {
      say(status, error.message, 'error');
    } finally {
      go.disabled = false;
    }
  }

  async function testLocalModel(id) {
    say(els.localModelsStatus, 'Testing model…', 'pending');
    try {
      const result = await api('/api/local-models/' + id + '/test', { method: 'POST' });
      say(els.localModelsStatus, result.reply || 'Model loaded.', 'ok');
    } catch (error) {
      say(els.localModelsStatus, error.message, 'error');
    }
  }

  function confirmRemoveLocalModel(id) {
    const model = state.localModels.find(m => m.id === id && m.managed);
    if (!model) return;
    openConfirm({
      title: 'Remove downloaded model?', message: 'Permanently delete ' + model.name + ' from this computer?',
      onConfirm: async () => {
        await api('/api/local-models/' + id, { method: 'DELETE' });
        await rescanLocalModels();
        await syncSelection();
      }
    });
  }

  async function refreshAccount() {
    state.accounts = (await api('/api/accounts').catch(() => ({ accounts: [] }))).accounts || [];
    state.accountsLoaded = true;
    updateModelChip();
  }

  return {
    loadModelGroups: () => Promise.all([refreshAccount(), rescanLocalModels()]),
    renderLocal, rescanLocalModels, testLocalModel, confirmRemoveLocalModel, downloadLocal, refreshAccount,
    useLocalModel: (id, options) => select('/api/local-models/' + id + '/use', options),
    useAccountModel: provider => select('/api/accounts/' + provider + '/use')
  };
}
