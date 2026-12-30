import { randomUUID } from 'node:crypto';
import { HttpError } from './store.js';
import { serverName } from './upstream/errors.js';
import { PAUSE_COST, PAUSE_REQUESTS, targetId } from './work-models.js';

// Questions about a whole task rather than one step: "Start this task with a
// cloud model?" and "Go on after 60 requests?". Only the chat stream that asks
// gets the ID, so the window or phone that started the task answers. "Don't ask
// again" is kept in memory only and never approves a step.
const WAIT = 600000, MAX_PENDING = 32, MAX_CHATS = 200;

export class TaskConsent {
  constructor({ wait = WAIT } = {}) {
    this.wait = wait;
    this.pending = new Map();
    this.chats = new Map();
  }

  // Resolves with { approved, remember }. No answer in time means no.
  ask(details, { signal, notify, withdraw }) {
    if (this.pending.size >= MAX_PENDING) throw new HttpError(429, 'Too many open questions. Answer or stop another task first.');
    signal?.throwIfAborted();
    return new Promise(resolve => {
      const id = randomUUID();
      const finish = (approved, remember = false) => {
        if (!this.pending.delete(id)) return false;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve({ approved, remember: approved && remember });
        return true;
      };
      const cancel = () => { if (finish(false)) withdraw?.(id); };
      const timer = setTimeout(cancel, this.wait);
      timer.unref?.();
      this.pending.set(id, finish);
      signal?.addEventListener('abort', cancel, { once: true });
      if (notify({ id, expiresIn: this.wait, ...details }) === false) finish(false);
    });
  }

  answer(id, approved, remember) {
    if (typeof approved !== 'boolean') throw new HttpError(400, 'Choose Start or Cancel.');
    return this.pending.get(id)?.(approved, remember === true) ? { approved } : { approved: false, expired: true };
  }

  // `scope` names the model, its provider, the folder and the permission
  // revision. Another one in the same chat ends what was remembered. `files`
  // names saved documents that this model has not been given before.
  allows(chat, scope, files = '') {
    const known = this.chats.get(chat);
    if (known && known.scope !== scope) this.chats.delete(chat);
    return known?.scope === scope && (!files || known.files.has(files));
  }

  remember(chat, scope, files = '') {
    if (!this.allows(chat, scope)) this.chats.set(chat, { scope, files: new Set() });
    if (files) this.chats.get(chat).files.add(files);
    if (this.chats.size > MAX_CHATS) this.chats.delete(this.chats.keys().next().value);
  }

  forget(chat) { this.chats.delete(chat); }

  // What the page shows. Texts are written there, so nothing here can name a key.
  facts(target) {
    return { model: target.label || target.model, provider: serverName(target.baseUrl), local: !!target.local, plan: !!target.plan,
      requests: PAUSE_REQUESTS, ...(target.price && !target.plan && !target.local && { cost: PAUSE_COST }) };
  }

  // Before anything of a task goes to a provider. `files` are documents this
  // chat kept for another model or for this PC only.
  async start({ chat, target, command, folder, files = [], revision, signal, send }) {
    const scope = JSON.stringify([targetId(target), folder?.id ?? null, revision]);
    const kept = files.length ? JSON.stringify(files.map(file => [file.name, file.text?.length])) : '';
    if (this.allows(chat, scope, kept)) return true;
    const { approved, remember } = await this.ask({ kind: 'start', command, ...this.facts(target), folder: folder?.name || '', files: files.map(file => file.name) },
      { signal, notify: question => send({ type: 'question', question }), withdraw: id => send({ type: 'withdraw-question', id }) });
    if (remember) this.remember(chat, scope, kept);
    return approved;
  }

  async goOn({ target, spent, signal, send }) {
    const { approved } = await this.ask({ kind: 'limit', ...this.facts(target), spent },
      { signal, notify: question => send({ type: 'question', question }), withdraw: id => send({ type: 'withdraw-question', id }) });
    return approved;
  }
}
