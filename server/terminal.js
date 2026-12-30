import path from 'node:path';
import { HttpError } from './store.js';
import { runProgram } from './project-tests.js';
import { commandExcerpt } from './command-output.js';

// Shell command lines and long-running programs in the connected code folder.
// They run with the owner's account, like any terminal window.
const windows = process.platform === 'win32';
const MAX_JOBS = 6, JOB_MS = 12 * 60 * 60 * 1000;
const fail = message => new HttpError(400, message);
const hidden = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;

// Commands that are hard to undo or reach beyond the folder. This list helps
// the owner notice them. It is no protection against a hostile program.
const RISKS = [
  [/(?:^|[\s;|&({"'`])(?:rm|del|erase|rd|rmdir|ri|remove-item|unlink|shred|clear-content)(?=$|[\s;|&)}"'`])/i, 'It can delete files.'],
  [/(?:^|[\s;|&])format(?:\.com)?\s+[a-z]:|\b(?:diskpart|clear-disk|format-volume|mkfs\S*|bcdedit|vssadmin|cipher\s+\/w)\b|\bdd\s+if=/i, 'It can erase or change disks.'],
  [/\bgit\s+(?:push|clean|reset\s+--hard|checkout\s+(?:--|\.)|restore|branch\s+-D|rebase|filter-\w+)/i, 'It can discard or publish work in Git.'],
  [/\b(?:iex|invoke-expression|frombase64string)\b|(?:^|\s)-e(?:nc|c|ncodedcommand)\b|\|\s*(?:sh|bash|zsh|python\d?|node|powershell|pwsh|cmd)\b/i, 'It runs text as code.'],
  [/\b(?:irm|iwr|invoke-webrequest|invoke-restmethod|curl|wget|scp|sftp|ftp|ssh|rsync|start-bitstransfer)\b/i, 'It exchanges data with other computers.'],
  [/\b(?:npm|pnpm|yarn|cargo|gem|twine|dotnet\s+nuget)\s+(?:\S+\s+)*(?:publish|push|upload)\b/i, 'It can publish a package.'],
  [/\b(?:reg(?:\.exe)?\s+(?:add|delete|import)|set-itemproperty|new-itemproperty|remove-itemproperty|schtasks|sc(?:\.exe)?\s+(?:create|delete|config|stop)|set-service|stop-service|set-executionpolicy|icacls|takeown|chmod\s+-R|chown|netsh|net\s+(?:user|localgroup)|setx)\b/i, 'It can change settings of this PC.'],
  [/\b(?:shutdown|restart-computer|stop-computer|logoff|taskkill|stop-process|kill|killall|pkill)\b/i, 'It can end programs or shut down the PC.'],
  [/\b(?:sudo|doas|runas)\b/i, 'It asks for administrator rights.']
];
export const risksOf = command => RISKS.filter(([pattern]) => pattern.test(command)).map(([, reason]) => reason);

export function shellPlan(args) {
  const command = typeof args?.command === 'string' ? args.command.replace(/\r\n?/g, '\n').trim() : '';
  if (!command || command.length > 4000 || hidden.test(command)) throw fail('Enter a shell command of up to 4,000 characters without hidden characters.');
  const background = args.background === true;
  const waitFor = typeof args.wait_for === 'string' ? args.wait_for.trim() : '';
  if (waitFor.length > 200) throw fail('Wait for a shorter text.');
  const seconds = args.timeout_seconds === undefined ? 300 : Number(args.timeout_seconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 1800) throw fail('Choose a timeout from 1 to 1,800 seconds.');
  const risks = risksOf(command);
  let executable, argv;
  if (windows) {
    executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // An encoded script avoids a second round of quoting. The exit status is
    // the one of the last program, or 1 when the last command failed.
    const script = "$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n$OutputEncoding=[Console]::OutputEncoding\n$global:LASTEXITCODE=0\n" + command + "\n$jarvisOk=$?\nif($LASTEXITCODE){exit $LASTEXITCODE}\nif(-not $jarvisOk){exit 1}";
    argv = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  } else {
    executable = '/bin/sh';
    argv = ['-c', command];
  }
  const display = { command, shell: windows ? 'PowerShell' : 'sh', ...(background ? { runs: 'In the background until you stop it, disconnect the folder or quit Jarvis', ...(waitFor && { wait_for: waitFor }) } : { time_limit: seconds + ' seconds' }),
    ...(risks.length && { check_carefully: risks.join(' ') }) };
  return { command, executable, argv, background, waitFor, seconds, risks, display };
}

export class Jobs {
  constructor() { this.jobs = new Map(); this.next = 1; }

  list(folderId) { return [...this.jobs.values()].filter(job => !folderId || job.folderId === folderId).map(job => ({ id: job.id, command: job.command, state: job.state, startedAt: job.startedAt, exitCode: job.terminal?.exitCode ?? null })); }

  get(id, folderId) {
    const job = this.jobs.get(Number(id));
    if (!job || (folderId && job.folderId !== folderId)) throw new HttpError(404, 'That background program is not in the list.');
    return job;
  }

  async start(folder, plan, signal) {
    if ([...this.jobs.values()].filter(job => job.state === 'Running').length >= MAX_JOBS) throw fail('Stop a background program first. Up to ' + MAX_JOBS + ' can run at a time.');
    const controller = new AbortController(), changed = new EventTarget();
    const job = { id: this.next++, folderId: folder.id, command: plan.command, state: 'Running', startedAt: new Date().toISOString(), controller, terminal: null };
    this.jobs.set(job.id, job);
    job.done = runProgram(folder.root, plan.executable, plan.argv, plan.command, AbortSignal.any([controller.signal, folder.controller.signal]), terminal => { job.terminal = terminal; changed.dispatchEvent(new Event('output')); }, JOB_MS)
      .then(result => { job.terminal = result.artifact.terminal; job.state = result.failed ? 'Failed' : 'Finished'; }, () => { job.state = 'Stopped'; })
      .finally(() => {
        changed.dispatchEvent(new Event('output'));
        // Keep the last results without letting them pile up.
        for (const [id, old] of this.jobs) { if (this.jobs.size <= 20) break; if (old.state !== 'Running') this.jobs.delete(id); }
      });
    // Give it a moment, so an immediate failure is reported right away.
    const end = Date.now() + (plan.waitFor ? Math.min(plan.seconds, 120) * 1000 : 1500);
    let ready = !plan.waitFor;
    while (Date.now() < end && job.state === 'Running') {
      if (plan.waitFor && (job.terminal?.output || '').toLowerCase().includes(plan.waitFor.toLowerCase())) { ready = true; break; }
      await new Promise(resolve => {
        const timer = setTimeout(finish, Math.max(1, Math.min(500, end - Date.now())));
        function finish() { clearTimeout(timer); changed.removeEventListener('output', finish); signal?.removeEventListener('abort', finish); resolve(); }
        changed.addEventListener('output', finish, { once: true });
        signal?.addEventListener('abort', finish, { once: true });
      });
      if (signal?.aborted) { controller.abort(); await job.done; signal.throwIfAborted(); }
    }
    return { job, ready };
  }

  report(job, note = '') {
    const output = commandExcerpt(job.terminal?.output || '') || 'No output yet.';
    return { text: 'Background program ' + job.id + ' · ' + job.state + (job.terminal?.exitCode != null ? ' · exit code ' + job.terminal.exitCode : '') + ' · ' + job.command.slice(0, 200) + (note ? '\n' + note : '') + '\n' + output,
      summary: 'Program ' + job.id + ' · ' + job.state, ...(job.state === 'Failed' && { failed: true }) };
  }

  async stop(id, folderId) {
    const job = this.get(id, folderId);
    job.controller.abort();
    await job.done;
    return job;
  }

  async close() {
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.jobs.values()].map(job => job.done));
  }
}
