import { hostOf, tooLong } from './errors.js';

// What today's models accept. Sources, read in December 2026:
// platform.claude.com/docs (thinking configuration, effort, errors) and
// developers.openai.com/api/docs (reasoning, chat completions, model pages).

// claude-opus-4-7 is 4.07, claude-3-5-sonnet 3.05. A Claude without a number,
// such as claude-sonnet-latest, counts as the newest.
export function claudeVersion(model) {
  const text = String(model || '').toLowerCase();
  if (!text.includes('claude')) return null;
  const match = /claude-(?:[a-z]+-)?(\d+)(?:[-.](\d{1,2})(?!\d))?/.exec(text);
  return match ? Number(match[1]) + Number(match[2] || 0) / 100 : Infinity;
}

const bare = model => String(model || '').toLowerCase().split('/').pop();
const openAiReasoning = name => /^(?:o\d|gpt-(?:[5-9]|\d\d|oss)|codex)/.test(name) && !/^gpt-5[\d.]*-chat/.test(name);

// true, false, or undefined when nobody knows.
export function reasons(model, info) {
  if (typeof info?.reasoning === 'boolean') return info.reasoning;
  const claude = claudeVersion(model), name = bare(model);
  if (claude !== null) return claude >= 3.07;
  if (openAiReasoning(name)) return true;
  if (/^(?:gpt-|chatgpt-)/.test(name)) return false;
  if (/^gemini-/.test(name)) return !/^gemini-(?:1|2\.0)/.test(name);
  return /reason|think|qwq|magistral|-r1\b/.test(name) || undefined;
}

// Claude 4.7 and later take only the default temperature, older ones only
// without thinking. OpenAI's reasoning models refuse it as well.
export function takesTemperature(model, info, thinking) {
  if (info?.temperature === false) return false;
  const claude = claudeVersion(model);
  if (claude !== null) return claude < 4.07 && !thinking;
  return info?.temperature === true || !openAiReasoning(bare(model));
}

// How a Claude model is told to think:
// adaptive = by itself, budget = with a number of tokens, on = always does.
export function claudeThinking(model, info) {
  const version = claudeVersion(model);
  if (version === null) return { mode: info?.reasoning ? 'on' : 'none', effort: !!info?.reasoning, output: info?.output };
  const opus45 = version === 4.05 && /opus/i.test(model);
  return {
    mode: version >= 5 ? 'on' : version >= 4.06 ? 'adaptive' : version >= 3.07 ? 'budget' : 'none',
    effort: version >= 4.06 || opus45,
    output: info?.output || (version >= 4.06 ? 128000 : version >= 4.05 ? 64000 : version >= 4 ? 32000 : version >= 3.07 ? 64000 : version >= 3.05 ? 8192 : 4096)
  };
}

export const BUDGET = { low: 2048, medium: 8192, high: 16000 };
const ROOM = { low: 8000, medium: 16000, high: 32000 };
// Hidden thinking counts towards the output limit, so a limit meant for the
// answer alone would cut the answer off. This is a ceiling, not a target.
export function outputLimit({ maxTokens, effort, thinks, room, output, context, used = 0 }) {
  const answer = Math.max(1, Number(maxTokens) || 2048), most = output || Infinity;
  if (!thinks) return Math.min(answer, most);
  const left = context ? context - used - 500 : Infinity;
  return Math.max(Math.min(answer, most), Math.min(answer + (room ?? ROOM[effort] ?? ROOM.high), most, left));
}
// A careful token estimate. Pictures are left out, their bytes say nothing.
export const roughTokens = value => Math.ceil((JSON.stringify(value, (key, item) =>
  (typeof item === 'string' && ['url', 'data', 'image_url'].includes(key) ? '' : item)) || '').length / 3);

export const officialOpenAi = baseUrl => /^api\.openai\.com$/.test(hostOf(baseUrl));
export const openRouter = baseUrl => /(?:^|\.)openrouter\.ai$/.test(hostOf(baseUrl));
// OpenAI's current reasoning models call functions only through Responses.
export const needsResponses = (baseUrl, model) => officialOpenAi(baseUrl) && openAiReasoning(bare(model));

// ---------------------------------------------------------------------------
// Learning from a refusal: which optional field did the server name?
// ---------------------------------------------------------------------------

const learned = new Map();
const key = target => target.baseUrl + '\n' + target.model;
export const remembered = target => learned.get(key(target)) || new Set();
export function remember(target, names) {
  if (!names.size) return;
  learned.set(key(target), new Set([...remembered(target), ...names]));
  if (learned.size > 500) learned.delete(learned.keys().next().value);
}

const LIMITS = ['max_tokens', 'max_completion_tokens', 'max_output_tokens'];
const OPTIONAL = {
  temperature: [/temperature/i, body => 'temperature' in body],
  format: [/response_format|json_schema|structured output|output_config\.format|text\.format|\bschema\b/i, body => body.response_format || body.text?.format || body.output_config?.format],
  effort: [/effort|output_config|reasoning|does not support think/i, body => body.reasoning_effort || body.reasoning || body.output_config?.effort],
  thinking: [/thinking/i, body => body.thinking],
  cache: [/cache_control/i, body => body.cache_control],
  usage: [/stream_options|include_usage/i, body => body.stream_options],
  include: [/\binclude\b|encrypted/i, body => body.include],
  choice: [/tool_choice|tool choice/i, body => body.tool_choice === 'auto'],
  limit: [/max_(?:completion_|output_)?tokens|output tokens/i, body => LIMITS.some(name => name in body)]
};
const REFUSED = /unsupported|not supported|unrecogni[sz]ed|unknown|unexpected|not permitted|not allowed|extra|deprecated/i;

// Chat servers have an old and a new name for the limit. Claude has one.
function limitChange(body, text, off, { answer, chat }) {
  const field = LIMITS.find(name => name in body), refused = REFUSED.test(text);
  if (field === 'max_tokens' && chat && !off.has('max_tokens') && (refused || /max_completion_tokens/.test(text))) return 'max_tokens';
  if (field === 'max_completion_tokens' && !off.has('max_completion_tokens') && refused) return 'max_completion_tokens';
  if (field === 'max_output_tokens' && refused) return 'limit';
  return body[field] > answer && !off.has('room') ? 'room' : null;
}

// The name of the change to try, or null when the refusal is about something
// else. Every change is tried once at most.
export function refusedField(status, info, body, off, to) {
  const text = info.path + ' ' + info.message + ' ' + info.code;
  // The limit for thinking may be what did not fit next to a long chat.
  if (tooLong(status, info)) return LIMITS.some(name => body[name] > to.answer) && !off.has('room') ? 'room' : null;
  const replies = (body.messages || []).filter(message => message.role === 'assistant');
  if (/reasoning_content/.test(text) && /must|missing|required/i.test(text) && !off.has('pad') && replies.some(message => !('reasoning_content' in message))) return 'pad';
  const inMessages = /^\W*(?:body\.)?(?:messages?|input)\W{0,2}\d/.test(info.path || info.message);
  const echoed = replies.some(message => message.reasoning_content || message.reasoning || message.reasoning_details);
  if (echoed && !off.has('echo') && /reasoning/.test(text) && (inMessages || !OPTIONAL.effort[1](body))) return 'echo';
  if (inMessages) return null;
  for (const part of [info.path, info.message]) {
    const named = Object.entries(OPTIONAL)
      .map(([name, [pattern, sent]]) => ({ name, at: !off.has(name) && sent(body) ? part.search(pattern) : -1 }))
      .filter(entry => entry.at >= 0).sort((a, b) => a.at - b.at);
    for (const { name } of named) {
      const change = name === 'limit' ? limitChange(body, text, off, to) : name;
      if (change) return change;
    }
  }
  // Some servers only say "bad request". Thinking and a fixed answer format
  // are what Jarvis sends without knowing that the model has them.
  if (!off.has('format') && OPTIONAL.format[1](body)) return 'format';
  return to.unsure && !off.has('effort') && OPTIONAL.effort[1](body) ? 'effort' : null;
}
