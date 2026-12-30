// Builds installer/output/Jarvis-Setup-<version>.exe. Nothing is uploaded.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build, Platform, Arch } from 'electron-builder';
import config from './config.mjs';
import {backend} from './backend.mjs';

if (process.platform !== 'win32') throw Error('Build the Windows installer on Windows.');
// Compressing takes minutes. Other programs come first meanwhile.
os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Electron resolves its binary lazily on a fresh npm ci.
const {default:electron}=await import('electron');
await fs.access(electron);
// While testing: "--folder" stops after the program folder and "--quick" makes a
// large installer in about three minutes. The normal one takes about nine minutes.
const folder = process.argv.includes('--folder'), quick = process.argv.includes('--quick');
const extraResources = await backend(root);
const files = await build({ projectDir: root, publish: 'never', config: { ...config, extraResources, ...(quick && { compression: 'store' }) }, targets: Platform.WINDOWS.createTarget(folder ? 'dir' : 'nsis', Arch.x64) });
for (const file of files.filter(file => file.endsWith('.exe'))) {
  const data = await fs.readFile(file), hash = createHash('sha256').update(data).digest('hex');
  await fs.writeFile(file + '.sha256', hash + '  ' + path.basename(file) + '\n');
  console.log('\n' + file + '\n' + (data.length / 1e6).toFixed(1) + ' MB, SHA-256 ' + hash);
}
