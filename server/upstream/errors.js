import { isLocalUrl } from '../store.js';

export const LOCAL_DOWN_MESSAGE =
  'Local model is not running - start it or choose another model in Settings';

// status is what Jarvis answers its own page with. upstreamStatus is what the
// provider sent, code says what went wrong: key, credit, forbidden, model,
// context, rate, server, network, timeout, cut, declined, limit or request.
export class UpstreamError extends Error {
  constructor(message, { status = 502, code, upstreamStatus, retry = false, wait } = {}) {
    super(message);
    this.status = status;
    if (code) this.code = code;
    if (upstreamStatus) this.upstreamStatus = upstreamStatus;
    this.retry = retry;
    if (wait !== undefined) this.wait = wait;
  }
}

const NAMES = [
  ['openai.com', 'OpenAI'], ['anthropic.com', 'Anthropic'], ['googleapis.com', 'Google Gemini'], ['openrouter.ai', 'OpenRouter'],
  ['deepseek.com', 'DeepSeek'], ['groq.com', 'Groq'], ['mistral.ai', 'Mistral'], ['x.ai', 'xAI'], ['together.xyz', 'Together AI'],
  ['together.ai', 'Together AI'], ['fireworks.ai', 'Fireworks AI'], ['cerebras.ai', 'Cerebras'], ['perplexity.ai', 'Perplexity'],
  ['moonshot.ai', 'Moonshot AI'], ['moonshot.cn', 'Moonshot AI'], ['huggingface.co', 'Hugging Face'], ['nvidia.com', 'NVIDIA'],
  ['azure.com', 'Azure'], ['chatgpt.com', 'ChatGPT']
];
export function hostOf(baseUrl) {
  try { return new URL(baseUrl).host.toLowerCase(); } catch { return ''; }
}
export function serverName(baseUrl) {
  const host = hostOf(baseUrl), bare = host.replace(/:\d+$/, '');
  return NAMES.find(([end]) => bare === end || bare.endsWith('.' + end))?.[1] || host || 'The model server';
}

// Servers sometimes repeat the key, or part of it, in their error text.
export function hide(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) if (typeof secret === 'string' && secret.length > 3) out = out.split(secret).join('[hidden]');
  return out.replace(/\bBearer\s+[^\s"',]+/gi, '[hidden]')
    .replace(/\b(?:(?:sk|pk|rk|gsk|xai|csk|nvapi|hf|r8|pplx|fw|tgp|oaiapp)[-_]|AIza|ya29\.|eyJ)[-_.A-Za-z0-9*]{6,}/g, '[hidden]');
}

export function describeNetworkError(error, baseUrl) {
  if (isLocalUrl(baseUrl)) return LOCAL_DOWN_MESSAGE;
  const name = serverName(baseUrl);
  if (error?.name === 'AbortError') return name + ' took too long to answer. Try again or choose another model.';
  const cause = String(error?.cause?.code || 'network error').slice(0, 60);
  return 'Could not reach ' + name + ' (' + cause + '). Check the internet connection and the server address in Settings.';
}

const parse = text => { try { return JSON.parse(text); } catch { return undefined; } };
const word = value => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');

// Reads the usual error shapes: OpenAI, Anthropic, OpenRouter (with the text
// of the provider behind it), FastAPI, Google and plain text.
export function errorInfo(text) {
  let data = typeof text === 'string' ? parse(text) : text;
  if (Array.isArray(data)) data = data[0];
  if (!data || typeof data !== 'object') {
    const plain = word(data) || (typeof text === 'string' ? text : '');
    return { message: /^\s*</.test(plain) ? '' : plain, code: '', path: '' };
  }
  const nested = data.response?.error ?? data.error ?? data.errors?.[0] ?? data;
  const error = nested && typeof nested === 'object' ? nested : { message: word(nested) };
  const issues = Array.isArray(data.detail) ? data.detail : Array.isArray(error.detail) ? error.detail : [];
  const raw = error.metadata?.raw;
  const inner = raw ? errorInfo(typeof raw === 'string' ? raw : JSON.stringify(raw)) : { message: '', code: '', path: '' };
  const message = [word(error.message) || word(data.message) || word(data.detail) || issues.map(issue => word(issue?.msg)).join('; '), inner.message]
    .filter((part, index, all) => part && all.indexOf(part) === index).join(' ');
  return {
    message,
    code: [error.details?.error_code, error.code, error.type, error.metadata?.error_type, inner.code].map(word).filter(Boolean).join(' '),
    path: word(error.param) || issues.map(issue => (Array.isArray(issue?.loc) ? issue.loc.join('.') : '')).join(' ').trim() || inner.path
  };
}

export const tooLong = (status, { message, code }) => status === 413 ||
  /context_length_exceeded|string_above_max_length|request_too_large/.test(code) ||
  (!status || status === 400 || status === 422) && /context[ _-](?:length|window|size)|prompt is too long|input (?:is|was) too long|input token count|request too large/i.test(message);
const outOfCredit = ({ message, code }) => /insufficient_quota|billing|enforced_spend_limit|insufficient_(?:credits|balance|funds)/.test(code) ||
  /credit balance is too low|insufficient (?:credits|balance|funds)|exceeded your current quota/i.test(message);
const noModel = (status, { message, code }) => status === 404 || /model_not_found/.test(code) ||
  /not a valid model|model\b.{0,120}\b(?:does not exist|not found)/i.test(message);

const duration = ms => (ms < 90000 ? Math.max(1, Math.ceil(ms / 1000)) + ' seconds' : ms < 5400000 ? Math.ceil(ms / 60000) + ' minutes' : Math.ceil(ms / 3600000) + ' hours');

// What a failed request means and what the owner can do about it.
export function failure(status, info, { name, model, secrets, signIn, hasKey = true, wait }, retry = false) {
  const detail = hide(info.message, secrets).replace(/\s+/g, ' ').trim().slice(0, 240);
  const says = detail ? ' ' + name + ' says: ' + detail.replace(/[.\s]*$/, '.') : '';
  const http = status ? ' (HTTP ' + status + ')' : '';
  const make = (code, text, more = says, own = 502) =>
    new UpstreamError(text + more + http, { code, upstreamStatus: status, status: own, retry, wait });
  if (/subscription_sharing_usage_limit/.test(info.code)) {
    return make('rate', 'Your ChatGPT plan limit is reached. See https://chatgpt.com/settings/usage or choose another model.', '');
  }
  if (/subscription_sharing_user_not_eligible|chatpass_v2/.test(info.code)) {
    return make('forbidden', 'This ChatGPT account cannot use its plan here. Choose another account, an API key or another model.', '');
  }
  if (status === 401) {
    return make('key', !hasKey ? name + ' needs an API key. Add it in Settings.' : signIn
      ? name + ' no longer accepts this sign-in. Sign in again in Settings.'
      : name + ' did not accept the API key. Check the key in Settings.', '');
  }
  if (tooLong(status, info)) {
    return make('context', 'This chat is too long for ' + (model || 'this model') +
      '. Start a new chat, remove large attachments or choose a model with a larger context.', '', 400);
  }
  if (status === 402 || outOfCredit(info)) return make('credit', name + ' has no credit left for this request. Add credit in your account there or choose another model.');
  if (status === 403) return make('forbidden', name + ' does not allow this request. Check what the key may do or choose another model.');
  if (noModel(status, info)) return make('model', name + ' could not find the model "' + (model || '') + '". Choose another model or check the server address in Settings.');
  if (status === 429) return make('rate', name + ' is limiting requests. Try again in ' + (wait ? duration(wait) : 'a minute') + ' or choose another model.');
  if (status === 408 || status >= 500) return make('server', name + ' has a problem right now. Try again in a few minutes or choose another model.');
  if (!status) return make('server', name + ' could not finish the answer.', says || ' Try again or choose another model.');
  return make('request', name + ' did not accept the request.', says || ' Try again or choose another model.');
}

// Local servers keep the text they always had.
export function localFailure(response, body) {
  const detail = body.replace(/\s+/g, ' ').slice(0, 500);
  return new UpstreamError('Model server returned HTTP ' + response.status + (response.statusText ? ' ' + response.statusText : '') + (detail ? ': ' + detail : ''));
}
