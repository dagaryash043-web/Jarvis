import { randomUUID } from 'node:crypto';
import { HttpError } from './store.js';
import { buildToolDefinitions } from './tools.js';

// How long a step waits for the owner. Window lists end after three minutes,
// so desktop steps keep the short time.
const WAIT = 600000;
export const SHORT_WAIT = 120000;

// Approvals are one-use capabilities for a specific server-side operation.
// Only the originating stream (or direct command response) receives its ID.
export function createApprovals(store, ttl = WAIT, museSession = () => null, extendPolicy = null, chats = null) {
  const pending = new Map();
  let grant = null;

  // Only new requests from the window that opted in get the in-memory key.
  // Never put it in settings, saved messages, approval events or model input.
  async function enableMuse(id) {
    const current = await store.getRawSettings();
    const session = museSession(id);
    if (!session || current.activeModel?.type !== 'gguf' || current.activeModel.id !== id) {
      throw new HttpError(409, 'Select Muse Glimmer and wait for it to finish loading.');
    }
    const settings = await store.updateSettings({ toolPolicy: 'ask' });
    if (settings.activeModel.type !== 'gguf' || settings.activeModel.id !== id ||
        settings.toolPolicy !== 'ask' || museSession(id) !== session) {
      throw new HttpError(409, 'The model or permissions changed. Try again.');
    }
    grant = { id, session, key: randomUUID(), scope:Symbol(), revision: store.permissionRevision };
    return { settings, key: grant.key };
  }

  function activeMuse(key, id) {
    return Boolean(key && grant && key === grant.key && id === grant.id &&
      grant.revision === store.permissionRevision && museSession(id) === grant.session);
  }

  async function policy(key) {
    const [settings, enabled] = await Promise.all([store.getRawSettings(), store.getEnabledToolMap()]);
    const mode = settings.toolPolicy;
    let result;
    if (mode === 'ask' && settings.activeModel?.type === 'gguf' && activeMuse(key, settings.activeModel.id)) {
      result = { mode: 'auto', enabled };
    } else if (mode === 'off') result = { mode, enabled: {} };
    else if (mode === 'web') result = { mode, enabled: { 'web-search': enabled['web-search'] } };
    else result = { mode: 'ask', enabled };
    // Agent Hub tools (MCP servers, skills, memory) may extend the enabled
    // map with dynamic schemas without storing them in tools-state.json.
    if (typeof extendPolicy === 'function') await extendPolicy(result);
    return result;
  }

  async function check(name, key) {
    const current = await policy(key);
    if (!buildToolDefinitions(current.enabled).some(def => def.function.name === name)) {
      throw new HttpError(403, 'This tool is blocked. Check Plugins and permissions in the message box.');
    }
    return current;
  }

  function issue({ offer, wait = ttl, ...details }, finish, signal) {
    if (pending.size >= 32) throw new HttpError(429, 'Too many pending steps.');
    signal?.throwIfAborted();
    const id = randomUUID();
    const lifetime = Math.min(ttl, wait, details.name.startsWith('computer_') ? SHORT_WAIT : ttl);
    const expiresAt = Date.now() + lifetime;
    const cancel = () => decide(false);
    const timer = setTimeout(cancel, lifetime);
    timer.unref();
    function decide(allowed, remember) {
      if (!pending.delete(id)) return { approved: false };
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      const approved = allowed && Date.now() < expiresAt && !signal?.aborted;
      if (approved && remember) chats.grant(offer);
      return finish(approved) ?? { approved };
    }
    pending.set(id, Object.assign(decide, { offer }));
    signal?.addEventListener('abort', cancel, { once: true });
    // A phone's clock can be wrong, so say how much time is left as well.
    return { id, expiresAt, expiresIn: lifetime, ...details, ...(offer && { remember: offer.kind, ...(offer.scope.remote && { showAll: true }) }) };
  }

  async function direct(name, args, execute, key, requireConfirm = false) {
    const { mode } = await check(name, key);
    if (!requireConfirm && (mode === 'web' || mode === 'auto')) return execute();
    const approval = issue({ name, args }, async approved => {
      if (!approved) return { approved: false };
      await check(name);
      return { approved: true, result: await execute() };
    });
    return { approval };
  }

  // permit names the chat, model and folder of a step the owner may allow for
  // the whole chat. Leave it out and the step always asks.
  async function modelStep({ name, args, signal, notify, context, museKey, requireConfirm, permit, wait }, execute) {
    const current = await check(name, museKey);
    signal.throwIfAborted();
    const permitted = () => !requireConfirm && !!permit && !!chats?.allows(name, args, permit);
    const known = current.mode === 'ask' && permitted();
    if (current.mode === 'ask' && !known || requireConfirm) {
      const { promise, resolve } = Promise.withResolvers();
      const offer = requireConfirm ? null : chats?.offer(name, args, permit);
      const details = issue({ name, args, context, offer, wait }, resolve, signal);
      if (!notify(details)) pending.get(details.id)?.(false);
      if (!await promise) return { skipped: true, text: 'Permission denied. Do not retry this step.', summary: 'Step denied' };
    }
    const latest = await check(name, museKey);
    signal.throwIfAborted();
    if (current.mode !== 'ask' && latest.mode !== current.mode || known && !permitted()) {
      return { skipped: true, text: 'Permissions changed. Step skipped.', summary: 'Step skipped' };
    }
    return execute(latest.enabled);
  }

  // An answer for the whole chat needs an offer. A refused one leaves the step
  // waiting for a normal answer.
  function decide(id, approved, { remember = false, remote = false } = {}) {
    if (typeof approved !== 'boolean') throw new HttpError(400, 'Choose allow or deny.');
    const finish = pending.get(id);
    if (!finish) return { approved: false, expired: true };
    if (remember && (!approved || !finish.offer)) throw new HttpError(400, 'This step can only be allowed once.');
    if (remember && remote && !finish.offer.scope.remote) throw new HttpError(403, 'Allow this step for the chat on the device that asked for it.');
    return finish(approved, remember === true);
  }

  // Folder trust compares an opaque identity. The window key must never
  // appear in a command, an event, an approval description, or the folder.
  const museScope=(key,id)=>activeMuse(key,id)?grant.scope:null;
  return { direct, modelStep, decide, policy, enableMuse, activeMuse, museScope };
}
