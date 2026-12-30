import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export class ComputerError extends Error {
  constructor(message, { status = 400 } = {}) {
    super(message);
    this.name = 'ComputerError';
    this.status = status;
    this.expose = true;
  }
}

export const COMPUTER_USAGE =
  'Usage: /computer [screenshot | windows | focus <title> | click @pid <x> <y> [right|double] | move <x> <y> | type @pid <text> | key @pid <combo>]';

function isWindows() {
  return process.platform === 'win32';
}

function requireWindows() {
  if (!isWindows()) {
    throw new ComputerError('Computer Use is only available on Windows in this build.');
  }
}

function runPowerShell(script, { env = {}, timeout = 25000, signal } = {}) {
  requireWindows();
  const encoded = Buffer.from('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n' + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        signal, timeout,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, ...env }
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || error.message || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);
          reject(new ComputerError('Computer action failed' + (detail ? ': ' + detail : '.')));
          return;
        }
        resolve(String(stdout || '').trim());
      }
    );
  });
}

function parseJsonOutput(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  const line = text.split(/\r?\n/).filter(Boolean).at(-1);
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export async function nativeDesktop(request,signal,onlyPid) {
  requireWindows();
  signal?.throwIfAborted();
  const script=await fs.readFile(new URL('./windows-controls.ps1',import.meta.url),'utf8');
  const input=JSON.stringify({...request,owner:process.pid,onlyPid});
  if(input.length>22000)throw new ComputerError('Control details are too long. Inspect a smaller window.');
  // Leave room for UTF-16 Base64 expansion under the Windows command-line limit.
  const raw=await runPowerShell(script.replace(/^[ \t]+/gm,'').replace(/\r\n/g,'\n'),{env:{JARVIS_DESKTOP_INPUT:input},timeout:30000,signal})
    .catch(()=>{
      signal?.throwIfAborted();
      throw new ComputerError('Windows did not respond. Inspect the window again before retrying.');
    });
  const result=parseJsonOutput(raw.replace(/^\uFEFF/,''));
  if(!result?.ok)throw new ComputerError(request.kind==='find_app'||request.kind==='start_app'?'The Windows app list changed or could not be read. Search again.':
    request.kind==='open'?'Windows could not open that app. Check that it is installed.':
    'The window or control changed, or is unavailable. Check the result before inspecting again.');
  return result;
}

function coord(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new ComputerError(name + ' must be a number.');
  const rounded = Math.round(number);
  if (Math.abs(rounded) > 100000) throw new ComputerError(name + ' is out of range.');
  return rounded;
}

export function escapeSendKeys(text) {
  let out = '';
  for (const ch of String(text ?? '')) {
    if (ch === '\r') continue;
    if (ch === '\n') out += '{ENTER}';
    else if (ch === '\t') out += '{TAB}';
    else if ('+^%~(){}[]'.includes(ch)) out += '{' + ch + '}';
    else out += ch;
  }
  return out;
}

const KEY_NAMES = {
  enter: '{ENTER}',
  return: '{ENTER}',
  tab: '{TAB}',
  esc: '{ESC}',
  escape: '{ESC}',
  backspace: '{BACKSPACE}',
  bs: '{BACKSPACE}',
  delete: '{DELETE}',
  del: '{DELETE}',
  insert: '{INSERT}',
  ins: '{INSERT}',
  home: '{HOME}',
  end: '{END}',
  pageup: '{PGUP}',
  pgup: '{PGUP}',
  pagedown: '{PGDN}',
  pgdn: '{PGDN}',
  up: '{UP}',
  down: '{DOWN}',
  left: '{LEFT}',
  right: '{RIGHT}',
  space: ' ',
  f1: '{F1}',
  f2: '{F2}',
  f3: '{F3}',
  f4: '{F4}',
  f5: '{F5}',
  f6: '{F6}',
  f7: '{F7}',
  f8: '{F8}',
  f9: '{F9}',
  f10: '{F10}',
  f11: '{F11}',
  f12: '{F12}'
};

export function keyComboToSendKeys(combo) {
  const raw = String(combo ?? '').trim();
  if (!raw) throw new ComputerError('Enter a key or shortcut such as ctrl+s or enter.');
  const parts = raw.split('+').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) throw new ComputerError('Enter a key or shortcut.');
  const key = parts.pop().toLowerCase();
  let prefix = '';
  for (const mod of parts) {
    const lower = mod.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') prefix += '^';
    else if (lower === 'alt') prefix += '%';
    else if (lower === 'shift') prefix += '+';
    else throw new ComputerError('Unknown modifier "' + mod + '". Use ctrl, alt or shift.');
  }
  let keyPart;
  if (Object.hasOwn(KEY_NAMES, key)) keyPart = KEY_NAMES[key];
  else if (key.length === 1 && /[a-z0-9`\-=[\]\\;',./]/i.test(key)) {
    keyPart = '+^%~(){}[]'.includes(key) ? '{' + key + '}' : key;
  } else {
    throw new ComputerError('Unknown key "' + key + '".');
  }
  return prefix + keyPart;
}

const BUTTON_FLAGS = `
$leftDown = 0x0002; $leftUp = 0x0004
$rightDown = 0x0008; $rightUp = 0x0010
$middleDown = 0x0020; $middleUp = 0x0040
$down = 0; $up = 0
switch ($env:JARVIS_BUTTON) {
  'right' { $down = $rightDown; $up = $rightUp }
  'middle' { $down = $middleDown; $up = $middleUp }
  default { $down = $leftDown; $up = $leftUp }
}
`;

const MOUSE_TYPE = `
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class JarvisMouse {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
`;

// Clicking Allow brings Jarvis to the front. Never send keyboard input or
// clicks until the approved application is back in front and verified.
export function bindWindow(windows, args) {
  const matches = windows.filter(w => w.pid === args?.pid && w.title);
  if(matches.length>1)throw new ComputerError('Multiple windows share this PID. Inspect one window and use its named controls.');
  const [target]=matches;
  if (!target) throw new ComputerError('List windows in this reply and use a listed PID.');
  return { ...args, windowTitle: target.title };
}

function targetEnv(input) {
  if (!Number.isSafeInteger(input.pid) || input.pid <= 0) throw new ComputerError('Run /computer windows first, then specify @pid.');
  return { JARVIS_WINDOW_PID:String(input.pid), JARVIS_WINDOW_TITLE:input.windowTitle || '' };
}

const RESTORE_WINDOW = `
${MOUSE_TYPE}
$target = Get-Process -Id ([int]$env:JARVIS_WINDOW_PID) -ErrorAction Stop
$handle = $target.MainWindowHandle
function Confirm-JarvisWindow {
  $target.Refresh()
  if ($handle -eq [IntPtr]::Zero -or $target.MainWindowHandle -ne $handle) { throw 'Target window changed.' }
  if ($env:JARVIS_WINDOW_TITLE -and $target.MainWindowTitle -cne $env:JARVIS_WINDOW_TITLE) { throw 'Window title changed. List windows again.' }
}
Confirm-JarvisWindow
if ([JarvisMouse]::GetForegroundWindow() -ne $handle) {
  $ws = New-Object -ComObject WScript.Shell
  if (-not $ws.AppActivate([int]$target.Id)) { throw 'Cannot focus the selected window.' }
  Start-Sleep -Milliseconds 180
}
Confirm-JarvisWindow
if ([JarvisMouse]::GetForegroundWindow() -ne $handle) { throw 'The approved window is not in front.' }
`;

function parseWindowList(data) {
  const raw = Array.isArray(data) ? data : data ? [data] : [];
  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      pid: Number(item.pid ?? item.Id) || 0,
      process: String(item.process ?? item.ProcessName ?? ''),
      title: String(item.title ?? item.MainWindowTitle ?? '').slice(0, 200)
    }))
    .filter((item) => item.title || item.process)
    .slice(0, 40);
}

export async function runComputerAction(action, params = {}, { dataDir } = {}) {
  requireWindows();
  if (!dataDir) throw new ComputerError('A data folder is required for Computer Use.');
  const name = String(action || '').trim().toLowerCase();
  const input = params && typeof params === 'object' ? params : {};

  if (name === 'screenshot') {
    const dir = path.join(dataDir, 'screenshots');
    await fs.mkdir(dir, { recursive: true });
    const file = 'shot-' + Date.now() + '-' + randomUUID().slice(0, 8) + '.png';
    const output = path.join(dir, file);
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
if ($b.Width -le 0 -or $b.Height -le 0) { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds }
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
try { $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size) } finally { $g.Dispose() }
try { $bmp.Save($env:JARVIS_SHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $bmp.Dispose() }
@{ width = $b.Width; height = $b.Height; left = $b.Left; top = $b.Top } | ConvertTo-Json -Compress
`;
    const stdout = await runPowerShell(script, { env: { JARVIS_SHOT_PATH: output } });
    const info = parseJsonOutput(stdout) || {};
    const stat = await fs.stat(output);
    return {
      ok: true,
      action: 'screenshot',
      file,
      path: output,
      url: '/api/computer/screenshots/' + file,
      width: Number(info.width) || 0,
      height: Number(info.height) || 0,
      bytes: stat.size,
      text:
        'Screenshot captured (' +
        (Number(info.width) || '?') +
        'x' +
        (Number(info.height) || '?') +
        ', ' +
        Math.round(stat.size / 1024) +
        ' KB). Markdown: ![Screenshot](/api/computer/screenshots/' +
        file +
        ')'
    };
  }

  if (name === 'windows' || name === 'list_windows' || name === 'list-windows') {
    const script = `
$ErrorActionPreference = 'Stop'
$w = Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 } | Sort-Object ProcessName | Select-Object -First 40 @{n='pid';e={$_.Id}}, @{n='process';e={$_.ProcessName}}, @{n='title';e={$_.MainWindowTitle}}
ConvertTo-Json -InputObject @($w) -Compress
`;
    const stdout = await runPowerShell(script);
    const windows = parseWindowList(parseJsonOutput(stdout));
    const text = windows.length
      ? 'Open windows:\n' + windows.map((w) => '- ' + w.title + ' (' + w.process + ', pid ' + w.pid + ')').join('\n')
      : 'No open windows with titles were found.';
    return { ok: true, action: 'windows', windows, text };
  }

  if (name === 'focus' || name === 'focus_window') {
    const title = String(input.title ?? input.target ?? '').trim();
    if (!title) throw new ComputerError('Enter part of a window title or process name to focus.');
    if (title.length > 200) throw new ComputerError('Window title is too long.');
    const script = `
$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$ok = $false
try { $ok = [bool]$ws.AppActivate($env:JARVIS_TARGET) } catch { $ok = $false }
@{ ok = $ok } | ConvertTo-Json -Compress
`;
    const stdout = await runPowerShell(script, { env: { JARVIS_TARGET: title } });
    const result = parseJsonOutput(stdout) || {};
    if (!result.ok) throw new ComputerError('Could not find a window matching "' + title + '".');
    return { ok: true, action: 'focus', title, text: 'Focused the window matching "' + title + '".' };
  }

  if (name === 'move') {
    const x = coord(input.x, 'x');
    const y = coord(input.y, 'y');
    const script = `
$ErrorActionPreference = 'Stop'
${MOUSE_TYPE}
if (-not [JarvisMouse]::SetCursorPos(${x}, ${y})) { throw 'SetCursorPos failed' }
@{ ok = $true } | ConvertTo-Json -Compress
`;
    await runPowerShell(script);
    return { ok: true, action: 'move', x, y, text: 'Moved the mouse to ' + x + ', ' + y + '.' };
  }

  if (name === 'click') {
    const hasPoint = input.x !== undefined && input.x !== null && input.y !== undefined && input.y !== null;
    if (!hasPoint) throw new ComputerError('Supply both x and y coordinates for the click.');
    const x = coord(input.x, 'x');
    const y = coord(input.y, 'y');
    const button = ['left', 'right', 'middle'].includes(String(input.button || 'left').toLowerCase())
      ? String(input.button || 'left').toLowerCase()
      : 'left';
    const count = input.double === true || input.double === 'true' || input.count === 2 ? 2 : 1;
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
${RESTORE_WINDOW}
$point = New-Object System.Drawing.Point(${x}, ${y})
if (-not [JarvisMouse]::SetCursorPos(${x}, ${y})) { throw 'SetCursorPos failed' }
Start-Sleep -Milliseconds 80
${BUTTON_FLAGS}
$count = ${count}
for ($i = 0; $i -lt $count; $i++) {
  if ([JarvisMouse]::GetForegroundWindow() -ne $handle -or [JarvisMouse]::GetAncestor([JarvisMouse]::WindowFromPoint($point), 2) -ne $handle -or [System.Windows.Forms.Cursor]::Position -ne $point) { throw 'Click no longer targets the approved window.' }
  [JarvisMouse]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 35
  [JarvisMouse]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  if ($i -lt ($count - 1)) { Start-Sleep -Milliseconds 90 }
}
@{ ok = $true } | ConvertTo-Json -Compress
`;
    const stdout = await runPowerShell(script, { env: { ...targetEnv(input), JARVIS_BUTTON: button } });
    const result = parseJsonOutput(stdout);
    if (!result?.ok) throw new ComputerError('The click could not be sent.');
    const where = hasPoint ? ' at ' + x + ', ' + y : '';
    return {
      ok: true,
      action: 'click',
      x: hasPoint ? x : null,
      y: hasPoint ? y : null,
      button,
      count,
      text: (count === 2 ? 'Double-clicked' : 'Clicked') + ' the ' + button + ' mouse button' + where + '.'
    };
  }

  if (name === 'type') {
    const text = String(input.text ?? '');
    if (!text) throw new ComputerError('Enter text for Computer Use to type.');
    if (text.length > 5000) throw new ComputerError('Text is too long (max 5000 characters).');
    const keys = escapeSendKeys(text);
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
${RESTORE_WINDOW}
[System.Windows.Forms.SendKeys]::SendWait($env:JARVIS_KEYS)
@{ ok = $true } | ConvertTo-Json -Compress
`;
    await runPowerShell(script, { env: { ...targetEnv(input), JARVIS_KEYS: keys } });
    return { ok: true, action: 'type', text: 'Typed ' + text.length + ' character' + (text.length === 1 ? '' : 's') + '.' };
  }

  if (name === 'key' || name === 'press_key' || name === 'hotkey') {
    const combo = String(input.keys ?? input.combo ?? input.key ?? '').trim();
    const keys = keyComboToSendKeys(combo);
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
${RESTORE_WINDOW}
[System.Windows.Forms.SendKeys]::SendWait($env:JARVIS_KEYS)
@{ ok = $true } | ConvertTo-Json -Compress
`;
    await runPowerShell(script, { env: { ...targetEnv(input), JARVIS_KEYS: keys } });
    return { ok: true, action: 'key', keys: combo, text: 'Pressed ' + combo + '.' };
  }

  throw new ComputerError('Unknown computer action "' + name + '".');
}

export function parseComputerCommand(args) {
  const raw = String(args ?? '').trim();
  if (!raw) return { action: 'screenshot', params: {} };
  const firstSpace = raw.search(/\s/);
  const verb = (firstSpace === -1 ? raw : raw.slice(0, firstSpace)).toLowerCase();
  let rest = firstSpace === -1 ? '' : raw.slice(firstSpace).trim();
  let pid;
  if (['click','double-click','doubleclick','type','write','key','press','hotkey'].includes(verb)) {
    const target = rest.match(/^@(\d+)\s+(.+)$/s);
    if (!target || !Number(target[1])) throw new ComputerError('Specify the target from /computer windows. ' + COMPUTER_USAGE);
    pid = Number(target[1]);
    rest = target[2];
  }
  if (verb === 'help') return { action: 'help', params: {} };
  if (verb === 'screenshot' || verb === 'shot' || verb === 'screen') return { action: 'screenshot', params: {} };
  if (verb === 'windows' || verb === 'list' || verb === 'list-windows') return { action: 'windows', params: {} };
  if (verb === 'focus' || verb === 'window') {
    if (!rest) throw new ComputerError('Usage: /computer focus <part of window title>');
    return { action: 'focus', params: { title: rest } };
  }
  if (verb === 'move') {
    const [x, y] = rest.split(/\s+/);
    if (x === undefined || y === undefined) throw new ComputerError('Usage: /computer move <x> <y>');
    return { action: 'move', params: { x: Number(x), y: Number(y) } };
  }
  if (verb === 'click' || verb === 'double-click' || verb === 'doubleclick') {
    const parts = rest.split(/\s+/).filter(Boolean);
    const params = { pid, button: 'left', double: verb !== 'click' };
    if (parts.length) {
      params.x = Number(parts[0]);
      params.y = Number(parts[1]);
      if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) {
        throw new ComputerError('Usage: /computer click @pid <x> <y> [right|double]');
      }
      for (const extra of parts.slice(2)) {
        const lower = extra.toLowerCase();
        if (['left', 'right', 'middle'].includes(lower)) params.button = lower;
        else if (lower === 'double') params.double = true;
        else throw new ComputerError('Unknown click option "' + extra + '".');
      }
    }
    return { action: 'click', params };
  }
  if (verb === 'type' || verb === 'write') {
    if (!rest) throw new ComputerError('Usage: /computer type <text>');
    return { action: 'type', params: { pid, text: rest } };
  }
  if (verb === 'key' || verb === 'press' || verb === 'hotkey') {
    if (!rest) throw new ComputerError('Usage: /computer key <combo> (for example ctrl+s)');
    return { action: 'key', params: { pid, keys: rest } };
  }
  throw new ComputerError('Unknown /computer action "' + verb + '". ' + COMPUTER_USAGE);
}
