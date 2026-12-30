import { button } from './ui.js';

// Voice in and out. Recognition runs in the Jarvis server on this PC. Replies
// are read with the voices of the operating system, never an online one.
const KEY = 'jarvis-voice';
const RATE = 16000, MAX_MS = 120000, SILENCE_MS = 1700, LOUD = 0.012;

export function toWav(samples) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, value) => [...value].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, value)) * 32767, true));
  return view.buffer;
}

// Reading code, links and table lines aloud helps nobody.
export function speakable(markdown) {
  return String(markdown || '').replace(/```[\s\S]*?(?:```|$)/g, ' Code block. ').replace(/^\s*\|.*\|\s*$/gm, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, 'link').replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/[*_`~#]+/g, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

// Short pieces keep long answers from stopping halfway and make Stop instant.
export function pieces(text, max = 220) {
  const out = [];
  for (const sentence of text.split(/(?<=[.!?…:;])\s+|\n+/)) {
    let rest = sentence.trim();
    while (rest.length > max) { const at = rest.lastIndexOf(' ', max); out.push(rest.slice(0, at > 40 ? at : max)); rest = rest.slice(at > 40 ? at : max).trim(); }
    if (rest) out.push(rest);
  }
  return out;
}

export function createVoice(ui) {
  const { state, els, showToast } = ui;
  const synth = window.speechSynthesis;
  let recording = null, speaking = null, spoken = false;
  const mode = () => { try { return localStorage.getItem(KEY) || 'voice'; } catch { return 'voice'; } };
  const setMode = value => { try { localStorage.setItem(KEY, value); } catch { /* keeps the default */ } };
  const assistant = () => state.screen === 'assistants';
  const prompt = () => assistant() ? els.assistantPrompt : els.prompt;

  function stopSpeaking() {
    if (!speaking) return;
    const { target } = speaking;
    speaking = null;
    synth?.cancel();
    window.jarvis?.setSpeaking(false);
    if (target?.isConnected) { target.setAttribute('aria-pressed', 'false'); target.textContent = 'Read aloud'; }
  }

  function speak(text, target = null) {
    stopSpeaking();
    const parts = pieces(speakable(text));
    if (!parts.length) return;
    const voices = (synth?.getVoices() || []).filter(voice => voice.localService);
    if (!synth || !voices.length) { showToast('No voice is installed on this PC.', 'error'); return; }
    const wanted = (navigator.language || 'en').slice(0, 2);
    const voice = voices.find(v => v.default && v.lang.startsWith(wanted)) || voices.find(v => v.lang.startsWith(wanted)) || voices[0];
    const job = speaking = { target };
    if (target) { target.setAttribute('aria-pressed', 'true'); target.textContent = 'Stop reading'; }
    window.jarvis?.setSpeaking(true);
    const next = () => {
      if (speaking !== job) return;
      const part = parts.shift();
      if (!part) return stopSpeaking();
      const line = new SpeechSynthesisUtterance(part);
      line.voice = voice;
      line.lang = voice.lang;
      line.onend = next;
      line.onerror = () => { if (speaking === job) stopSpeaking(); };
      synth.speak(line);
    };
    next();
  }

  async function finish(job) {
    if (job.done) return;
    job.done = true;
    clearInterval(job.timer);
    recording = null;
    const stopped = new Promise(resolve => { job.recorder.onstop = resolve; });
    if (job.recorder.state !== 'inactive') { job.recorder.stop(); await stopped; }
    for (const track of job.stream.getTracks()) track.stop();
    await job.context.close().catch(() => {});
    window.jarvis?.setSpeaking(false);
    showButton(false);
    if (job.cancelled) return;
    if (!job.heard) { showToast('I did not hear anything. Check the microphone and try again.'); return; }
    showToast('Writing down what you said...');
    const decoder = new OfflineAudioContext(1, RATE, RATE);
    const audio = await decoder.decodeAudioData(await new Blob(job.chunks).arrayBuffer());
    const mixer = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * RATE)), RATE);
    const source = mixer.createBufferSource();
    source.buffer = audio;
    source.connect(mixer.destination);
    source.start();
    const samples = (await mixer.startRendering()).getChannelData(0);
    const response = await fetch('/api/voice/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: toWav(samples) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not write down the recording.');
    if (!result.text) { showToast('I could not make out any words. Try again a little closer to the microphone.'); return; }
    const field = job.field;
    if (!field.isConnected) return;
    field.value = (field.value.trim() ? field.value.trimEnd() + ' ' : '') + result.text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    spoken = true;
  }

  function showButton(on) {
    for (const node of document.querySelectorAll('[data-action="voice-typing"]')) {
      node.setAttribute('aria-pressed', String(on));
      node.classList.toggle('is-recording', on);
      node.title = on ? 'Stop listening' : 'Speak a message';
    }
  }

  async function voiceTyping() {
    if (recording) return finish(recording);
    stopSpeaking();
    prompt().focus();
    const status = await ui.api('/api/voice').catch(() => ({ listen: false }));
    if (!status.listen) {
      showToast((/Win/.test(navigator.platform) ? 'Press Windows + H to dictate into this message.' : 'Use your system dictation shortcut to speak into this message.') + ' For private voice input, see "Voice" in the README.');
      return;
    }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
    catch { showToast('Jarvis cannot use the microphone. Check that it is connected and allowed in Windows privacy settings.', 'error'); return; }
    const context = new AudioContext(), meter = context.createAnalyser();
    meter.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(meter);
    const recorder = new MediaRecorder(stream), levels = new Float32Array(meter.fftSize), started = Date.now();
    const job = recording = { stream, context, recorder, chunks: [], heard: false, quietSince: 0, field: prompt() };
    recorder.ondataavailable = event => { if (event.data.size) job.chunks.push(event.data); };
    recorder.start(250);
    showButton(true);
    showToast('Listening. Pause to finish, or press the microphone again.');
    job.timer = setInterval(() => {
      meter.getFloatTimeDomainData(levels);
      const level = Math.sqrt(levels.reduce((sum, value) => sum + value * value, 0) / levels.length);
      window.jarvis?.setLevel(Math.min(1, level * 8));
      if (level > LOUD) { job.heard = true; job.quietSince = 0; } else if (job.heard) job.quietSince ||= Date.now();
      if ((job.quietSince && Date.now() - job.quietSince > SILENCE_MS) || Date.now() - started > MAX_MS || (!job.heard && Date.now() - started > 12000))
        finish(job).catch(error => showToast(error.message, 'error'));
    }, 100);
  }

  return {
    voiceTyping, stopSpeaking,
    readAloud: target => {
      const active = speaking?.target === target;
      if (active) return stopSpeaking();
      const chat = assistant() ? state.currentAssistantChat : state.currentChat;
      const text = chat?.messages.find(message => message.id === target.dataset.id)?.content;
      if (text) speak(text, target);
    },
    readAloudButton: id => synth && button('read-aloud', { className: 'preview-text read-aloud', dataset: { id }, label: 'Read aloud', title: 'Read this reply with a voice installed on this PC' }),
    // Answer in the way the question was asked, unless the setting differs.
    voiceReply: text => {
      const asked = spoken;
      spoken = false;
      if (mode() === 'always' || (mode() === 'voice' && asked)) speak(text);
    },
    voiceSettings() {
      const select = document.getElementById('voice-replies');
      select.value = mode();
      select.onchange = () => { setMode(select.value); if (select.value === 'never') stopSpeaking(); };
      const note = document.getElementById('voice-status');
      ui.api('/api/voice').then(status => {
        note.textContent = status.listen ? 'Voice input uses ' + status.model + ' on this PC. Audio never leaves it.'
          : 'Voice input is off. Put ' + (status.engine ? '' : 'whisper-cli and ') + 'a ggml speech model in ' + status.folder + '.';
      }).catch(() => { note.textContent = ''; });
    }
  };
}
