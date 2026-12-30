import { el, button } from './ui.js';

// The page side of "Allow for this chat": what the approval dialog offers, how
// much time is left, and the list in the permission menu.
const many = { web_search: 'Search the web', fetch_page: 'Read web pages', project_read: 'Read project files', read_file: 'Read workspace files', load_skill: 'Load skills', calculate: 'Calculate locally' };

export function createChatPermissions({ api, showToast, stepName }) {
  const byId = id => document.getElementById(id);
  const dialog = byId('approval-dialog');
  const offer = byId('approval-chat'), allow = byId('approval-chat-button'), info = byId('approval-chat-note');
  const inputs = byId('approval-args'), expiry = byId('approval-expiry');
  const toolName = tool => tool === 'project_patch' ? 'Edit files in the connected folder' : many[tool] || stepName(tool);
  let clock = 0, showAll = false, listed = false;

  // A phone may only allow what its owner has seen in full.
  const seen = () => !showAll || inputs.scrollTop + inputs.clientHeight >= inputs.scrollHeight - 2;
  function unlock() {
    if (!allow.disabled || !seen()) return;
    showAll = false;
    allow.disabled = false;
  }
  inputs.addEventListener('scroll', unlock);

  // Call this after the dialog is open, so the size of the text is known.
  function showStep(step, deadline) {
    const { name, remember } = step;
    offer.hidden = !remember;
    showAll = step.showAll === true;
    if (remember) {
      allow.textContent = remember === 'edit' ? 'Allow edits for this chat' : 'Allow for this chat';
      allow.disabled = !seen();
      info.textContent = (remember === 'edit'
        ? 'Allowing edits for this chat lets this model change files in this folder without asking. Programs still ask. You can undo edits in the Folder panel.'
        : 'Allowing it for this chat covers “' + toolName(name) + '” for this model without asking.' +
          (['web_search', 'fetch_page'].includes(name) ? ' Search words and addresses can contain text from the chat.' : '')) +
        ' It ends when you change the model, folder or permissions, or restart Jarvis.' +
        (allow.disabled ? ' Scroll to the end of the text above to choose it.' : '');
    }
    const tick = () => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      expiry.hidden = left >= 60;
      expiry.textContent = left >= 60 ? '' : left > 0 ? 'This request expires in ' + left + (left === 1 ? ' second.' : ' seconds.') : 'This request expired.';
    };
    clearInterval(clock);
    clock = setInterval(tick, 1000);
    tick();
  }

  const list = byId('choice-permits');
  async function renderList() {
    const { permissions } = await api('/api/chat-permissions');
    list.replaceChildren(...(permissions.length ? [el('h4', { text: 'Allowed in chats' })] : []), ...permissions.map(item =>
      el('div', { className: 'permit-row' }, [
        el('span', {}, [el('strong', { text: toolName(item.tool) }), el('small', { text: [item.chat, item.model, item.folder].filter(Boolean).join(' · ') })]),
        button('ask-again', { className: 'secondary-button small-button', label: 'Ask again', dataset: { id: item.id },
          ariaLabel: 'Ask again before: ' + toolName(item.tool) + ' in ' + item.chat })
      ])));
    list.hidden = !listed || !permissions.length;
  }

  return {
    showStep,
    stopClock: () => clearInterval(clock),
    canAllow: () => dialog.open && !offer.hidden && !allow.disabled && seen(),
    showPermits(on) {
      listed = on;
      list.hidden = true;
      if (on) renderList().catch(() => {/* an older server has no list */});
    },
    async askAgain(target) {
      target.disabled = true;
      await api('/api/chat-permissions/' + target.dataset.id, { method: 'DELETE' });
      await renderList();
      (list.querySelector('button') || byId('choice-list').querySelector('[aria-pressed="true"]'))?.focus();
      showToast('Jarvis will ask again before this step.');
    }
  };
}
