import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { HttpError } from './store.js';

// Runs the owner's own, unchanged Claude Code for text answers. Claude Code
// keeps its sign-in to itself: Jarvis only asks it whether it is signed in and
// never opens its files. It starts in an empty folder of Jarvis, without tools,
// MCP servers, hooks, skills or project settings.
const failure = (message, status = 502) => new HttpError(status, message);
export const SIGN_IN_COMMAND = 'claude auth login';

export function findClaude(env = process.env, platform = process.platform) {
  const windows = platform === 'win32', name = windows ? 'claude.exe' : 'claude', home = env.USERPROFILE || env.HOME || os.homedir();
  const files = [env.JARVIS_CLAUDE_BIN, path.join(home, '.local', 'bin', name)];
  if (windows && env.APPDATA) files.push(path.join(env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', name));
  for (const dir of (env.PATH || env.Path || '').split(path.delimiter)) if (path.isAbsolute(dir)) files.push(path.join(dir, name));
  return files.find(file => file && path.isAbsolute(file) && existsSync(file)) || null;
}

// Jarvis itself may have been started from inside Claude Code.
function environment() {
  const env = { ...process.env };
  for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SIMPLE']) delete env[key];
  return env;
}
const launch = (command, args, options) => spawn(command, args, { windowsHide: true, shell: false, env: environment(), ...options });

export class ClaudeProgram {
  constructor({ dataDir, find = findClaude, run = launch, now = Date.now, timeoutMs = 10 * 60000 }) {
    Object.assign(this, { folder: path.join(dataDir, 'claude-code'), find, run, now, timeoutMs, known: null });
  }

  get installed() { return !!this.find(); }

  async emptyFolder() {
    await fs.mkdir(this.folder, { recursive: true });
    if ((await fs.readdir(this.folder)).length) throw failure('The folder ' + this.folder + ' must be empty. Move its files away and try again.', 409);
    return this.folder;
  }

  // { installed, signedIn, method }. Asking takes a moment, so keep the answer briefly.
  async status({ fresh = false } = {}) {
    const binary = this.find();
    if (!binary) return { installed: false, signedIn: false };
    if (!fresh && this.known && this.now() - this.known.at < 60000) return this.known.value;
    const cwd = await this.emptyFolder();
    const value = await new Promise(resolve => {
      let out = '', child;
      const done = result => { clearTimeout(timer); resolve({ installed: true, signedIn: false, ...result }); };
      const timer = setTimeout(() => { child?.kill(); done({ unknown: true }); }, 15000);
      try { child = this.run(binary, ['auth', 'status'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return done({ unknown: true }); }
      child.stdout.on('data', part => { if (out.length < 20000) out += part; });
      child.once('error', () => done({ unknown: true }));
      child.once('close', code => {
        let method = '';
        try { method = String(JSON.parse(out).authMethod || ''); } catch { /* an older version prints text */ }
        done({ signedIn: code === 0 && method !== 'none', method: /^[a-z_.]{1,40}$/.test(method) ? method : '' });
      });
    });
    this.known = { at: this.now(), value };
    return value;
  }

  async stream({ model, messages, signal, onDelta = () => {}, onUsage }) {
    const binary = this.find();
    if (!binary) throw failure('Claude Code was not found on this PC. Install it again, or connect Anthropic with an API key.', 409);
    if (!/^[\w.:@\[\]-]{1,120}$/.test(model) || model.startsWith('-')) throw failure('Choose another Claude model.', 400);
    signal?.throwIfAborted();
    const cwd = await this.emptyFolder(), system = messages.filter(item => item.role === 'system').map(plain).join('\n\n');
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-claude-')), file = path.join(temporary, 'instructions.txt');
    let child, timer;
    const stop = () => child?.kill();
    try {
      await fs.writeFile(file, system || 'You are a helpful assistant.', { mode: 0o600 });
      const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', model, '--safe-mode', '--setting-sources', 'user',
        '--tools', '', '--strict-mcp-config', '--disallowedTools', 'mcp__*', '--disable-slash-commands', '--no-chrome', '--no-session-persistence', '--system-prompt-file', file];
      return await new Promise((resolve, reject) => {
        let content = '', result = null, errors = '';
        child = this.run(binary, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
        timer = setTimeout(() => { stop(); reject(failure('Claude Code took too long. Try a shorter question.')); }, this.timeoutMs);
        signal?.addEventListener('abort', stop, { once: true });
        if (signal?.aborted) stop();
        child.once('error', () => reject(failure('Claude Code could not be started. Update it, or connect Anthropic with an API key.')));
        child.stdin.on('error', () => { /* it ended early, which is reported below */ });
        child.stderr.on('data', part => { if (errors.length < 4000) errors += part; });
        createInterface({ input: child.stdout }).on('line', line => {
          let event;
          try { event = JSON.parse(line); } catch { return; }
          if (event?.type === 'stream_event' && event.event?.delta?.type === 'text_delta' && typeof event.event.delta.text === 'string') {
            content += event.event.delta.text;
            onDelta(event.event.delta.text);
          } else if (event?.type === 'result') result = event;
        });
        child.once('close', () => {
          if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          if (!result) return reject(failure(/unknown option/i.test(errors) ? 'This version of Claude Code is too old. Run claude update in a terminal, then try again.' : 'Claude Code stopped without an answer. Run claude in a terminal to see why.'));
          if (result.is_error) {
            this.known = null;
            const text = String(result.result || '');
            return reject(failure(/log ?in|authenticat|credential|401/i.test(text) ? 'Claude Code is not signed in. Open a terminal, run ' + SIGN_IN_COMMAND + ', then try again.' :
              /limit|quota|429/i.test(text) ? 'Your Claude plan has reached its limit. Try again later or choose another model.' : 'Claude Code reported a problem. Try again, or run claude in a terminal to see more.'));
          }
          if (!content && typeof result.result === 'string' && result.result) { content = result.result; onDelta(content); }
          const used = result.usage || {}, cached = Number(used.cache_read_input_tokens) || 0;
          onUsage?.({ input: (Number(used.input_tokens) || 0) + cached + (Number(used.cache_creation_input_tokens) || 0), output: Number(used.output_tokens) || 0, cached });
          resolve(content);
        });
        child.stdin.end(transcript(messages));
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
  }
}

const plain = ({ content }) => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part?.type === 'text' ? part.text : '[A picture that cannot be shown here]').join('\n') : '';

// Print mode takes one prompt. Earlier messages go before the newest one.
export function transcript(messages) {
  const turns = messages.filter(item => ['user', 'assistant'].includes(item.role));
  const last = turns.at(-1), before = turns.slice(0, -1);
  if (!before.length) return last ? plain(last) : '';
  return 'Our conversation so far:\n\n' + before.map(item => (item.role === 'user' ? 'Me: ' : 'You: ') + plain(item)).join('\n\n') + '\n\nMy new message, which you should answer now:\n\n' + plain(last);
}
