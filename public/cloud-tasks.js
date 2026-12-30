import { el, button } from './ui.js';

// The page side of tasks with a cloud model: which connections can run them,
// the question before the first request and at a limit, and what was used.

/** Why this model cannot run a task, or '' when the server may try it. */
export function taskProblem(active, command) {
  if (active?.type === 'agent') return 'The Codex agent plans its own work. Send the request without ' + command + ' or choose another model.';
  return ['gguf', 'cloud', 'account'].includes(active?.type) ? '' : 'Choose a local GGUF or a connected cloud model for ' + command + '.';
}
/** Models that carry out a plan as a task, which checks its own work. */
export const runsTasks = active => ['gguf', 'cloud'].includes(active?.type);

const amount = (count, word) => count.toLocaleString() + ' ' + word + (count === 1 ? '' : 's');
export function spentText(spent) {
  if (!spent?.requests) return '';
  const tokens = (spent.input || 0) + (spent.output || 0);
  return [amount(spent.requests, 'request'), tokens && amount(tokens, 'token'),
    spent.cost > 0 && (spent.cost < 0.01 ? 'less than $0.01' : 'about $' + spent.cost.toFixed(2))].filter(Boolean).join(' · ');
}
export const spentLine = spent => el('p', { className: 'work-spent', text: spentText(spent), attrs: { hidden: !spent?.requests } });

const startLines = ({ provider, folder, files, plan, local, requests, cost }) => [
  provider + ' receives what the task needs: this chat, the files it reads' + (folder ? ' in “' + folder + '”' : '') + ', search results and command output.',
  files?.length && 'It also receives passages from documents kept in this chat: ' + files.join(', ') + '.',
  'A task can take many requests. ' + (local ? 'This server runs on your PC.' : plan ? 'They count towards the limits of your plan.' : 'They use your paid allowance.') +
    ' Jarvis asks again after ' + requests + ' requests' + (cost ? ' or about $' + cost : '') + '.',
  'Your permission settings stay the same.'
];
const limitLines = ({ provider, spent, requests, cost }) => [
  'This task has used ' + spentText(spent) + ' at ' + provider + '.',
  'Continue allows ' + requests + ' more requests' + (cost ? ' or about $' + cost : '') + '. If you pause, everything done so far stays and you can resume later.'
];

export function createTaskQuestions({ api, showToast }) {
  const queue = [];
  let current = null, dialog = null;

  function build() {
    dialog = el('dialog', { id: 'task-question', className: 'dialog small-dialog', attrs: { 'aria-labelledby': 'task-question-title', 'aria-describedby': 'task-question-text' } });
    dialog.addEventListener('close', () => { if (current && !dialog.open) answer(false); });
    document.body.append(dialog);
  }

  function next() {
    if (current || !queue.length) return;
    current = queue.shift();
    if (!dialog) build();
    const { question } = current, start = question.kind === 'start';
    dialog.replaceChildren(
      el('div', { className: 'dialog-head' }, [el('h2', { id: 'task-question-title', text: start ? 'Start with ' + question.model + '?' : 'Keep this task going?' })]),
      el('div', { className: 'dialog-body' }, [
        el('div', { id: 'task-question-text' }, (start ? startLines : limitLines)(question).filter(Boolean).map(text => el('p', { text }))),
        start && el('label', { className: 'task-question-again' }, [el('input', { type: 'checkbox', id: 'task-question-again' }), 'Don’t ask again for this model in this chat']),
        el('div', { className: 'button-row' }, [
          button('answer-task', { label: start ? 'Cancel' : 'Pause task', className: 'secondary-button', attrs: { autofocus: true } }),
          button('answer-task', { label: start ? 'Start' : 'Continue', className: 'primary-button', dataset: { yes: 'true' } })
        ])
      ]));
    dialog.showModal();
    // The window may be in the tray while a task waits for an answer.
    window.jarvisDesktop?.background?.('attention', current.target).catch(() => {});
  }

  function finish(entry) {
    entry.signal?.removeEventListener('abort', entry.cancel);
    if (current !== entry) return void queue.splice(queue.indexOf(entry), 1);
    current = null;
    if (dialog.open) dialog.close();
    next();
  }

  async function answer(approved) {
    const entry = current;
    if (!entry) return;
    const remember = approved && !!dialog.querySelector('#task-question-again')?.checked;
    finish(entry);
    try {
      const result = await api('/api/task-questions/' + entry.question.id, { method: 'POST', body: { approved, remember } });
      if (result.expired) showToast('This question expired. Send the request again.', 'error');
    } catch (error) { showToast(error.message, 'error'); }
  }

  return {
    ask(question, target, signal) {
      if (signal?.aborted) return;
      const entry = { question, target, signal };
      entry.cancel = () => finish(entry);
      signal?.addEventListener('abort', entry.cancel, { once: true });
      queue.push(entry);
      next();
    },
    withdraw(id) {
      const entry = current?.question.id === id ? current : queue.find(item => item.question.id === id);
      if (entry) finish(entry);
    },
    answer: target => answer(target.dataset.yes === 'true')
  };
}
