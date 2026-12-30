import fs from 'node:fs';
import path from 'node:path';

// The local model engine is built with Microsoft's compiler and needs these
// system files. A new PC may not have them yet.
const FILES = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];
export const RUNTIME_HELP = 'Install the free Microsoft Visual C++ runtime from https://aka.ms/vs/17/release/vc_redist.x64.exe and restart Jarvis.';

export function runtimeMissing({ platform = process.platform, root = process.env.SystemRoot || 'C:\\Windows', exists = fs.existsSync } = {}) {
  return platform === 'win32' && FILES.some(name => !exists(path.join(root, 'System32', name)));
}
