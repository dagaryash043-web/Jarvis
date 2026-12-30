import { el, button } from './ui.js';

// Messages written while a reply runs. They stay in memory like drafts, each
// belongs to one chat, and it is sent there whatever chat is open by then.
const MAX = 10;
const HOLD = {
  stopped: 'Not sent, because the reply was stopped.',
  failed: 'Not sent, because the last reply failed.',
  unsent: 'Not sent. Check the message, then try again.',
  work: 'Not sent, because the task is waiting for you.',
  denied: 'Not sent, because a step was not allowed.',
  cut: 'Not sent, because the last reply was cut off.',
  approval: 'Not sent, because a step is waiting for your approval.',
  changed: 'Not sent, because the model, folder or permissions changed.',
  update: 'The task may not have received this update.'
};

// Why the next message must not follow by itself, or '' after a normal end.
export function holdReason({ stopped, accepted, reply }) {
  if (!reply) return stopped ? 'stopped' : accepted ? 'failed' : 'unsent';
  if (reply.work && reply.work.state !== 'review') return 'work';
  if (reply.steps?.some(step => step.status === 'skipped' && step.summary !== 'Skipped after task update')) return 'denied';
  return reply.localUsage?.canContinue ? 'cut' : '';
}

export function createQueue(ui, chats) {
  const { state, els, showToast } = ui;
  const { current, stream, filesFor, selectChat, fetchChat, refreshList, send, sendCorrection } = chats;
  const lists = [new Map(), new Map()];
  const starting = [false, false];
  let serial = 0;

  // A message goes only to the model, folder and permissions it was written for.
  const setup = () => {
    const { activeModel, baseUrl, model, toolPolicy } = state.settings;
    return JSON.stringify([activeModel, activeModel.type === 'local' && [baseUrl, model],
      state.codeFolder?.id, toolPolicy, !!ui.museKey()]);
  };
  const visible = list => state.screen === (list.assistant ? 'assistants' : 'chat') && current(list.assistant)?.id === list.chatId;

  const bars = [false, true].map(assistant => {
    const prompt = assistant ? els.assistantPrompt : els.prompt;
    const box = prompt.closest('.composer, .wa-composer');
    const rows = el('ul', { className: 'queue-list', attrs: { 'aria-label': 'Queued messages' } });
    const note = el('span', { attrs: { role: 'status' } });
    const now = button('queue-send', { label: 'Send now', className: 'secondary-button small-button' });
    const root = el('div', { className: 'queue-bar', attrs: { hidden: true } }, [rows, el('div', { className: 'queue-foot' }, [note, now])]);
    const add = button('queue-message', { label: 'Queue', className: 'secondary-button small-button queue-add',
      title: 'Send this after the current reply', attrs: { hidden: true } });
    box.before(root);
    box.querySelector('.send-button').before(add);
    return { prompt, rows, note, now, root, add };
  });

  function draw(item) {
    const dataset = { id: item.id };
    const files = item.files.map(file => file.name).join(', ');
    const name = item.text || files;
    if (item.state === 'editing') {
      item.field = el('textarea', { className: 'text-input', attrs: { rows: 2, maxlength: 100000, 'aria-label': 'Edit queued message' } });
      item.field.value = item.text;
      item.field.addEventListener('keydown', event => {
        if (event.isComposing || !['Enter', 'Escape'].includes(event.key) || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        closeEdit(item.id, event.key === 'Enter');
      });
      item.node.replaceChildren(item.field,
        button('queue-save', { label: 'Save', className: 'primary-button small-button', dataset }),
        button('queue-cancel', { label: 'Cancel', className: 'secondary-button small-button', dataset }));
      return;
    }
    const busy = item.state === 'sending';
    item.update = button('queue-update', { label: 'Send as update', className: 'preview-text', dataset, attrs: { hidden: true },
      title: 'Tell the running task now instead of waiting' });
    item.node.replaceChildren(
      button('queue-edit', { className: 'queue-text', label: name, title: 'Edit: ' + name.slice(0, 300), disabled: busy, dataset }),
      ...(item.text && files ? [el('span', { className: 'queue-files', text: item.files.length + (item.files.length === 1 ? ' file' : ' files'), title: files })] : []),
      item.update,
      busy ? el('span', { className: 'queue-files', text: 'Sending…' }) :
        button('queue-remove', { className: 'chip-remove', label: '×', ariaLabel: 'Remove queued message: ' + name.slice(0, 80), dataset })
    );
  }

  function noteFor(list, running) {
    if (list.hold) return HOLD[list.hold];
    if (!running) return list.items.some(item => item.state === 'editing') ? 'Save your edit to send it.' : '';
    const other = running.chat && running.chat.id !== list.chatId;
    return other ? 'Sends when the reply in “' + running.chat.title + '” is finished.' : 'Sends when this reply is finished.';
  }

  function refresh(assistant) {
    const bar = bars[Number(assistant)];
    const running = stream(assistant);
    const list = lists[Number(assistant)].get(current(assistant)?.id);
    const items = list?.items || [];
    bar.add.hidden = !running || !(bar.prompt.value.trim() || filesFor(assistant).length);
    bar.root.hidden = !items.length;
    // Keep the rows in place, so focus and a half-written edit survive.
    for (const row of [...bar.rows.children]) if (!items.some(item => item.node === row)) row.remove();
    for (const item of items) {
      if (item.node.parentNode !== bar.rows) bar.rows.append(item.node);
      item.update.hidden = !!item.state || !canUpdate(item, list, running);
    }
    if (!items.length) return;
    bar.now.hidden = !list.hold;
    const note = noteFor(list, running);
    if (bar.note.textContent !== note) bar.note.textContent = note;
  }

  const canUpdate = (item, list, running) => !!running?.workControl && running.chat?.id === list.chatId &&
    !!item.text && !item.files.length && !/^\/\w/.test(item.text);

  function find(id) {
    for (const map of lists) for (const list of map.values()) {
      const item = list.items.find(entry => entry.id === Number(id));
      if (item) return { list, item };
    }
    throw new Error('This message is no longer in the queue.');
  }

  function drop(list, item) {
    const index = list.items.indexOf(item);
    if (index < 0) return;
    const focused = item.node.contains(document.activeElement);
    list.items.splice(index, 1);
    if (!list.items.length) lists[Number(list.assistant)].delete(list.chatId);
    refresh(list.assistant);
    if (focused) (list.items[index] || list.items[index - 1])?.node.querySelector('button')?.focus();
    if (focused && !list.items.length) bars[Number(list.assistant)].prompt.focus();
    if (!visible(list)) refreshList(list.assistant);
  }

  function hold(list, reason) {
    list.hold = reason;
    refresh(list.assistant);
    if (visible(list)) return;
    refreshList(list.assistant);
    showToast('Queued messages were not sent. Open the chat marked “Queued” to decide.');
  }

  async function add(assistant, text, files, draft) {
    const running = stream(assistant);
    let chat = current(assistant);
    if (!chat && !running.chat) return showToast('Jarvis is still opening this chat. Send the message again in a moment.');
    if (!chat) {
      chat = await selectChat(assistant);
      if (!draft.current() || chat !== current(assistant)) throw new Error('Chat changed. Return to your draft to send it.');
    }
    const map = lists[Number(assistant)];
    const list = map.get(chat.id) || { assistant, chatId: chat.id, items: [], hold: '' };
    if (list.items.length >= MAX) return showToast('Up to ten messages can wait. Remove one first.', 'error');
    map.set(chat.id, list);
    const item = { id: ++serial, text, files, setup: setup(), state: '', node: el('li', { className: 'queue-item' }) };
    draw(item);
    list.items.push(item);
    draft.accepted(files, true);
    refresh(assistant);
    void next(assistant);
  }

  // One message at a time. The end of its reply calls settled() again.
  async function next(assistant, first) {
    const slot = Number(assistant);
    if (starting[slot] || stream(assistant)) return;
    const ready = [...lists[slot].values()].filter(list => !list.hold && list.items.length && !list.items[0].state);
    const list = ready.find(entry => entry.chatId === first) || ready[0];
    if (!list) return;
    const item = list.items[0];
    starting[slot] = true;
    item.state = 'sending';
    draw(item);
    refresh(assistant);
    let result;
    try {
      const opened = current(assistant)?.id === list.chatId ? null : await fetchChat(assistant, list.chatId);
      const chat = current(assistant)?.id === list.chatId ? current(assistant) : opened;
      // A message sent by hand came first, or the chat was deleted meanwhile.
      if (stream(assistant) || !list.items.includes(item)) return;
      const problem = document.getElementById('approval-dialog').open ? 'approval' : item.setup !== setup() ? 'changed' : '';
      if (problem) return hold(list, problem);
      result = send(assistant, undefined, { queued: { chat, text: item.text, files: item.files,
        current: () => true, accepted: () => drop(list, item) } });
    } catch (error) {
      hold(list, 'unsent');
      showToast(error.message, 'error');
    } finally {
      starting[slot] = false;
      if (!result) {
        item.state = '';
        draw(item);
        refresh(assistant);
        void next(assistant);
      }
    }
    if (!result) return;
    await result.catch(error => showToast(error.message, 'error'));
    if (!list.items.includes(item)) return;
    item.state = '';
    draw(item);
    if (list.hold) refresh(assistant);
    else hold(list, 'unsent');
  }

  // Called once after every reply, also after one that was typed directly.
  function settled(assistant, running, reply, accepted) {
    const reason = holdReason({ stopped: running.controller.signal.aborted, accepted, reply });
    if (reason) for (const list of [...lists[Number(assistant)].values()]) hold(list, reason);
    refresh(assistant);
    if (!reason) void next(assistant, running.chat?.id);
  }

  function sendNow() {
    const assistant = state.screen === 'assistants';
    const list = lists[Number(assistant)].get(current(assistant)?.id);
    if (!list) return;
    // The owner decided, so the present model, folder and permissions apply.
    list.hold = '';
    for (const item of list.items) item.setup = setup();
    refresh(assistant);
    if (bars[Number(assistant)].now.hidden) bars[Number(assistant)].prompt.focus();
    void next(assistant, list.chatId);
  }

  function edit(id) {
    const { list, item } = find(id);
    if (item.state) return;
    item.state = 'editing';
    draw(item);
    refresh(list.assistant);
    item.field.focus();
    item.field.setSelectionRange(item.text.length, item.text.length);
  }

  function closeEdit(id, save) {
    const { list, item } = find(id);
    if (item.state !== 'editing') return;
    const text = item.field.value.trim();
    if (save && !text && !item.files.length) return drop(list, item);
    if (save) Object.assign(item, { text, setup: setup() });
    item.state = '';
    draw(item);
    refresh(list.assistant);
    item.node.querySelector('button').focus();
    void next(list.assistant, list.chatId);
  }

  async function update(id) {
    const { list, item } = find(id);
    const running = stream(list.assistant);
    if (item.state || !canUpdate(item, list, running)) return;
    item.state = 'sending';
    draw(item);
    try {
      await sendCorrection(running.workControl, item.text);
      drop(list, item);
    } catch (error) {
      // It may have arrived. Never send it a second time without asking.
      if (list.items.includes(item)) hold(list, 'update');
      throw error;
    } finally {
      item.state = '';
      draw(item);
      refresh(list.assistant);
      void next(list.assistant, list.chatId);
    }
  }

  function prune(assistant, ids) {
    const map = lists[Number(assistant)];
    for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
  }

  return {
    add, refresh, settled, prune,
    has: (assistant, id) => lists[Number(assistant)].has(id),
    act(action, target) {
      const { id } = target.dataset;
      if (action === 'message') return send(state.screen === 'assistants');
      if (action === 'send') return sendNow();
      if (action === 'remove') { const { list, item } = find(id); return drop(list, item); }
      if (action === 'edit') return edit(id);
      if (action === 'update') return update(id);
      return closeEdit(id, action === 'save');
    }
  };
}
