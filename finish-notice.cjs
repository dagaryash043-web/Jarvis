'use strict';

// Tells the owner that work ended while the window was hidden or behind another
// one, and keeps the PC awake while work runs. A notification shows up on a
// locked screen too, so no chat, task or file text ever reaches one.
const LONG_MS = 20 * 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The page may name a chat only by its ID. Anything else just opens the window.
const chat = value => typeof value?.id === 'string' && ID.test(value.id) ? { kind: 'chat', id: value.id, assistant: value.assistant === true } : null;

module.exports = function createFinishNotice({ settings, away, notify, open, blocker, busy, longMs = LONG_MS, joinMs = 1500, checkMs = 5000 }) {
  let ended = [], joining = null, timer = null, held = null;
  const on = key => settings()[key] !== false;
  const wanted = () => on('notifyFinished') && away();
  const tell = (title, body, target) => { notify('Jarvis · ' + title, body, () => open(target)); return true; };

  // Several tasks started together often end together. One notice is enough.
  function tellTasks() {
    const tasks = ended;
    ended = [];
    joining = null;
    if (!tasks.length || !wanted()) return false;
    const failed = tasks.filter(task => task.failed).length;
    if (tasks.length > 1) return tell(tasks.length + ' tasks ended', failed ? failed + (failed === 1 ? ' needs' : ' need') + ' attention. Open Jarvis for details.' : 'Open Jarvis to see the results.', { kind: 'tasks' });
    const [{ id, code }] = tasks, name = code ? 'Code task' : 'Background task';
    return tell(name + (failed ? ' needs attention' : ' finished'), failed ? 'Open Jarvis to see what happened.' : code ? 'Open Jarvis to review the changes.' : 'Open Jarvis to read the result.', { kind: 'task', id });
  }

  function check() {
    let run = false;
    try { run = on('stayAwake') && busy() === true; } catch { /* Jarvis is closing. */ }
    if (run && held === null) held = blocker.start('prevent-app-suspension');
    else if (!run && held !== null) { blocker.stop(held); held = null; }
  }

  return {
    check,
    reply(value) {
      if (!(Number(value?.ms) >= longMs) || !wanted()) return false;
      return value.failed === true ? tell('A reply stopped early', 'Open Jarvis to see what happened.', chat(value)) : tell('Your reply is ready', 'Open Jarvis to read it.', chat(value));
    },
    task(task) {
      ended.push(task);
      if (!joining) { joining = setTimeout(tellTasks, joinMs); joining.unref?.(); }
    },
    // A reminder is the reason to interrupt, so it always shows. Results follow the setting.
    schedule({ id, title, kind }) {
      return kind === 'reminder' || wanted() ? tell(title, 'Open Schedules to view the details.', { kind: 'schedule', id }) : false;
    },
    // Work stands still and the request expires, so this ignores the setting.
    approval(value) {
      return away() ? tell('Approval needed', 'Open Jarvis to review the next step.', chat(value)) : false;
    },
    start() { timer = setInterval(check, checkMs); timer.unref?.(); check(); },
    stop() {
      clearInterval(timer);
      clearTimeout(joining);
      ended = [];
      if (held !== null) blocker.stop(held);
      held = null;
    }
  };
};
