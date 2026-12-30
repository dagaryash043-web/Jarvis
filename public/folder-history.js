import { el, button } from './ui.js';

// "History" in the Folder panel, and the list of changed files below a
// program. Restoring sends the same command as Undo, so the server checks the
// files again and asks before it changes them.
const KINDS = { added: 'Added', changed: 'Changed', deleted: 'Deleted' };
const SKIPPED = { hidden: 'hidden', dependencies: 'dependencies or system folders', output: 'build output', credentials: 'may hold credentials',
  links: 'links', large: 'larger than 10 MB', names: 'unusual names', unreadable: 'could not be read', room: 'beyond 250 MB' };
const files = count => count.toLocaleString('en') + (count === 1 ? ' file' : ' files');
const when = time => new Date(time).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function changesCard({ counts = {}, note, ...names }) {
  const used = Object.keys(KINDS).filter(kind => counts[kind] > 0);
  if (!used.length) return el('p', { className: 'folder-changes-note', text: note || '' });
  const total = used.reduce((sum, kind) => sum + counts[kind], 0), shown = used.reduce((sum, kind) => sum + (names[kind]?.length || 0), 0);
  return el('details', { className: 'program-changes code-block' }, [
    el('summary', { text: files(total) + ' changed while it ran · ' + used.map(kind => counts[kind].toLocaleString('en') + ' ' + kind).join(' · ') }),
    el('ul', {}, used.flatMap(kind => (names[kind] || []).map(name => el('li', {}, [el('span', { className: 'change-kind', text: KINDS[kind] }), el('code', { text: name })])))),
    shown < total && el('p', { text: files(total - shown) + ' more are not listed.' }),
    note && el('p', { text: note })
  ]);
}

// Colours only the prefixes the server supplies. Source stays plain text.
export function showLines(node, text) {
  node.replaceChildren();
  for (const part of text.split('\n')) {
    const kind = part.startsWith('+') ? 'added' : part.startsWith('-') ? 'removed' : 'heading';
    if (node.lastElementChild?.className !== kind) node.append(el('span', { className: kind }));
    node.lastElementChild.append(part + '\n');
  }
}

export function createFolderHistory({ state, api }) {
  const box = document.getElementById('folder-history'), list = document.getElementById('folder-history-list'), note = document.getElementById('folder-history-note');
  let request = 0;
  const ask = (path, body) => api('/api/folder-history/' + path, { method: 'POST', body: { folderId: state.codeFolder?.id, ...body } });

  // A new folder, or a new change, makes everything shown so far old.
  function reset() {
    request++;
    box.hidden = !state.codeFolder;
    list.replaceChildren();
    note.textContent = '';
    if (box.open && state.codeFolder) void load();
  }

  async function load() {
    const mine = ++request;
    note.textContent = 'Reading the history…';
    let result;
    try { result = await ask('states'); }
    catch (error) { if (mine === request) note.textContent = error.message; return; }
    if (mine !== request) return;
    note.textContent = (result.enabled ? '' : 'History is off. Turn it on under Settings, Data. ') +
      (result.states.length ? 'Jarvis saves the folder before the first edit or program of a message. Hidden files, dependencies, build output, credential files, links and files above 10 MB are not covered.' :
        result.enabled ? 'Nothing is saved yet. Jarvis saves the folder before the first edit or program of a message.' : '');
    list.replaceChildren(...result.states.map(item => el('li', {}, [
      button('folder-state', { className: 'secondary-button folder-state', dataset: { id: item.id }, attrs: { 'aria-expanded': 'false' }, children: [
        el('strong', { text: when(item.time) + ' · ' + (item.count ? files(item.count) + ' changed' : 'no changes') }), el('span', { text: item.cause })] })
    ])));
  }

  const restore = (label, id, mode, time, options = {}) => button('undo-project-edit', { className: 'secondary-button small-button', label, ...options,
    dataset: { editId: 'saved:' + id + ':' + mode, command: mode.startsWith('file:') ? 'Restore project file ' + mode.slice(5) + ' from history · ' + when(time) : 'Restore project files from history · ' + when(time) } });

  async function openState(target) {
    const entry = target.closest('li'), id = target.dataset.id, open = target.getAttribute('aria-expanded') === 'true';
    entry.querySelector('.folder-state-detail')?.remove();
    target.setAttribute('aria-expanded', String(!open));
    if (open) return;
    const detail = el('div', { className: 'folder-state-detail', attrs: { role: 'status' } }, ['Comparing with the folder…']), mine = request;
    entry.append(detail);
    let result;
    try { result = await ask('changes', { state: id }); }
    catch (error) { detail.textContent = error.message; return; }
    if (mine !== request || !detail.isConnected) return;
    const outside = result.files.filter(file => file.outside), own = result.files.length - outside.length;
    const skipped = Object.entries(result.skipped || {}).filter(([key]) => SKIPPED[key]).map(([key, count]) => count.toLocaleString('en') + ' ' + SKIPPED[key]);
    detail.removeAttribute('role');
    detail.replaceChildren(...[
      el('p', { className: 'dialog-note', text: result.files.length ? 'Since this state ' + (result.files.length === 1 ? 'this file is' : 'these ' + files(result.files.length) + ' are') + ' different. Select a name to see the lines.' : 'The folder is the same as in this state.' }),
      result.files.length > 0 && el('ul', { className: 'folder-state-files' }, result.files.slice(0, 300).map(file => el('li', {}, [
        button('folder-state', { className: 'ghost-button small-button', dataset: { id, file: file.name }, attrs: { 'aria-expanded': 'false' }, children: [
          el('span', { className: 'change-kind', text: KINDS[file.kind] }), el('code', { text: file.name }),
          file.outside && el('span', { className: 'change-outside', text: 'Changed later outside of Jarvis' })].filter(Boolean) }),
        restore('Restore', id, 'file:' + file.name, result.time, { ariaLabel: 'Restore ' + file.name })
      ]))),
      result.files.length > 300 && el('p', { className: 'dialog-note', text: files(result.files.length - 300) + ' more are not listed. Restoring includes them.' }),
      el('div', { className: 'folder-edit-actions' }, [
        own > 0 && restore('Restore ' + files(own), id, 'mine', result.time),
        outside.length > 0 && restore('Restore all, with ' + files(outside.length) + ' changed outside of Jarvis', id, 'all', result.time)
      ]),
      outside.length > 0 && own > 0 && el('p', { className: 'dialog-note', text: 'The first button keeps the files that were changed outside of Jarvis.' }),
      skipped.length > 0 && el('p', { className: 'dialog-note', text: 'Not covered here: ' + skipped.join(', ') + '.' })
    ].filter(Boolean));
  }

  async function openFile(target) {
    const entry = target.closest('li'), open = target.getAttribute('aria-expanded') === 'true';
    entry.querySelector('pre')?.remove();
    target.setAttribute('aria-expanded', String(!open));
    if (open) return;
    const view = el('pre', { className: 'folder-lines', text: 'Reading…', attrs: { tabindex: 0, 'aria-label': 'Differences in ' + target.dataset.file } });
    entry.append(view);
    try { showLines(view, (await ask('text', { state: target.dataset.id, file: target.dataset.file })).text); }
    catch (error) { view.textContent = error.message; }
  }

  box.addEventListener('toggle', () => { if (box.open && !list.childElementCount) void load(); });
  return { resetHistory: reset, folderState: target => target.dataset.file ? openFile(target) : openState(target) };
}
