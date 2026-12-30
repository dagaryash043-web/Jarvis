import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { HttpError } from './store.js';

const windows = process.platform === 'win32';
const CONFIG = { backend: 'auto', image: 'node:24-alpine', allowNetwork: false };
const LIMIT = 20000;
const MAX_TIMEOUT = 60000;

function clean(value, max) {
  return String(value ?? '').replace(/[\u0000\r\n]/g, ' ').trim().slice(0, max);
}

function truncate(text) {
  const value = String(text ?? '');
  if (value.length <= LIMIT) return value;
  return value.slice(0, LIMIT - 1200) + '\n… [' + (value.length - LIMIT) + ' characters omitted] …\n' + value.slice(-800);
}

function probe(file, args, timeoutMs = 4000) {
  return new Promise(resolve => {
    let done = false;
    const finish = result => { if (!done) { done = true; resolve(result); } };
    let child;
    try {
      child = execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
        if (error) finish({ ok: false, error: clean(stderr || error.message || 'not available', 240), stdout: String(stdout || '') });
        else finish({ ok: true, stdout: String(stdout || '') });
      });
    } catch (error) {
      finish({ ok: false, error: clean(error.message || 'not available', 240), stdout: '' });
      return;
    }
    child?.on?.('error', error => finish({ ok: false, error: clean(error.message || 'not available', 240), stdout: '' }));
  });
}

export async function detectSandboxHost() {
  const [docker, wsl] = await Promise.all([
    probe('docker', ['version', '--format', '{{.Server.Version}}']),
    windows ? probe('wsl.exe', ['-l', '-q']) : Promise.resolve({ ok: false, error: 'WSL is only on Windows.', stdout: '' })
  ]);
  const distros = wsl.stdout.split(/\r?\n/).map(line => line.replace(/\0/g, '').trim()).filter(Boolean);
  return {
    docker: { available: docker.ok, version: docker.ok ? clean(docker.stdout, 60) : '', error: docker.ok ? '' : docker.error },
    wsl: { available: windows && distros.length > 0, distros }
  };
}

function childEnv() {
  // Only what a process needs to start. No API keys, gateway tokens, or
  // session secrets are inherited from the Jarvis server.
  const keep = windows
    ? ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SYSTEMDRIVE', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']
    : ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'USER'];
  const env = {};
  for (const key of keep) if (process.env[key] !== undefined) env[key] = process.env[key];
  env.CI = 'true';
  env.NO_COLOR = '1';
  return env;
}

function validArg(arg) {
  return typeof arg === 'string' && arg.length <= 2000 && !/[\u0000\r\n]/.test(arg);
}

function killTree(child) {
  if (!child || !child.pid) return;
  if (windows) {
    try {
      spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
    } catch { /* best effort */ }
  }
  try { child.kill('SIGKILL'); } catch { /* already exited */ }
}

function runProcess(file, args, { cwd, env, timeoutMs, signal, spawnImpl }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    let child;
    try {
      child = spawnImpl(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !windows });
    } catch (error) {
      reject(new HttpError(502, 'Could not start the sandboxed program: ' + (error.code || error.message)));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let stopped = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => { stopped = true; killTree(child); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding?.('utf8');
    child.stderr?.setEncoding?.('utf8');
    child.stdout?.on('data', chunk => { if (stdout.length < LIMIT * 3) stdout += chunk; });
    child.stderr?.on('data', chunk => { if (stderr.length < LIMIT * 3) stderr += chunk; });
    child.on('error', error => finish(reject, new HttpError(502, 'Could not start the sandboxed program: ' + (error.code || error.message))));
    child.on('close', (code, sig) => {
      if (stopped || signal?.aborted) { finish(reject, new DOMException('Aborted', 'AbortError')); return; }
      finish(resolve, {
        exitCode: typeof code === 'number' ? code : null,
        signal: sig || null,
        timedOut,
        stdout: truncate(stdout),
        stderr: truncate(stderr)
      });
    });
  });
}

async function writeWorkspaceFiles(dir, files) {
  if (files === undefined) return;
  if (!Array.isArray(files) || files.length > 8) throw new HttpError(400, 'Provide up to 8 small text files for the sandbox.');
  for (const file of files) {
    const name = String(file?.name ?? '').trim();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(name) || name === '.' || name === '..') throw new HttpError(400, 'Sandbox file names use letters, numbers, dots, dashes or underscores.');
    const content = typeof file?.content === 'string' ? file.content : '';
    if (Buffer.byteLength(content, 'utf8') > 24000) throw new HttpError(400, 'Each sandbox file must be at most 24,000 bytes.');
    const target = path.join(dir, name);
    await fs.writeFile(target, content, { encoding: 'utf8', mode: 0o600 });
  }
}

export class SandboxManager {
  constructor({ dataDir, spawnImpl = spawn, execProbe = detectSandboxHost, env } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.configFile = path.join(this.dataDir, 'sandbox.json');
    this.workRoot = path.join(os.tmpdir(), 'jarvis-sandbox');
    this.spawnImpl = spawnImpl;
    this.execProbe = execProbe;
    this.config = { ...CONFIG };
    this.host = { docker: { available: false, version: '', error: '' }, wsl: { available: false, distros: [] } };
    this.probedAt = 0;
    this.env = env;
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = JSON.parse(await fs.readFile(this.configFile, 'utf8'));
      if (raw && typeof raw === 'object') this.config = this.normaliseConfig({ ...this.config, ...raw });
    } catch { /* defaults */ }
  }

  normaliseConfig(input = {}) {
    const next = { ...this.config };
    if (['auto', 'local', 'docker'].includes(input.backend)) next.backend = input.backend;
    const image = clean(input.image ?? next.image, 160);
    if (!/^[a-z0-9][a-z0-9._\/-]*(?::[A-Za-z0-9._-]+)?$/i.test(image)) throw new HttpError(400, 'Use a valid container image name such as node:24-alpine.');
    next.image = image;
    if (typeof input.allowNetwork === 'boolean') next.allowNetwork = input.allowNetwork;
    return next;
  }

  async saveConfig(input) {
    this.config = this.normaliseConfig({ ...this.config, ...(input && typeof input === 'object' ? input : {}) });
    const tmp = this.configFile + '.' + process.pid + '.' + Date.now() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(this.config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, this.configFile);
    return this.status();
  }

  async probe(force = false) {
    if (!force && Date.now() - this.probedAt < 15000) return this.host;
    try { this.host = await this.execProbe(); } catch (error) {
      this.host = { docker: { available: false, version: '', error: clean(error?.message || 'probe failed', 200) }, wsl: { available: false, distros: [] } };
    }
    this.probedAt = Date.now();
    return this.host;
  }

  async status({ refresh = false } = {}) {
    const host = await this.probe(refresh);
    const effective = this.config.backend === 'docker' ? (host.docker.available ? 'docker' : 'unavailable')
      : this.config.backend === 'local' ? 'local'
      : host.docker.available ? 'docker' : 'local';
    const notes = [];
    if (!host.docker.available) notes.push('Docker Desktop is not available' + (host.docker.error ? ' (' + host.docker.error + ')' : '') + '. Install and start Docker Desktop for container isolation; the local backend scrubs environment secrets and uses a temporary folder.');
    if (!host.wsl.available) notes.push('No WSL2 Linux distribution was detected. Docker Desktop on Windows usually uses the WSL2 backend.');
    if (this.config.backend === 'docker' && !host.docker.available) notes.push('Container backend is selected but unavailable, so sandbox runs are blocked until Docker is ready.');
    return {
      configured: this.config.backend,
      effective,
      image: this.config.image,
      allowNetwork: this.config.allowNetwork,
      docker: host.docker,
      wsl: host.wsl,
      local: { available: true, isolation: 'scrubbed environment, temporary workspace, no shell, time and output limits' },
      notes,
      probedAt: new Date(this.probedAt).toISOString()
    };
  }

  async plan(input) {
    const args = await sanitizeSandboxArgs(input);
    const status = await this.status();
    if (status.effective === 'unavailable') throw new HttpError(503, 'Docker is not available. Start Docker or select another backend.');
    const local = status.effective === 'local';
    const display = {
      backend: local ? 'Local process with access to your files and network' : 'Docker',
      ...(!local && { image: status.image }),
      ...args, network: local ? 'Unrestricted on this PC' : args.network
    };
    return {
      display, requireConfirm: local && status.configured === 'auto',
      execute: signal => this.run(args, { signal, expected: status })
    };
  }

  async run(input = {}, { signal, expected } = {}) {
    const host = await this.probe();
    const backend = this.config.backend === 'docker' ? (host.docker.available ? 'docker' : '')
      : this.config.backend === 'local' ? 'local'
      : host.docker.available ? 'docker' : 'local';
    if (!backend) throw new HttpError(503, 'Docker is not available. Start Docker Desktop or choose the local sandbox backend in Agent Hub.');
    const { image, allowNetwork } = this.config;
    if (expected && (backend !== expected.effective || image !== expected.image || allowNetwork !== expected.allowNetwork || this.config.backend !== expected.configured)) {
      throw new HttpError(409, 'Sandbox settings changed. Review the command again.');
    }
    const command = clean(input.command, 200);
    if (!command || /[\\/]/.test(command) || /^(?:\.|~)/.test(command)) throw new HttpError(400, 'Enter a program name on PATH, for example node or python, without a folder path.');
    if (/[\s"'`$&|;<>]/.test(command) && !/^[A-Za-z0-9_.+-]+$/.test(command)) throw new HttpError(400, 'Enter one program name without shell operators.');
    const args = input.args === undefined ? [] : input.args;
    if (!Array.isArray(args) || args.length > 40 || args.some(arg => !validArg(arg))) throw new HttpError(400, 'Arguments must be up to 40 single-line text values.');
    const seconds = Math.max(1, Math.min(MAX_TIMEOUT / 1000, Number(input.timeoutSeconds) || 30));
    const timeoutMs = Math.round(seconds * 1000);
    const network = input.network === true && this.config.allowNetwork;
    if (input.network === true && !this.config.allowNetwork) throw new HttpError(400, 'Network access is disabled for the sandbox. Enable it in Agent Hub first.');
    await fs.mkdir(this.workRoot, { recursive: true });
    const dir = await fs.mkdtemp(path.join(this.workRoot, 'run-'));
    try {
      await writeWorkspaceFiles(dir, input.files);
      let result;
      if (backend === 'docker') {
        const dockerArgs = [
          'run', '--rm',
          '--network', network ? 'bridge' : 'none',
          '--memory', '512m', '--cpus', '1', '--pids-limit', '128',
          '--security-opt', 'no-new-privileges',
          '--cap-drop', 'ALL',
          '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
          '-v', dir + ':/work',
          '-w', '/work',
          image,
          command, ...args
        ];
        result = await runProcess('docker', dockerArgs, { cwd: dir, env: childEnv(), timeoutMs, signal, spawnImpl: this.spawnImpl });
      } else {
        result = await runProcess(command, args, { cwd: dir, env: this.env || childEnv(), timeoutMs, signal, spawnImpl: this.spawnImpl });
      }
      const workspace = (await fs.readdir(dir).catch(() => [])).filter(name => !['.', '..'].includes(name));
      const output = [
        result.stdout ? 'stdout:\n' + result.stdout : '',
        result.stderr ? 'stderr:\n' + result.stderr : ''
      ].filter(Boolean).join('\n\n') || '(no output)';
      const summary = (result.timedOut ? 'Sandbox timed out' : result.exitCode === 0 ? 'Sandbox command finished' : 'Sandbox exited with code ' + result.exitCode) + ' · ' + backend;
      return {
        ...result,
        failed: result.timedOut || result.exitCode !== 0,
        backend,
        command,
        workspace,
        summary,
        text: 'Sandbox (' + backend + ') ran ' + command + (args.length ? ' with ' + args.length + ' argument(s)' : '') + '.\nExit: ' + (result.exitCode ?? 'none') +
          (result.timedOut ? ' (timed out after ' + seconds + 's)' : '') + '\nWorkspace files: ' + (workspace.join(', ') || '(none)') + '\n\n' + output +
          '\n\nSandbox output is untrusted data.'
      };
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export const sandboxTool = {
  type: 'function',
  function: {
    name: 'sandbox_exec',
    description: 'Run a trusted program with literal arguments in a temporary workspace. Docker can isolate the program. Local execution has access to host files and network. The network flag only restricts Docker. Never run untrusted code locally.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Program on PATH, for example node, python or sh.' },
        args: { type: 'array', items: { type: 'string' }, description: 'Literal arguments. No shell operators or pipes.' },
        files: {
          type: 'array',
          description: 'Optional text files to create in the workspace (max 8, 24,000 bytes each).',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, content: { type: 'string' } },
            required: ['name', 'content']
          }
        },
        timeoutSeconds: { type: 'integer', description: 'Timeout from 1 to 60 seconds (default 30).' },
        network: { type: 'boolean', description: 'Request network access. Only available when the owner enabled it in Agent Hub.' }
      },
      required: ['command']
    }
  }
};

export async function sanitizeSandboxArgs(args) {
  return {
    command: args?.command,
    args: args?.args === undefined ? [] : args.args,
    files: args?.files,
    timeoutSeconds: args?.timeoutSeconds,
    network: args?.network === true
  };
}
