import { randomBytes } from 'node:crypto';
import { HttpError } from './store.js';

// Paired chats can request only these lookups. Nothing here writes a file,
// controls the desktop, starts a program or reads saved memories and skills.
export const GATEWAY_TOOLS = {
  web_search: 'search the web',
  fetch_page: 'read a web page',
  list_files: 'list your workspace files',
  read_file: 'read a workspace file',
  calculate: 'do a calculation',
  convert_time: 'check time zones'
};

// Email stays text-only. A sender address can be forged, and the mailbox is
// not checked for an answer while an earlier message is being handled.
export const TOOL_PLATFORMS = ['telegram', 'discord', 'slack', 'signal'];

// A second, separate choice. Still nothing that changes an existing file,
// controls the desktop or starts a program.
export const GATEWAY_WRITE_TOOLS = {
  create_file: 'create a new workspace file',
  create_schedule: 'create a schedule',
  list_schedules: 'list your schedules'
};
export const sendFileTool = { type: 'function', function: { name: 'send_file', description: 'Send one existing workspace file to this chat. Use only when the sender asks for the file.',
  parameters: { type: 'object', properties: { name: { type: 'string', description: 'Exact workspace file name.' } }, required: ['name'] } } };
const labels = { ...GATEWAY_TOOLS, ...GATEWAY_WRITE_TOOLS, send_file: 'send you a workspace file' };

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_REVIEW = 1000, MAX_WRITE_REVIEW = 3000;

export const approvalCode = () => Array.from(randomBytes(6), byte => ALPHABET[byte % ALPHABET.length]).join('');

// Hidden and direction-changing characters could make the text on the phone
// look different from the input that runs. Clean the input itself, once.
function visible(value, multiline = false) {
  if (typeof value === 'string') {
    return value.replace(multiline ? /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]+/g : /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
      .replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu, '').trim();
  }
  if (Array.isArray(value)) return value.map(item => visible(item));
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  throw new HttpError(400, 'Use plain text or numbers for this step.');
}

// Returns the exact inputs to show and then run. Nothing is shortened for
// display, so an input too long to review in a chat is refused instead.
export function reviewInputs(name, raw, definition) {
  if (!Object.hasOwn(labels, name)) throw new HttpError(403, 'That tool is not available from a messaging app.');
  const known = Object.keys(definition?.function?.parameters?.properties || {});
  const args = Object.fromEntries(Object.entries(raw && typeof raw === 'object' ? raw : {})
    .filter(([key, value]) => known.includes(key) && value !== null && value !== undefined && value !== '')
    .map(([key, value]) => [key, visible(value, name === 'create_file' && key === 'content')]));
  if (name === 'fetch_page') {
    let url;
    try { url = new URL(args.url); } catch { throw new HttpError(400, 'Use a full http:// or https:// address.'); }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new HttpError(400, 'Use a public web address without credentials.');
    args.url = url.href.replaceAll('`', '%60');
  }
  if (JSON.stringify(args).length > (Object.hasOwn(GATEWAY_WRITE_TOOLS, name) ? MAX_WRITE_REVIEW : MAX_REVIEW)) throw new HttpError(400, 'These inputs are too long to review in a chat. Use a shorter request.');
  return args;
}

// Show inputs as literal text. Slack and Discord would otherwise let a label
// hide the real address of a link or notify a whole channel.
function literal(platform, value) {
  const text = Array.isArray(value) ? value.join(', ') : String(value);
  if (platform === 'slack') return '`' + text.replaceAll('`', "'").replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '`';
  if (platform === 'discord') return '`' + text.replaceAll('`', "'") + '`';
  return text;
}

export function approvalMessage(platform, { name, args, code, seconds }) {
  // Every line of a new file is quoted, so its text cannot pose as Jarvis.
  const inputs = Object.entries(args).map(([key, value]) => key.replaceAll('_', ' ') + ': ' + (String(value).includes('\n')
    ? '\n' + String(value).split('\n').map(line => '| ' + (line ? literal(platform, line) : '')).join('\n') : literal(platform, value)));
  const minutes = Math.max(1, Math.round(seconds / 60));
  return ['Jarvis wants to ' + labels[name] + '.', ...inputs, '',
    'Reply "allow ' + code + '" to run this once, or "deny". It expires in ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.')].join('\n');
}

// Slack keeps messages that start with a slash, so the slash is optional.
export function approvalReply(text) {
  const match = String(text || '').trim().match(/^\/?(?:(allow)\s+([a-z0-9]{6})|(deny))[.!]?$/i);
  if (!match) return null;
  return match[1] ? { allow: true, code: match[2].toUpperCase() } : { allow: false };
}

// Time spent waiting for the owner does not count against the reply.
export function replyBudget(ms) {
  const controller = new AbortController();
  let left = ms, started = 0, timer, stopped = false;
  const resume = () => {
    if (stopped) return;
    started = Date.now();
    timer = setTimeout(() => controller.abort(new DOMException('The reply took too long.', 'TimeoutError')), Math.max(0, left));
    timer.unref?.();
  };
  const stop = () => { stopped = true; clearTimeout(timer); };
  resume();
  return {
    signal: controller.signal, stop,
    async paused(run) {
      clearTimeout(timer);
      left -= Date.now() - started;
      try { return await run(); } finally { resume(); }
    }
  };
}
