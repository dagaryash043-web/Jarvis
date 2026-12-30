import { aborted, ask, cutOff, declined, events, isStream, limitReached, readJson, streamFailure, target, usageMeter } from './http.js';
import { BUDGET, claudeThinking, outputLimit, roughTokens, takesTemperature } from './rules.js';
import { runTools, toolInput } from './tools.js';

const CACHE = { type: 'ephemeral' };

const claudeTools = tools => (Array.isArray(tools) ? tools : []).map(tool => tool?.function).filter(fn => fn && fn.name).map(fn => ({
  name: fn.name,
  description: fn.description || '',
  input_schema: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object', properties: {} }
}));

// Images travel inside Jarvis in the OpenAI form. Anthropic names them
// differently and takes the bytes without the data URL prefix.
function claudePart(part) {
  if (part?.type === 'text' && part.text?.trim()) return { type: 'text', text: part.text };
  const image = part?.type === 'image_url' && /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/s.exec(part.image_url?.url || '');
  return image ? { type: 'image', source: { type: 'base64', media_type: image[1], data: image[2] } } : null;
}
const blocks = content => (Array.isArray(content) ? content : [{ type: 'text', text: content }]);

function claudeMessages(messages) {
  const system = [], list = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    const content = Array.isArray(message?.content) ? message.content.map(claudePart).filter(Boolean) : message?.content;
    if (Array.isArray(content) ? !content.length : typeof content !== 'string' || !content.trim()) continue;
    if (message.role === 'system') {
      system.push(...blocks(content).map(block => block.text).filter(Boolean));
      continue;
    }
    const role = message.role === 'assistant' ? 'assistant' : 'user', last = list.at(-1);
    if (last && last.role === role) {
      last.content = Array.isArray(last.content) || Array.isArray(content) ? [...blocks(last.content), ...blocks(content)] : last.content + '\n\n' + content;
    } else if (!list.length && role === 'assistant') continue;
    else list.push({ role, content });
  }
  // A request has to begin and, since Claude 4.6, end with the user.
  if (list.at(-1)?.role !== 'user') list.push({ role: 'user', content: '(continue)' });
  return { system: system.join('\n\n'), messages: list };
}

const claudeUsage = usage => ({
  // Claude counts cached input apart. Jarvis reports all input in one number.
  input: usage && (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
  output: usage?.output_tokens, cached: usage?.cache_read_input_tokens, reasoning: usage?.output_tokens_details?.thinking_tokens
});

const output = config => (Object.keys(config).length ? { output_config: config } : {});

function claudeBody({ model, temperature, maxTokens, effort, info, answerSchema }, { system, messages }, { tools, answerOnly }, off) {
  const rules = claudeThinking(model, info), wants = !!effort && !off.has('thinking');
  const budgeted = rules.mode === 'budget' && wants && !off.has('room') ? BUDGET[effort] : 0;
  const thinks = rules.mode === 'on' || rules.mode === 'adaptive' && wants || budgeted > 0;
  const limit = outputLimit({ maxTokens, effort, thinks: thinks && !off.has('room'), output: rules.output, context: info?.context,
    room: budgeted || undefined, used: info?.context ? roughTokens([system, tools, messages]) : 0 });
  // Room for the answer comes first, and a budget below 1024 is refused.
  const budget = budgeted && Math.min(budgeted, limit - Math.min(limit, Math.max(1, Number(maxTokens) || 2048)));
  const thinking = budget >= 1024 ? { type: 'enabled', budget_tokens: budget } : rules.mode === 'adaptive' && wants ? { type: 'adaptive' } : null;
  const cache = !off.has('cache') && (tools.length > 0 || messages.length > 1);
  return {
    model,
    max_tokens: limit,
    ...(Number.isFinite(temperature) && !off.has('temperature') && takesTemperature(model, info, !!thinking) && { temperature: Math.max(0, Math.min(1, temperature)) }),
    stream: true,
    ...(thinking && { thinking }),
    ...output({ ...(effort && rules.effort && !off.has('effort') && { effort }),
      ...(answerSchema && !off.has('format') && { format: { type: 'json_schema', schema: answerSchema } }) }),
    // The marker on the last tool keeps the tools cached when instructions
    // change, the one for the request moves along with the conversation.
    ...(cache && { cache_control: CACHE }),
    ...(system && { system }),
    // Tools stay in the request even when none may be used any more: thinking
    // blocks are only valid behind the same tools, instructions and messages.
    ...(tools.length && { tools: cache ? [...tools.slice(0, -1), { ...tools.at(-1), cache_control: CACHE }] : tools }),
    ...(tools.length && answerOnly && { tool_choice: { type: 'none' } }),
    messages
  };
}

async function readClaude(response, state, { to, emit, meter }) {
  const parts = new Map(), json = new Map();
  let stop = '', reason = '', ended = false, usage;
  const say = text => { if (!text) return; state.started = true; emit(text); };
  try {
    if (!isStream(response)) {
      const data = await readJson(response, to);
      if (data?.type === 'error' || data?.error) throw streamFailure(data, to);
      for (const [index, block] of (Array.isArray(data?.content) ? data.content : []).entries()) {
        parts.set(index, block);
        if (block?.type === 'text') say(block.text);
      }
      stop = data?.stop_reason || '';
      reason = data?.stop_details?.explanation || '';
      ({ usage } = data || {});
      ended = true;
    } else for await (const data of events(response, to)) {
      const { type, index, delta } = data, part = parts.get(index);
      if (type === 'error') throw streamFailure(data, to);
      if (type === 'message_start') usage = { ...data.message?.usage };
      else if (type === 'content_block_start') {
        parts.set(index, { ...data.content_block });
        if (data.content_block?.type === 'text') say(data.content_block.text);
      } else if (type === 'content_block_delta' && part) {
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') { part.text = (part.text || '') + delta.text; say(delta.text); }
        else if (delta?.type === 'input_json_delta') json.set(index, (json.get(index) || '') + (delta.partial_json || ''));
        else if (delta?.type === 'thinking_delta' && part.type === 'thinking') part.thinking = (part.thinking || '') + (delta.thinking || '');
        else if (delta?.type === 'signature_delta') part.signature = (part.signature || '') + (delta.signature || '');
      } else if (type === 'message_delta') {
        // These counts are totals so far, not steps.
        usage = { ...usage, ...Object.fromEntries(Object.entries(data.usage || {}).filter(([, value]) => value !== null)) };
        if (delta?.stop_reason) stop = delta.stop_reason;
        reason = delta?.stop_details?.explanation || reason;
      } else if (type === 'message_stop') { ended = true; break; }
    }
  } finally { meter.add({ ...claudeUsage(usage), limited: stop === 'max_tokens' }); }
  if (!ended && !stop) throw cutOff(to);
  if (stop === 'refusal') throw declined(to, reason);
  const content = [], toolCalls = [];
  for (const [index, part] of [...parts].sort((a, b) => a[0] - b[0])) {
    if (part?.type === 'text' && !part.text) continue;
    if (part?.type !== 'tool_use') { content.push(part); continue; }
    if (!part.name) continue;
    const input = json.get(index) ? toolInput(json.get(index)) : part.input || {};
    const id = part.id || 'toolu_' + index;
    content.push({ ...part, id, input: input || {} });
    toolCalls.push({ id, name: part.name, input });
  }
  // Input that ran into the limit may be incomplete, so nothing runs.
  const short = ['max_tokens', 'model_context_window_exceeded', 'schema_enforcement_failed'].includes(stop);
  if (short && (toolCalls.length || !content.some(part => part.type === 'text'))) throw limitReached(to);
  return { content, toolCalls };
}

export async function streamAnthropicChat(options) {
  const { baseUrl = 'https://api.anthropic.com/v1', token, authType = 'x-api-key', model, messages, maxTokens, headers, signal, onDelta, onUsage, onTurn, maxTurns, executeTool } = options;
  const base = baseUrl.replace(/\/+$/, ''), key = authType === 'x-api-key';
  const to = target({ url: base + '/messages', baseUrl: base, model, secret: token, signIn: !key, headers, signal, maxTokens, before: options.beforeRequest, auth: {
    'anthropic-version': '2023-06-01',
    ...(!token ? {} : key ? { 'x-api-key': token } : { Authorization: 'Bearer ' + token, 'anthropic-beta': 'oauth-2025-04-20' })
  } });
  const start = claudeMessages(messages), tools = typeof executeTool === 'function' ? claudeTools(options.tools) : [];
  const meter = usageMeter(onUsage, options.onRound);
  let full = '';
  const emit = chunk => { full += chunk; onDelta?.(chunk); };
  try {
    for (let turn = 1; ; turn++) {
      if (signal?.aborted) throw aborted();
      onTurn?.(turn);
      const answerOnly = !!maxTurns && turn >= maxTurns;
      const result = await ask(to, {
        build: off => claudeBody(options, start, { tools, answerOnly }, off),
        read: (response, state) => readClaude(response, state, { to, emit, meter })
      });
      if (!result.toolCalls.length || !tools.length || answerOnly) break;
      const results = await runTools(result.toolCalls, options);
      // The whole answer goes back untouched, with its thinking and signatures.
      start.messages.push({ role: 'assistant', content: result.content }, { role: 'user', content: results.map(({ call, text, failed }) =>
        ({ type: 'tool_result', tool_use_id: call.id, content: text, ...(failed && { is_error: true }) })) });
    }
  } finally { meter.report(); }
  return full;
}
