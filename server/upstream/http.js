import { setTimeout as delay } from 'node:timers/promises';
import { UpstreamError, describeNetworkError, errorInfo, failure, localFailure, hide, serverName, tooLong } from './errors.js';
import { isLocalUrl } from '../store.js';
import { refusedField, remember, remembered } from './rules.js';

const RETRIES = 2, LONGEST_WAIT = 20000;

export const aborted = () => new DOMException('Aborted', 'AbortError');

export function linkedSignal(signal, ms) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, ms);
  return {
    signal: controller.signal,
    answered: () => clearTimeout(timer),
    done() { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
  };
}

// Extra headers win over ours, but beta names are added to the list.
export function withHeaders(base, extra) {
  const headers = new Headers(base);
  for (const [name, value] of Object.entries(extra || {})) {
    if (value === undefined || value === null || value === '') continue;
    if (name.toLowerCase() === 'anthropic-beta' && headers.has(name)) headers.append(name, value);
    else headers.set(name, value);
  }
  return headers;
}

// Everything about one server that requests, retries and error texts need.
export function target({ url, baseUrl, model, secret, auth, headers, signal, signIn = false, maxTokens, unsure = false, chat = false, name, before }) {
  const extra = Object.fromEntries(Object.entries(headers || {}).filter(([, value]) => value !== undefined && value !== null));
  return {
    url, baseUrl, model, auth, extra, signal, signIn, unsure, chat, before,
    name: name || serverName(baseUrl), local: chat && isLocalUrl(baseUrl), hasKey: !!secret || Object.keys(extra).length > 0,
    answer: Math.max(1, Number(maxTokens) || 2048), secrets: [secret, ...Object.values(extra).map(String)].filter(Boolean)
  };
}

function waitFor(response) {
  const get = name => response.headers.get(name), ms = Number(get('retry-after-ms') ?? NaN);
  if (Number.isFinite(ms)) return Math.max(0, ms);
  const value = get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value), date = Date.parse(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

export function canRetry(status, info, wait, says) {
  if (wait > LONGEST_WAIT || says === 'false') return false;
  if (/insufficient_quota|billing|spend_limit|usage_limit_exceeded/.test(info.code)) return false;
  return says === 'true' || status === 408 || status === 409 || status === 429 || status >= 500;
}

async function send(to, body, link) {
  let headers;
  try {
    headers = withHeaders({ 'Content-Type': 'application/json', Accept: 'text/event-stream', ...to.auth }, to.extra);
  } catch {
    // The original text would contain the key.
    throw new UpstreamError(to.local ? describeNetworkError(null, to.baseUrl) : 'The key or a header for ' + to.name + ' contains characters that cannot be sent. Copy it again and save it in Settings.', { code: 'key' });
  }
  try {
    const response = await fetch(to.url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: link.signal });
    link.answered();
    return response;
  } catch (error) {
    const late = error?.name === 'AbortError';
    throw new UpstreamError(hide(describeNetworkError(error, to.baseUrl), to.secrets), { code: late ? 'timeout' : 'network', retry: !late });
  }
}

const lost = to => new UpstreamError('The connection to ' + to.name + ' was lost before the answer was complete. Try again.', { code: 'cut', retry: true });

/**
 * Sends one model request and reads its reply. `build(off)` returns the body
 * without the fields in `off`, `read(response, state)` consumes the answer and
 * sets state.started once text has reached the owner. Until then a busy or
 * broken server gets up to two more tries.
 */
export async function ask(to, { build, read }) {
  const off = new Set(to.local ? [] : remembered(to)), found = new Set();
  for (let retries = 0; ;) {
    if (!to.local && to.signal?.aborted) throw aborted();
    // A task counts its requests here and may first ask the owner to go on.
    if (to.before) {
      await to.before(to.signal);
      if (to.signal?.aborted) throw aborted();
    }
    const link = linkedSignal(to.signal, to.local ? 120000 : 290000), state = { started: false };
    let problem;
    try {
      const body = build(off);
      const response = await send(to, body, link);
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        if (to.local) throw localFailure(response, text);
        const info = errorInfo(text.slice(0, 200000)), { status } = response;
        if (to.chat && [400, 404].includes(status) && /v1\/responses|responses api/i.test(info.message)) {
          remember(to, new Set(['chat']));
          throw new UpstreamError(to.name + ' offers this model only through the Responses API.', { code: 'responses' });
        }
        const change = [400, 422].includes(status) && refusedField(status, info, body, off, to);
        if (change) {
          off.add(change);
          if (!tooLong(status, info)) found.add(change);
          continue;
        }
        const wait = waitFor(response);
        throw failure(status, info, { ...to, wait }, canRetry(status, info, wait, response.headers.get('x-should-retry')));
      }
      remember(to, found);
      return await read(response, state);
    } catch (error) {
      if (to.local) throw error;
      if (to.signal?.aborted) throw aborted();
      if (!(error instanceof UpstreamError) || !error.retry || state.started || retries >= RETRIES) throw error;
      problem = error;
    } finally {
      link.done();
    }
    const backoff = Math.min(8000, 500 * 2 ** retries++) * (0.75 + Math.random() / 2);
    await delay(problem.wait ?? backoff, undefined, { signal: to.signal }).catch(() => { throw aborted(); });
  }
}

export async function readJson(response, to) {
  let text;
  try { text = await response.text(); } catch (error) {
    if (to.local) throw new UpstreamError('The model server returned an unexpected response');
    throw lost(to);
  }
  try { return JSON.parse(text); } catch {
    throw new UpstreamError(to.local ? 'The model server returned an unexpected response' : to.name + ' returned an answer that Jarvis cannot read. Check the server address in Settings.', { code: 'request' });
  }
}
export const isStream = response => (response.headers.get('content-type') || '').includes('text/event-stream');

// Server-sent events as parsed objects. Lines, characters and events may be
// split anywhere. Unreadable events are skipped, "[DONE]" ends the stream.
export async function* events(response, to) {
  if (!response.body) throw to.local ? new UpstreamError('The model server returned an empty response') : lost(to);
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', data = [];
  try {
    for (let done = false; !done;) {
      let chunk;
      try { chunk = await reader.read(); } catch (error) {
        if (to.local) throw error;
        // Minutes of silence would only repeat, and every try is paid for.
        if (/TIMEOUT/.test(error?.cause?.code)) throw new UpstreamError(to.name + ' stopped answering. Try again, lower Thinking in Settings or choose another model.', { code: 'timeout' });
        throw lost(to);
      }
      done = chunk.done;
      buffer += done ? decoder.decode() + '\n\n' : decoder.decode(chunk.value, { stream: true });
      // A last \r may be half of a line end, so it waits for the next chunk.
      const lines = buffer.split(/\r\n|\n|\r(?!$)/);
      buffer = lines.pop();
      for (const line of lines) {
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        if (line || !data.length) continue;
        const text = data.join('\n').trim();
        data = [];
        if (text === '[DONE]') return yield 'done';
        let event;
        try { event = JSON.parse(text); } catch { continue; }
        if (event && typeof event === 'object') yield event;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

// A stream that ends without its last event was cut off.
export const cutOff = lost;

const STATUS = { server_error: 500, api_error: 500, overloaded_error: 529, rate_limit_error: 429, rate_limit_exceeded: 429, timeout_error: 504,
  authentication_error: 401, billing_error: 402, permission_error: 403, not_found_error: 404, invalid_request_error: 400,
  subscription_sharing_usage_unavailable: 503, subscription_sharing_user_unavailable: 503, provider_unavailable: 503 };
// An error that arrives inside a stream that began well.
export function streamFailure(event, to) {
  const info = errorInfo(event), codes = info.code.split(' ');
  const status = codes.map(code => STATUS[code] || (/^[45]\d\d$/.test(code) ? Number(code) : 0)).find(Boolean) || 0;
  return failure(status, info, to, canRetry(status, info, undefined, null));
}

export function limitReached(to) {
  return new UpstreamError(to.model + ' reached the output limit before the answer was complete. Raise Max tokens or lower Thinking in Settings and try again.', { code: 'limit', status: 400 });
}
export function declined(to, reason = '') {
  const detail = hide(reason, to.secrets).replace(/\s+/g, ' ').trim().slice(0, 200);
  return new UpstreamError(to.name + ' declined to answer this. Rephrase the request or choose another model.' + (detail ? ' Reason: ' + detail : ''), { code: 'declined', status: 400 });
}

// Adds up the rounds of one reply and reports them once.
export function usageMeter(onUsage, onRound) {
  const total = {};
  return {
    add(part) {
      for (const [name, value] of Object.entries(part)) if (Number.isFinite(value)) total[name] = (total[name] || 0) + value;
      try { onRound?.(part); } catch { /* counting must never break a reply */ }
    },
    report() {
      if (!onUsage || !Object.keys(total).length) return;
      const { input, output, cached, reasoning, cost } = total;
      try { onUsage({ input, output, cached, reasoning, cost }); } catch { /* counting must never break a reply */ }
    }
  };
}
