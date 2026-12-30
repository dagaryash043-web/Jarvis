import { el, button, imgIcon } from './ui.js';

export function createAssistants(ui) {
  const { state, els, api, assistantInfo, openDialog, closeDialog, openConfirm, applyScreen,
    renderCurrentChat, setStatus, editIcon, trashIcon, autoGrowPrompt, updateSendButton } = ui;
  const avatarUrl = name => '/avatars/' + name + '.svg';

  async function loadAssistants() {
    const [people, history] = await Promise.all([api('/api/assistants'), api('/api/assistant-chats')]);
    state.assistants = people.assistants;
    state.avatars = people.avatars;
    state.assistantChats = history.chats;
    state.assistant = state.assistants.find(a => a.id === state.assistant?.id) || state.assistants[0];
    if (!state.assistantChats.some(c => c.id === state.currentAssistantChat?.id)) state.currentAssistantChat = null;
    ui.pruneDrafts(true);
  }

  async function openAssistants(id) {
    if (!state.assistants.length) await loadAssistants();
    if (id) {
      state.assistant = state.assistants.find(a => a.id === id);
      state.currentAssistantChat = null;
      ui.syncDraft(true);
    }
    state.screen = 'assistants';
    applyScreen();
    renderAssistants();
    renderCurrentChat(true);
    els.assistantPrompt.focus();
  }

  function renderAssistants() {
    const active = assistantInfo();
    const chat = state.currentAssistantChat;
    els.assistantList.replaceChildren(...state.assistants.map(person => {
      const dataset = { id: person.id };
      const row = el('div', { className: 'assistant-row' }, [
        button('select-assistant', {
          className: 'assistant-select', dataset, attrs: { 'aria-pressed': String(active.id === person.id) },
          children: [imgIcon(avatarUrl(person.avatar)), el('span', { text: person.name })]
        }),
        button('assistant-edit', { className: 'icon-button', ariaLabel: 'Edit ' + person.name, html: editIcon, dataset })
      ]);
      if (!person.builtIn) row.append(button('assistant-delete', {
        className: 'icon-button', ariaLabel: 'Delete ' + person.name, html: trashIcon, dataset
      }));
      return row;
    }));
    els.assistantChatsEmpty.hidden = !!state.assistantChats.length;
    const chats = [...state.assistantChats.filter(item => item.pinned), ...state.assistantChats.filter(item => !item.pinned)];
    els.assistantChatsList.replaceChildren(...chats.map(item => {
      const dataset = { id: item.id };
      const owner = state.assistants.find(a => a.id === item.assistantId);
      const row = el('div', { className: 'assistant-row' }, [
        button('open-assistant-chat', {
          className: 'assistant-select', dataset, attrs: { 'aria-pressed': String(chat?.id === item.id) },
          children: [imgIcon(avatarUrl(owner?.avatar || 'star'), owner?.name), el('span', { text: (ui.hasQueue(true,item.id)?'Queued · ':ui.hasDraft(true,item.id)?'Draft · ':'')+item.title })]
        }),
        button('assistant-delete-chat', { className: 'icon-button', ariaLabel: 'Delete ' + item.title, html: trashIcon, dataset })
      ]);
      if (item.pinned) row.firstElementChild.insertAdjacentHTML('beforeend', ui.pinIcon);
      return row;
    }));
    els.assistantChatName.textContent = active.name;
    els.assistantEmptyName.textContent = active.name;
    els.assistantChatTagline.textContent = chat?.title || active.tagline;
    els.assistantEmptyTagline.textContent = active.tagline;
    els.assistantChatAvatar.src = els.assistantEmptyAvatar.src = avatarUrl(active.avatar);
    els.assistantChatRename.disabled = els.assistantChatDelete.disabled = !chat;
    const more = document.getElementById('assistant-chat-more');
    more.disabled = !chat;
    more.dataset.id = chat?.id || '';
    els.assistantSuggestions.replaceChildren(...['Plan my day', 'Help me write a message', 'Explain a topic'].map(text =>
      button('assistant-suggestion', { className: 'chip', label: text, dataset: { text } })
    ));
  }

  function useAssistantSuggestion(text) {
    els.assistantPrompt.value = text;
    els.assistantPrompt.focus();
    autoGrowPrompt(els.assistantPrompt);
    updateSendButton();
  }

  function pickAssistantAvatar(avatar) {
    state.pickedAvatar = avatar;
    els.assistantAvatarPicker.replaceChildren(...state.avatars.map(name =>
      button('pick-assistant-avatar', {
        className: 'icon-button', dataset: { avatar: name }, ariaLabel: name,
        attrs: { 'aria-pressed': String(name === avatar) }, children: [imgIcon(avatarUrl(name))]
      })
    ));
  }

  function openAssistantDialog(id) {
    const person = state.assistants.find(a => a.id === id);
    state.editingAssistantId = id;
    els.assistantDialogTitle.textContent = person ? 'Edit assistant' : 'New assistant';
    els.assistantName.value = person?.name || '';
    els.assistantTagline.value = person?.tagline || '';
    els.assistantInstructions.value = person?.instructions || '';
    pickAssistantAvatar(person?.avatar || 'star');
    setStatus(els.assistantDialogStatus, '');
    openDialog('assistant-dialog');
    els.assistantName.focus();
  }

  async function saveAssistant() {
    const id = state.editingAssistantId;
    const body = {
      name: els.assistantName.value.trim(), tagline: els.assistantTagline.value.trim(),
      instructions: els.assistantInstructions.value.trim(), avatar: state.pickedAvatar
    };
    try {
      const person = await api('/api/assistants' + (id ? '/' + id : ''), { method: id ? 'PATCH' : 'POST', body });
      await loadAssistants();
      closeDialog('assistant-dialog');
      await openAssistants(id ? null : person.id);
    } catch (error) {
      setStatus(els.assistantDialogStatus, error.message, 'error');
    }
  }

  function requestDeleteAssistant(id) {
    const person = state.assistants.find(a => a.id === id);
    if (!person || person.builtIn) return;
    openConfirm({
      title: 'Delete assistant?', message: 'Delete ' + person.name + ' and all their conversations?',
      onConfirm: async () => {
        await api('/api/assistants/' + id, { method: 'DELETE' });
        if (state.assistantStreaming?.chat?.assistantId === id) ui.stopAssistantMessage();
        await loadAssistants();
        await openAssistants();
      }
    });
  }

  return { openAssistants, loadAssistants, renderAssistants, openAssistantDialog, saveAssistant,
    requestDeleteAssistant, pickAssistantAvatar, useAssistantSuggestion };
}
