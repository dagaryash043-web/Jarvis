import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HttpError } from './store.js';

// Speech to text with whisper.cpp on this PC. Audio stays in one temporary
// file that is deleted right after recognition.
const windows = process.platform === 'win32';
const RATE = 16000, MAX_SECONDS = 600;
const HEADER = 44;

// Accept exactly what the microphone code sends: 16 kHz, mono, 16-bit PCM.
export function checkWav(bytes) {
  const bad = () => new HttpError(400, 'Send a 16 kHz mono recording.');
  if (!Buffer.isBuffer(bytes) || bytes.length <= HEADER || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 16) !== 'WAVEfmt ') throw bad();
  if (bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 || bytes.readUInt32LE(24) !== RATE || bytes.readUInt16LE(34) !== 16 || bytes.toString('latin1', 36, 40) !== 'data') throw bad();
  const seconds = (bytes.length - HEADER) / 2 / RATE;
  if (seconds < 0.2) throw new HttpError(400, 'The recording is too short.');
  if (seconds > MAX_SECONDS) throw new HttpError(400, 'Keep a recording under ' + MAX_SECONDS / 60 + ' minutes.');
  return seconds;
}

// Voice messages arrive compressed. The installed browser can decode them, so
// no extra program is needed. It runs offline and gets only these bytes.
export async function decodeAudio(bytes, signal) {
  const { launchBrowser } = await import('./browser.js');
  signal?.throwIfAborted();
  const browser = await launchBrowser({ offline: true });
  const stop = () => { void browser.close().catch(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const page = await browser.newPage();
    const pcm = await page.evaluate(async ({ data, rate, limit }) => {
      const raw = Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
      const audio = await new OfflineAudioContext(1, rate, rate).decodeAudioData(raw.buffer);
      if (audio.duration > limit) return 'long';
      const mixer = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * rate)), rate), source = mixer.createBufferSource();
      source.buffer = audio; source.connect(mixer.destination); source.start();
      const samples = (await mixer.startRendering()).getChannelData(0), out = new Int16Array(samples.length);
      samples.forEach((value, i) => { out[i] = Math.max(-1, Math.min(1, value)) * 32767; });
      let text = '';
      const view = new Uint8Array(out.buffer);
      for (let i = 0; i < view.length; i += 32768) text += String.fromCharCode(...view.subarray(i, i + 32768));
      return btoa(text);
    }, { data: bytes.toString('base64'), rate: RATE, limit: MAX_SECONDS });
    if (pcm === 'long') throw new HttpError(400, 'Keep a recording under ' + MAX_SECONDS / 60 + ' minutes.');
    const samples = Buffer.from(pcm, 'base64'), header = Buffer.alloc(HEADER);
    header.write('RIFF'); header.writeUInt32LE(36 + samples.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
    header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(samples.length, 40);
    return Buffer.concat([header, samples]);
  } catch (error) {
    signal?.throwIfAborted();
    if (error.expose) throw error;
    throw new HttpError(400, 'This recording could not be opened.');
  } finally {
    signal?.removeEventListener('abort', stop);
    await browser.close().catch(() => {});
  }
}

export class Voice {
  constructor({ dataDir, env = process.env, spawnImpl = spawn }) {
    this.dir = path.join(path.resolve(dataDir), 'voice');
    this.env = env;
    this.spawn = spawnImpl;
    this.busy = Promise.resolve();
  }

  engine() {
    const name = windows ? 'whisper-cli.exe' : 'whisper-cli';
    const places = [this.env.JARVIS_WHISPER_BIN, path.join(this.dir, name), ...String(this.env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, name))];
    return places.find(file => file && path.isAbsolute(file) && fsSync.existsSync(file)) || null;
  }

  async model() {
    if (this.env.JARVIS_WHISPER_MODEL) return fsSync.existsSync(this.env.JARVIS_WHISPER_MODEL) ? this.env.JARVIS_WHISPER_MODEL : null;
    const files = (await fs.readdir(this.dir).catch(() => [])).filter(file => /^ggml-[\w.-]+\.bin$/i.test(file));
    const sizes = await Promise.all(files.map(async file => ({ file, size: (await fs.stat(path.join(this.dir, file))).size })));
    // The largest installed model is the most accurate one.
    const best = sizes.sort((a, b) => b.size - a.size)[0];
    return best ? path.join(this.dir, best.file) : null;
  }

  async status() {
    const engine = this.engine(), model = await this.model();
    return { listen: Boolean(engine && model), engine: Boolean(engine), model: model ? path.basename(model) : '', folder: this.dir };
  }

  transcribe(bytes, { signal, language = 'auto' } = {}) {
    const seconds = checkWav(bytes);
    if (!/^(?:auto|[a-z]{2,3})$/.test(language)) throw new HttpError(400, 'Choose a language code such as en.');
    // One recognition at a time. Two would only slow each other down.
    const run = this.busy.then(() => this.recognise(bytes, seconds, language, signal));
    this.busy = run.catch(() => {});
    return run;
  }

  async recognise(bytes, seconds, language, signal) {
    signal?.throwIfAborted();
    const engine = this.engine(), model = await this.model();
    if (!engine || !model) throw new HttpError(409, 'Voice input is not set up yet. Put whisper-cli and a ggml model file in ' + this.dir + '.');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-voice-'));
    try {
      const file = path.join(dir, 'speech.wav');
      await fs.writeFile(file, bytes, { mode: 0o600 });
      const args = ['-m', model, '-f', file, '-l', language, '-nt', '-np', '-t', String(Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2))))];
      const text = await new Promise((resolve, reject) => {
        const child = this.spawn(engine, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], cwd: path.dirname(engine),
          signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(60000 + seconds * 2000)]) });
        let out = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { if (out.length < 200000) out += chunk; });
        child.stderr.resume();
        child.once('error', error => reject(signal?.aborted ? signal.reason : new HttpError(502, error.name === 'AbortError' ? 'Speech recognition took too long.' : 'Could not start speech recognition.')));
        child.once('close', code => code === 0 ? resolve(out) : reject(new HttpError(502, 'Speech recognition failed.')));
      });
      // The model marks silence and sounds, for example [BLANK_AUDIO] or (music).
      return { text: text.replace(/\[[A-Z_ ]+\]|\((?:music|silence|noise|applause|laughter|coughs?)\)/gi, ' ').replace(/\s+/g, ' ').trim(), seconds: Math.round(seconds * 10) / 10 };
    } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
  }
}
