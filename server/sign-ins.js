import http from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpError } from './store.js';
import { challengeOf, random } from './chatgpt-plan.js';

// Signing in with an account in the owner's own browser. The browser comes
// back to a small listener that only this PC can reach. It accepts one answer
// for one attempt and then closes.
const LIFETIME = 10 * 60 * 1000;
const STYLE = 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#eee;font:15px/1.6 system-ui,sans-serif}main{max-width:26rem;padding:2rem;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0;color:#aaa}';
const CSP = "default-src 'none'; style-src 'sha256-" + createHash('sha256').update(STYLE).digest('base64') + "'; frame-ancestors 'none'; base-uri 'none'";
// Only fixed texts go in here.
const page = (title, text) => '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + title + '</title><style>' + STYLE + '</style><main><h1>' + title + '</h1><p>' + text + '</p></main></html>';
const same = (a, b) => { const [x, y] = [a, b].map(value => createHash('sha256').update(String(value ?? '')).digest()); return timingSafeEqual(x, y); };

export class ProviderSignIns {
  constructor({ vault, plan, fetchImpl = fetch, now = Date.now, lifetime = LIFETIME }) {
    Object.assign(this, { vault, plan, fetchImpl, now, lifetime });
    this.attempts = new Map();
  }

  async start(provider, method, { remote = false } = {}) {
    for (const attempt of this.attempts.values()) if (attempt.provider === provider && attempt.status === 'waiting') this.end(attempt, 'cancelled');
    for (const [id, attempt] of this.attempts) if (attempt.status !== 'waiting' && this.now() - attempt.at > LIFETIME) this.attempts.delete(id);
    const attempt = { id: randomUUID(), provider, method, status: 'waiting', error: '', at: this.now(), busy: false };
    // A phone cannot reach the listener on this PC. OpenRouter then shows a
    // code to paste, and ChatGPT's return address can be pasted.
    let port = 0;
    if (!remote) port = await this.listen(attempt);
    let url;
    if (provider === 'openrouter') {
      attempt.path = '/callback/' + random();
      attempt.verifier = random();
      attempt.state = random();
      const query = { ...(!remote && { callback_url: 'http://127.0.0.1:' + port + attempt.path, state: attempt.state }),
        code_challenge: challengeOf(attempt.verifier), code_challenge_method: 'S256', key_label: 'Jarvis', expiration: '90-days' };
      url = 'https://openrouter.ai/auth?' + new URLSearchParams(query);
    } else {
      attempt.path = '/auth/callback';
      const started = this.plan.begin({ redirectUri: 'http://127.0.0.1:' + (port || 1455) + attempt.path, another: method === 'chatgpt-other' });
      attempt.flow = started.flow;
      attempt.state = started.flow.state;
      url = started.url;
    }
    attempt.paste = remote;
    this.attempts.set(attempt.id, attempt);
    attempt.timer = setTimeout(() => { if (!attempt.busy) this.end(attempt, 'failed', 'The sign-in took too long. Start again.'); }, this.lifetime);
    attempt.timer.unref?.();
    return { attempt: attempt.id, url, paste: attempt.paste };
  }

  find(provider, id) {
    const attempt = this.attempts.get(id);
    if (!attempt || attempt.provider !== provider) throw new HttpError(404, 'That sign-in no longer exists. Start again.');
    return attempt;
  }
  status(provider, id) {
    const { status, error } = this.find(provider, id);
    return { status, ...(error && { error }) };
  }

  end(attempt, status, error = '') {
    if (attempt.status !== 'waiting') return;
    Object.assign(attempt, { status, error, at: this.now() });
    clearTimeout(attempt.timer);
    // One-time values have no use after this.
    for (const key of ['verifier', 'state', 'flow']) delete attempt[key];
    this.closeListener(attempt);
  }
  closeListener(attempt) {
    attempt.server?.close();
    // Let the last page arrive before cutting open connections.
    setTimeout(() => attempt.server?.closeAllConnections(), 2000).unref?.();
  }

  // An answer that already arrived is finished, so no key is left behind.
  cancel(provider, id) {
    const attempt = this.find(provider, id);
    if (!attempt.busy) this.end(attempt, 'cancelled');
    return this.status(provider, id);
  }
  close() { for (const attempt of this.attempts.values()) this.end(attempt, 'cancelled'); }

  async listen(attempt) {
    const server = http.createServer((req, res) => void this.answer(attempt, req, res));
    server.headersTimeout = 10000;
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve)).catch(() => {
      throw new HttpError(500, 'Jarvis could not open a local address for the sign-in. Restart Jarvis and try again.');
    });
    server.unref();
    attempt.server = server;
    return attempt.port = server.address().port;
  }

  async answer(attempt, req, res) {
    const send = (code, title, text) => {
      res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', Connection: 'close' });
      res.end(page(title, text));
    };
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return send(400, 'Not found', 'This page belongs to a Jarvis sign-in.'); }
    // Another name for this address would mean that some website sent it.
    if (req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + attempt.port || url.pathname !== attempt.path) return send(404, 'Not found', 'This page belongs to a Jarvis sign-in.');
    if (attempt.status !== 'waiting' || attempt.busy) return send(409, 'Already used', 'This sign-in has already been answered. Return to Jarvis.');
    const matched = await this.accept(attempt, url.searchParams);
    if (!matched) return send(400, 'Sign-in not accepted', 'This answer does not belong to the sign-in that Jarvis started. Return to Jarvis and start again.');
    if (attempt.status === 'done') return send(200, 'Connected', 'You can close this page and return to Jarvis.');
    return send(200, 'Not connected', 'Return to Jarvis to see what happened and try again.');
  }

  // false when the answer does not belong to this attempt. The attempt then
  // stays open, so that a foreign page cannot end it.
  async accept(attempt, params, { pasted = false } = {}) {
    const code = params.get('code'), denied = params.get('error');
    // OpenRouter leaves the state out when the owner declines and when it shows
    // a code to paste. The secret path, or the paste itself, ties it to this attempt.
    const stateless = attempt.provider === 'openrouter' && (pasted || !code);
    if (!(stateless && !params.has('state')) && !same(params.get('state'), attempt.state)) return false;
    if (denied || !code) {
      this.end(attempt, 'failed', denied === 'access_denied' || !denied ? 'The sign-in was declined. Start again if you want to connect.' : 'The provider ended the sign-in. Start again.');
      return true;
    }
    if (code.length > 4000) return false;
    attempt.busy = true;
    try {
      if (attempt.provider === 'openrouter') await this.openRouter(attempt, code);
      else await this.plan.finish(attempt.flow, params);
      this.end(attempt, 'done');
    } catch (error) {
      this.end(attempt, 'failed', error?.expose ? error.message : 'Jarvis could not finish the sign-in. Start again.');
    }
    return true;
  }

  // A pasted code, or the whole address the browser ended up at.
  async paste(provider, id, value) {
    const attempt = this.find(provider, id);
    if (attempt.status !== 'waiting' || attempt.busy) return this.status(provider, id);
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text || text.length > 8000) throw new HttpError(400, 'Paste the code from the sign-in page.');
    let params;
    if (/^https?:\/\//i.test(text)) params = URL.canParse(text) ? new URL(text).searchParams : new URLSearchParams();
    else if (provider === 'openrouter' && /^[\w.~-]{4,2000}$/.test(text)) params = new URLSearchParams({ code: text });
    if (!params?.get('code') && !params?.get('error')) throw new HttpError(400, provider === 'openrouter' ? 'That does not look like the code from OpenRouter. Copy it again.' : 'Paste the whole address of the page you ended up on. It starts with http://127.0.0.1');
    if (!await this.accept(attempt, params, { pasted: true })) throw new HttpError(400, 'This answer belongs to another sign-in. Copy the newest one, or start again.');
    return this.status(provider, id);
  }

  async openRouter(attempt, code) {
    let response, answer;
    try {
      response = await this.fetchImpl('https://openrouter.ai/api/v1/auth/keys', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: attempt.verifier, code_challenge_method: 'S256' }), redirect: 'error', signal: AbortSignal.timeout(20000) });
      answer = await response.json().catch(() => null);
    } catch { throw new HttpError(502, 'Jarvis could not reach OpenRouter to finish the sign-in. Check your connection and start again.'); }
    if (!response.ok || typeof answer?.key !== 'string' || !/^[\x21-\x7e]{8,4096}$/.test(answer.key))
      throw new HttpError(400, response.status === 403 ? 'OpenRouter did not accept the code. It works once and for ten minutes. Start again.' : 'OpenRouter could not finish the sign-in. Start again.');
    await this.vault.update(data => {
      data.connections.openrouter = { id: randomUUID(), method: 'openrouter', addedAt: new Date(this.now()).toISOString(), secret: this.vault.seal({ key: answer.key }) };
    });
  }
}
