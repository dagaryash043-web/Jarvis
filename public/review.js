import { el, button } from './ui.js';
import { readStream } from './chat.js';

// The window behind /diff and /review. The server reads the changes in the
// connected folder. Nothing is saved: findings live until the page reloads.

const LEVELS = ['serious', 'normal', 'small'];
const FOLD = 3, OPEN_LINES = 400;
const plural = (count, name) => count.toLocaleString() + ' ' + name + (count === 1 ? '' : 's');

export function createReview(ui) {
  const { state, els, showToast, openDialog, closeDialog } = ui;
  const title = el('h2', { id: 'review-title', text: 'Changes' });
  const body = el('div', { className: 'dialog-body review-body' });
  const dialog = el('dialog', { id: 'review-dialog', className: 'dialog review-dialog', attrs: { 'aria-labelledby': 'review-title' } }, [
    el('div', { className: 'dialog-head' }, [title, button('close-review', { className: 'icon-button', label: '×', ariaLabel: 'Close', title: 'Close (Esc)' })]), body]);
  document.body.append(dialog);
  let view = null, lastReview = null;
  dialog.addEventListener('close', () => { if (!dialog.open) stopReview(); });

  const modelKey = () => {
    const { activeModel, baseUrl, model } = state.settings;
    return JSON.stringify(activeModel.type === 'local' ? [activeModel, baseUrl, model] : activeModel);
  };

  // ---- Changed lines ----

  function line(sign, number, text) {
    return el('div', { className: 'diff-line' + (sign === '+' ? ' is-added' : sign === '-' ? ' is-removed' : '') }, [
      el('span', { className: 'diff-number', text: String(number) }),
      el('span', { className: 'diff-sign', text: sign === '-' ? '−' : sign }), el('span', { className: 'diff-text', text })]);
  }

  // Unchanged lines stay next to a change. Longer runs can be opened.
  function unchanged(rows, first, last) {
    const top = first ? 0 : FOLD, end = last ? 0 : FOLD, hidden = rows.length - top - end;
    if (hidden <= FOLD) return rows.map(row => line(...row));
    return [...rows.slice(0, top).map(row => line(...row)),
      el('details', { className: 'diff-fold' }, [el('summary', { text: plural(hidden, 'unchanged line') }), ...rows.slice(top, top + hidden).map(row => line(...row))]),
      ...rows.slice(top + hidden).map(row => line(...row))];
  }

  function lines(file) {
    const nodes = [];
    let next = 1;
    for (const [index, hunk] of file.hunks.entries()) {
      let before = hunk.old, after = hunk.new, run = [], started = false;
      const gap = file.kind === 'new' || file.kind === 'deleted' ? 0 : after - next;
      if (gap > 0) nodes.push(el('p', { className: 'diff-gap', text: plural(gap, 'unchanged line') + (index ? ' between these parts' : ' before this part') }));
      for (const raw of hunk.lines) {
        const sign = raw[0], text = raw.slice(1);
        if (sign === ' ') run.push([sign, after, text]);
        else {
          if (run.length) nodes.push(...unchanged(run, !started, false));
          run = [];
          started = true;
          nodes.push(line(sign, sign === '-' ? before : after, text));
        }
        if (sign !== '+') before++;
        if (sign !== '-') after++;
      }
      if (run.length) nodes.push(...unchanged(run, false, true));
      next = after;
    }
    if (file.note) nodes.push(el('p', { className: 'diff-gap', text: file.note }));
    if (file.cut) nodes.push(el('p', { className: 'diff-gap', text: plural(file.cut, 'more line') + ' of this file did not fit here.' }));
    return nodes;
  }

  function fileCard(file, open) {
    const box = el('div', { className: 'diff-lines' });
    const card = el('details', { className: 'diff-file' }, [el('summary', {}, [
      el('span', { className: 'diff-path', text: file.from && file.from !== file.path ? file.from + ' → ' + file.path : file.path }),
      el('span', { className: 'diff-counts' }, [
        el('span', { className: 'is-added', text: '+' + file.added, attrs: { 'aria-label': plural(file.added, 'line') + ' added' } }),
        el('span', { className: 'is-removed', text: '−' + file.removed, attrs: { 'aria-label': plural(file.removed, 'line') + ' removed' } })]),
      el('span', { className: 'diff-state', text: file.kind === 'deleted' ? 'Deleted · ' + file.state : file.state })]), box]);
    // Build the lines only when they are looked at. Changes can be long.
    const fill = () => { if (card.open && !box.childNodes.length) box.append(...lines(file)); };
    card.addEventListener('toggle', fill);
    card.open = open;
    fill();
    return card;
  }

  function showChanges(target, changes) {
    const { files, closed, closedCount, label, added, removed, focus } = changes;
    target.changes = changes;
    if (target.kind === 'review') lastReview = target;
    target.about.textContent = [label, focus && 'Focus: ' + focus].filter(Boolean).join(' · ').replace(/([^.])$/, '$1.');
    let room = target.kind === 'diff' ? OPEN_LINES : 0;
    const cards = files.map(file => {
      const size = file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0), open = room > 0 && size <= room;
      room -= open ? size : 0;
      return fileCard(file, open);
    });
    const counts = plural(files.length, 'changed file') + ', ' + plural(added, 'line') + ' added, ' + removed.toLocaleString() + ' removed';
    target.files.replaceChildren(...(target.kind === 'review' && files.length ? [el('h3', { text: counts })] : []), ...cards);
    if (closedCount) target.files.append(el('details', { className: 'diff-closed' }, [
      el('summary', { text: plural(closedCount, 'changed file') + ' not opened' + (target.kind === 'review' ? ' and not reviewed' : '') }),
      el('ul', {}, [...closed.map(({ path, reason }) => el('li', {}, [el('strong', { text: path }), ' ' + reason])),
        closedCount > closed.length && el('li', { text: 'And ' + (closedCount - closed.length).toLocaleString() + ' more.' })])]));
    if (!files.length) say(target, closedCount ? 'There are no changes in files that can be opened here.' : target.kind === 'review' ? 'There are no changes to review.' : 'There are no changes.');
    else if (target.kind === 'diff') say(target, counts + '.');
  }

  // ---- Findings ----

  const say = (target, text, tone = '') => {
    target.status.textContent = text;
    target.status.classList.toggle('is-error', tone === 'error');
  };
  const order = ({ severity, file, line: at }) => [LEVELS.indexOf(severity), file, at];
  const comesFirst = (a, b) => {
    const [left, right] = [order(a), order(b)], i = left.findIndex((value, n) => value !== right[n]);
    return i >= 0 && left[i] < right[i];
  };

  function addFinding(target, finding) {
    const { severity, file, line: at, problem, fix, code } = finding, place = file + ':' + at;
    const item = el('li', { className: 'finding is-' + severity }, [
      el('p', { className: 'finding-head' }, [el('strong', { className: 'finding-level', text: severity[0].toUpperCase() + severity.slice(1) }), el('span', { className: 'finding-place', text: place })]),
      code && el('p', { className: 'finding-code', text: code }), el('p', { text: problem }), fix && el('p', { className: 'finding-fix', text: 'How to fix: ' + fix }),
      el('div', { className: 'finding-actions' }, [
        button('fix-finding', { className: 'secondary-button', label: 'Fix this', ariaLabel: 'Fix this: ' + place }),
        button('dismiss-finding', { className: 'secondary-button', label: 'Dismiss', ariaLabel: 'Dismiss: ' + place })])]);
    const next = [...target.list.children].find(node => comesFirst(finding, target.findings.get(node)));
    target.findings.set(item, finding);
    target.list.insertBefore(item, next || null);
  }

  function fixFinding(target) {
    const finding = lastReview?.findings.get(target.closest('.finding'));
    if (!finding) return;
    // The finding quotes the folder, so it stays with the model that read it.
    if (lastReview.model !== modelKey()) return showToast('These findings came from ' + lastReview.modelName + '. Select that model again, or run /review with this one.', 'error');
    if (state.codeFolder?.previewScope !== lastReview.scope) return showToast('Connect the reviewed folder again with /folder first.', 'error');
    const prompt = state.screen === 'assistants' ? els.assistantPrompt : els.prompt;
    if (prompt.value.trim() && prompt.value !== lastReview.request) return showToast('The message box has unsent text. Send or clear it first.', 'error');
    prompt.value = lastReview.request = '/work Fix this mistake in ' + finding.file + ' at line ' + finding.line + '. Mistake: ' + finding.problem +
      (finding.fix ? ' Suggested fix: ' + finding.fix : '') + ' Read the code first and change only what this needs.';
    closeDialog('review-dialog');
    ui.updateSendButton();
    ui.autoGrowPrompt(prompt);
    prompt.focus();
    showToast('The task is in the message box. Type /review last later to see the findings again.');
  }

  function dismissFinding(target) {
    const item = target.closest('.finding'), next = item.nextElementSibling || item.previousElementSibling;
    item.remove();
    if (next) return next.querySelector('[data-action="dismiss-finding"]').focus();
    if (!lastReview.controller) say(lastReview, 'No findings are left.');
    lastReview.status.focus();
  }

  // ---- Runs ----

  function stopReview() {
    view?.controller?.abort();
  }

  function show(next) {
    if (view !== next) stopReview();
    view = next;
    title.textContent = next.kind === 'review' ? 'Review' : 'Changes';
    body.replaceChildren(next.node);
    openDialog('review-dialog');
  }

  function finish(target, { parts = 0, failed = 0 }) {
    if (target.kind !== 'review' || !target.changes?.files.length) return;
    const found = target.findings.size, cut = target.changes.files.some(file => file.cut);
    const rest = [failed && failed + ' of ' + plural(parts, 'part') + ' could not be checked, because the model gave no usable answer. Run /review again or choose another model.',
      cut && 'Very long changes were checked only in part.'].filter(Boolean).join(' ');
    if (parts && failed === parts) return say(target, target.modelName + ' gave no usable answer. Run /review again or choose another model.', 'error');
    say(target, [found ? plural(found, 'finding') + ' from ' + target.modelName + '. Check each one, because a model can be wrong.' :
      parts ? target.modelName + ' found no mistakes in ' + (rest ? 'the parts it checked.' : 'these changes.') : 'There are no changed lines to review.', rest].filter(Boolean).join(' '));
  }

  async function run(target, argument, assistant) {
    const { activeModel, baseUrl, model } = state.settings, { signal } = target.controller;
    const chat = assistant ? state.currentAssistantChat : state.currentChat;
    try {
      await readStream('/api/project-changes', { kind: target.kind, argument, folderId: state.codeFolder.id, chatId: chat?.id, assistant,
        expectedModel: { ...activeModel, ...(activeModel.type === 'local' && { baseUrl, model }) } }, ui.museKey(), signal, event => {
        if (event.type === 'approval') {
          event.approval.target = { id: chat?.id, assistant };
          ui.reviewStep(event.approval, signal).catch(error => { showToast(error.message, 'error'); target.controller?.abort(); });
        } else if (event.type === 'changes') showChanges(target, event.changes);
        else if (event.type === 'progress') {
          say(target, event.text);
          if (event.part) { target.progress.max = event.parts; target.progress.value = event.part - 1; }
        } else if (event.type === 'finding') addFinding(target, event.finding);
        else if (event.type === 'error') throw new Error(event.error);
        else if (event.type === 'done') finish(target, event);
      });
    } catch (error) {
      const kept = target.findings.size ? ' The findings so far stay below.' : '';
      say(target, signal.aborted ? 'Stopped.' + kept : error.message + kept, signal.aborted ? '' : 'error');
    } finally {
      const focused = target.stop.contains(document.activeElement);
      target.controller = null;
      target.stop.hidden = target.progress.hidden = true;
      target.again.hidden = target.kind !== 'diff' || !target.changes?.files.length;
      if (focused) target.status.focus();
    }
  }

  function openReview(kind, argument, assistant) {
    argument = argument.replace(/\s+/g, ' ').trim();
    if (kind === 'review' && argument.toLowerCase() === 'last') {
      if (!lastReview) throw new Error('There are no findings yet. Run /review first.');
      return show(lastReview);
    }
    if (!state.codeFolder) throw new Error('Choose a code folder with /folder first.');
    const reviewing = kind === 'review';
    const next = { kind, argument, assistant, controller: new AbortController(), findings: new Map(), scope: state.codeFolder.previewScope,
      model: modelKey(), modelName: ui.modelLabel(),
      about: el('p', { className: 'dialog-note', text: reviewing ? 'Looking for mistakes with ' + ui.modelLabel() + '. It has no tools and changes no files.' : '' }),
      status: el('p', { className: 'review-status', text: 'Reading the changes…', attrs: { role: 'status', tabindex: '-1' } }),
      progress: el('progress', { attrs: { max: 1, value: 0, 'aria-label': 'Review progress' } }),
      stop: button('stop-review', { className: 'secondary-button', label: 'Stop' }),
      again: button('review-changes', { className: 'secondary-button', label: 'Review these changes' }),
      list: el('ol', { className: 'finding-list', attrs: { 'aria-label': 'Findings' } }), files: el('div', { className: 'diff-files' }) };
    next.progress.hidden = !reviewing;
    next.again.hidden = true;
    next.node = el('div', {}, [next.about, el('div', { className: 'review-bar' }, [next.status, next.stop, next.again]), next.progress, next.list, next.files]);
    show(next);
    void run(next, argument, assistant);
  }

  return { openReview, stopReview, fixFinding, dismissFinding, reviewChanges: () => openReview('review', view.argument, view.assistant) };
}
