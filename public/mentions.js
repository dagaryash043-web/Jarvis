import { el, button } from './ui.js';

// @ in the message box adds files. A chosen file is kept as data in the draft
// and shown as a chip. The @path in the text is only for reading.
const MAX = 8;
const NO_FILES = /^\/(?:continue|image|analyze|browse|run|shell|jobs|gpu|research|preview|apptest|calc|time|doc|find|code|calls|definition|weather|aqi|patch)(?:\s|$)/i;

// Commands that never look at chosen files. The files stay in the draft.
export const takesFiles = text => !NO_FILES.test(text.trim());

// The @word that ends at the cursor. An @ inside a word, as in an e-mail
// address, is ordinary text.
export function wordAt(text, caret) {
  const found = /(?:^|\s)@([^\s@]{0,200})$/.exec(text.slice(0, caret));
  return found && { query: found[1], start: caret - found[1].length - 1 };
}

// Keeps the list honest while the next answer is on its way.
function fits(path, query) {
  let at = 0;
  const low = path.toLowerCase();
  return [...query.toLowerCase().replaceAll('\\', '/').replace(/^\.?\//, '')].every(letter => (at = low.indexOf(letter, at) + 1) > 0);
}

// What the server needs for one message.
export const chosenPaths = list => list.map(({ source, folder, path }) => ({ source, path, ...(folder && { folder }) }));

export function createMentions(ui, { draftsFor }) {
  const { state, els, api, showToast } = ui;
  const boxes = [false, true].map(assistant => {
    const prompt = assistant ? els.assistantPrompt : els.prompt;
    const id = assistant ? 'assistant-mention-menu' : 'mention-menu';
    const menu = el('div', { id, className: 'menu command-menu mention-menu', attrs: { role: 'listbox', 'aria-label': 'Files', hidden: true } });
    const count = el('div', { className: 'sr-only', attrs: { role: 'status' } });
    const chips = el('div', { className: 'attachment-list mention-list', attrs: { 'aria-label': 'Files chosen with @', hidden: true } });
    (assistant ? document.getElementById('assistant-attachments') : els.attachmentList).after(chips);
    prompt.before(menu, count);
    const box = { assistant, prompt, menu, count, chips, files: [], word: null, active: 0, timer: 0, request: null };
    // Keep the keyboard of a phone open while a file is tapped.
    menu.addEventListener('mousedown', event => event.preventDefault());
    prompt.addEventListener('input', event => { if (!event.isComposing) look(box); });
    prompt.addEventListener('compositionend', () => look(box));
    prompt.addEventListener('click', () => look(box));
    prompt.addEventListener('blur', () => hide(box));
    prompt.addEventListener('keyup', event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) look(box); });
    // Before the handler that sends the message.
    prompt.addEventListener('keydown', event => keys(box, event), true);
    return box;
  });
  const boxFor = assistant => boxes[Number(assistant)];

  function hide(box) {
    clearTimeout(box.timer);
    box.request?.abort();
    box.word = box.request = null;
    box.files = [];
    draw(box);
  }

  function look(box) {
    const { prompt } = box;
    const word = prompt.selectionStart === prompt.selectionEnd && document.activeElement === prompt ? wordAt(prompt.value, prompt.selectionStart) : null;
    if (!word) {
      box.closed = null;
      return box.word && hide(box);
    }
    if (box.word?.query === word.query && box.word.start === word.start) return;
    // Esc closes the list for this word until another one begins.
    if (box.closed === word.start) return;
    box.closed = null;
    box.word = word;
    box.active = 0;
    box.files = box.files.filter(file => fits(file.path, word.query));
    draw(box);
    clearTimeout(box.timer);
    box.request?.abort();
    box.timer = setTimeout(() => void search(box, word), 60);
  }

  async function search(box, word) {
    const request = box.request = new AbortController();
    const folder = state.codeFolder?.id;
    let files = [];
    try {
      ({ files } = await api('/api/mentions', { method: 'POST', body: { query: word.query, folderId: folder }, signal: request.signal }));
    } catch { /* without a list the @ stays ordinary text */ }
    if (box.word !== word || request.signal.aborted) return;
    // The message may have been sent, or another draft opened, meanwhile.
    const { prompt } = box;
    if (folder !== state.codeFolder?.id || wordAt(prompt.value, prompt.selectionStart)?.query !== word.query) return hide(box);
    box.files = files.map(file => ({ ...file, ...(file.source === 'folder' && { folder }) }));
    box.active = 0;
    draw(box);
  }

  function draw(box) {
    const { menu, prompt, files, count } = box;
    menu.replaceChildren(...files.map(({ source, path }, index) => {
      const cut = path.lastIndexOf('/') + 1;
      const place = source === 'workspace' ? 'Workspace' : path.slice(0, cut) || state.codeFolder?.name || 'Code folder';
      return button('pick-mention', { className: 'menu-item', role: 'option', dataset: { index }, title: path,
        attrs: { id: menu.id + '-' + index, tabindex: -1 },
        children: [el('strong', { text: path.slice(cut) }), el('span', { text: place })] });
    }));
    menu.hidden = !files.length;
    const said = files.length ? files.length + (files.length === 1 ? ' file' : ' files') + '. Use the arrow keys, then Enter.' : '';
    if (count.textContent !== said) count.textContent = said;
    if (files.length) prompt.setAttribute('aria-controls', menu.id);
    else for (const name of ['aria-controls', 'aria-activedescendant']) prompt.removeAttribute(name);
    mark(box);
  }

  function mark({ menu, prompt, files, active }) {
    if (!files.length) return;
    [...menu.children].forEach((row, index) => row.setAttribute('aria-selected', String(index === active)));
    prompt.setAttribute('aria-activedescendant', menu.children[active].id);
    menu.children[active].scrollIntoView({ block: 'nearest' });
  }

  function keys(box, event) {
    if (event.isComposing || !box.files.length || event.ctrlKey || event.metaKey || event.altKey) return;
    const { key } = event;
    if (event.shiftKey ? true : !['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'Escape') {
      box.closed = box.word.start;
      return hide(box);
    }
    if (key === 'Enter' || key === 'Tab') return pick(box, box.active);
    box.active = (box.active + (key === 'ArrowDown' ? 1 : box.files.length - 1)) % box.files.length;
    mark(box);
  }

  function pick(box, index) {
    const { prompt, word, assistant } = box, file = box.files[index];
    if (!file || !word) return;
    const chosen = draftsFor(assistant).mentions();
    const known = chosen.some(item => item.source === file.source && item.folder === file.folder && item.path === file.path);
    hide(box);
    if (!known && chosen.length >= MAX) return showToast('Up to eight files can be chosen with @. Remove one first.', 'error');
    if (!known) chosen.push({ ...file, mention: true, name: file.path });
    const end = word.start + word.query.length + 1;
    const space = /^\s/.test(prompt.value.slice(end)) ? '' : ' ';
    prompt.setRangeText('@' + file.path + space, word.start, end, 'end');
    render(assistant);
    prompt.focus();
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function render(assistant) {
    const { chips } = boxFor(assistant), files = draftsFor(assistant).mentions();
    chips.hidden = !files.length;
    chips.replaceChildren(...files.map((file, index) => el('span', { className: 'attachment-chip' }, [
      el('span', { className: 'attachment-name', text: '@' + file.path, title: (file.source === 'workspace' ? 'Workspace: ' : 'Code folder: ') + file.path }),
      button('remove-mention', { dataset: { index }, className: 'chip-remove', label: '×', ariaLabel: 'Remove ' + file.path })
    ])), ...(files.length ? [el('span', { className: 'attachment-note', text: 'Jarvis reads these files when you send and shares them with the selected model.' })] : []));
  }

  return {
    render,
    pickMention: target => pick(boxFor(state.screen === 'assistants'), Number(target.dataset.index)),
    removeMention(target) {
      const assistant = state.screen === 'assistants', { prompt } = boxFor(assistant);
      const [file] = draftsFor(assistant).mentions().splice(Number(target.dataset.index), 1);
      render(assistant);
      // Take the readable path out as well, if it is still there as written.
      const at = file ? prompt.value.indexOf('@' + file.path) : -1;
      if (at !== -1) {
        const end = at + file.path.length + 1;
        prompt.setRangeText('', at, end + Number(prompt.value[end] === ' '), 'end');
        prompt.dispatchEvent(new Event('input', { bubbles: true }));
      }
      prompt.focus();
    }
  };
}
