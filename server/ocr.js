import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from './store.js';

// Pass only bytes through stdin. No attachment names, filesystem paths, model
// output or user text are interpolated into the PowerShell program.
export async function recognizeText(bytes, { pages = [], signal } = {}) {
  signal?.throwIfAborted();
  if (process.platform !== 'win32') throw new HttpError(400, 'Local image text recognition requires Windows.');
  const script = await readFile(new URL('./windows-ocr.ps1', import.meta.url));
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script.toString(), 'utf16le').toString('base64')];
  const result = await new Promise((resolve, reject) => {
    const child = execFile(executable, args, {
      windowsHide: true, signal, timeout: 45000 + Math.min(pages.length * 5000, 135000),
      maxBuffer: 1024 * 1024, env: { ...process.env, JARVIS_OCR_PAGES: pages.join(',') }
    }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason);
      if (!error) {
        try { return resolve(JSON.parse(stdout.trim())); } catch {}
      }
      reject(new HttpError(400, 'Windows could not read the scan. Try a smaller image or a shorter PDF.'));
    });
    // An unavailable decoder can close the pipe before all bytes are read.
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
  if (result.error === 'language') throw new HttpError(400, 'Windows needs an installed OCR language to read scanned text.');
  if (result.error === 'large') throw new HttpError(400, 'The image is too large for local recognition. Crop it or use a lower resolution.');
  if (result.error === 'length') throw new HttpError(400, 'Extracted text exceeds 80,000 characters. Attach a smaller section.');
  if (!Array.isArray(result.text) || result.text.length !== (pages.length || 1) ||
      result.text.some(line => typeof line !== 'string')) {
    throw new HttpError(400, 'Cannot read this scan. Try a PNG, JPEG or unlocked PDF.');
  }
  return result.text;
}
