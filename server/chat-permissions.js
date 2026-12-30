import { randomUUID } from 'node:crypto';

// "Allow for this chat": the owner lets one harmless tool run in one chat
// without another question. Only the question goes away. Tool switches, folder
// checks and Stop work as before. Nothing here is ever written to disk.

// Fixed on purpose. A tool belongs here only if it changes nothing, starts
// nothing, signs in nowhere and sends nothing in the owner's name.
export const READ_TOOLS = new Set([
  'web_search', 'fetch_page', 'calculate', 'convert_time',
  'list_files', 'read_file', 'project_list', 'project_search', 'project_read',
  'list_skills', 'load_skill'
]);
// Edits in the connected folder can be undone. They are a choice of their own.
export const EDIT_TOOL = 'project_patch';
// Search words and addresses leave this PC. A long one could carry text out of
// the chat, so it always gets its own question.
const LEAVES_PC = new Set(['web_search', 'fetch_page']);
const MAX_SENT = 300;
// What fits on a phone without hiding anything.
const MAX_ON_PHONE = 1000;
const MAX_GRANTS = 200;

export class ChatPermissions {
  // revision() changes with the model and the permission mode, folder() is the
  // ID of the connected folder or null.
  constructor({ revision = () => 0, folder = () => null } = {}) {
    Object.assign(this, { revision, folder });
    this.grants = [];
  }

  // 'read', 'edit' or null for a step that must always ask.
  kind(name, args) {
    if (name === EDIT_TOOL) return 'edit';
    if (!READ_TOOLS.has(name)) return null;
    return LEAVES_PC.has(name) && JSON.stringify(args).length > MAX_SENT ? null : 'read';
  }

  // What the dialog may offer. A phone can only allow what it shows in full.
  offer(name, args, scope) {
    const kind = scope?.chat ? this.kind(name, args) : null;
    if (!kind || kind === 'edit' && !scope.folder) return null;
    if (scope.remote && JSON.stringify(args).length > MAX_ON_PHONE) return null;
    // The answer can take minutes. Keep what was true when it was asked.
    return { kind, name, scope, revision: this.revision() };
  }

  prune() {
    const revision = this.revision(), folder = this.folder();
    this.grants = this.grants.filter(item => item.revision === revision && (!item.folder || item.folder === folder));
  }

  allows(name, args, scope) {
    this.prune();
    if (!scope?.chat || !this.kind(name, args)) return false;
    // Another model or folder in the same chat ends its permissions for good.
    this.grants = this.grants.filter(item => item.chat !== scope.chat || item.model === scope.model && item.folder === scope.folder);
    return this.grants.some(item => item.chat === scope.chat && item.tool === name);
  }

  grant({ kind, name, scope, revision }) {
    this.grants = this.grants.filter(item => item.chat !== scope.chat || item.tool !== name);
    this.grants.push({ id: randomUUID(), tool: name, kind, revision, chat: scope.chat, model: scope.model, folder: scope.folder,
      labels: { chat: scope.labels?.chat || 'Chat', model: scope.labels?.model || '', folder: scope.labels?.folder || null }, at: new Date().toISOString() });
    if (this.grants.length > MAX_GRANTS) this.grants.shift();
    this.prune();
  }

  // Names only. Chat, model and folder IDs stay on the server.
  list() {
    this.prune();
    return this.grants.map(({ id, tool, kind, labels, at }) => ({ id, tool, kind, ...labels, at })).reverse();
  }

  revoke(id) {
    const before = this.grants.length;
    this.grants = this.grants.filter(item => item.id !== id);
    return this.grants.length < before;
  }

  forget(chat) { this.grants = this.grants.filter(item => item.chat !== chat); }
  clear() { this.grants = []; }
}
