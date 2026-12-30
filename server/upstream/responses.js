import { aborted, ask, cutOff, declined, events, isStream, limitReached, readJson, streamFailure, target, usageMeter } from './http.js';
import { UpstreamError } from './errors.js';
import { openRouter, outputLimit, reasons, roughTokens, takesTemperature } from './rules.js';
import { runTools, toolInput } from './tools.js';

const GROUP = 'jarvis';

function responsesInput(messages) {
  const instructions = [], input = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    const parts = (Array.isArray(message?.content) ? message.content : [{ type: 'text', text: message?.content }])
      .filter(part => (part?.type === 'text' ? typeof part.text === 'string' && part.text.trim() : part?.type === 'image_url' && part.image_url?.url));
    if (!parts.length) continue;
    if (message.role === 'system') {
      instructions.push(...parts.map(part => part.text).filter(Boolean));
      continue;
    }
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    input.push({ type: 'message', role, content: parts.map(part => (part.type === 'image_url'
      ? { type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail || 'auto' }
      : { type: role === 'assistant' ? 'output_text' : 'input_text', text: part.text })) });
  }
  return { instructions: instructions.join('\n\n'), input };
}

// Tokens from "Continue with ChatGPT" take functions only inside a group.
function responsesTools(tools, subscription) {
  const list = (Array.isArray(tools) ? tools : []).map(tool => tool?.function).filter(fn => fn && fn.name).map(fn => ({
    type: 'function', name: fn.name, description: fn.description || '',
    parameters: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object', properties: {} }, strict: false
  }));
  return subscription && list.length ? [{ type: 'namespace', name: GROUP, description: 'Tools of the Jarvis desktop assistant.', tools: list }] : list;
}

const responsesUsage = usage => ({
  input: usage?.input_tokens, output: usage?.output_tokens, cached: usage?.input_tokens_details?.cached_tokens,
  reasoning: usage?.output_tokens_details?.reasoning_tokens, cost: usage?.cost
});

function responsesBody({ baseUrl, model, temperature, maxTokens, effort, info, subscription, answerSchema }, { instructions, input }, { tools, answerOnly }, off) {
  const known = reasons(model, info), think = !!effort && known !== false && !off.has('effort');
  return {
    model,
    ...(instructions && { instructions }),
    input,
    stream: true,
    // Nothing is kept at the provider. The thinking travels encrypted instead.
    store: false,
    ...(known && !off.has('include') && { include: ['reasoning.encrypted_content'] }),
    ...(think && { reasoning: { effort } }),
    ...(!subscription && !off.has('limit') && { max_output_tokens: outputLimit({ maxTokens, effort, thinks: known === true && !off.has('room'),
      output: info?.output, context: info?.context, used: info?.context ? roughTokens([instructions, tools, input]) : 0 }) }),
    ...(!subscription && temperature !== undefined && !off.has('temperature') && takesTemperature(model, info, think) && { temperature }),
    ...(answerSchema && !off.has('format') && { text: { format: { type: 'json_schema', name: 'answer', strict: true, schema: answerSchema } } }),
    ...(openRouter(baseUrl) && /claude/i.test(model) && !off.has('cache') && { cache_control: { type: 'ephemeral' } }),
    ...(tools.length && { tools, ...(answerOnly ? { tool_choice: 'none' } : !off.has('choice') && { tool_choice: 'auto' }) })
  };
}

const itemText = item => (item?.type === 'message' && Array.isArray(item.content) ? item.content : []).map(part => part?.text || part?.refusal || '').join('');

async function readResponses(response, state, { to, emit, meter }) {
  const items = new Map();
  let content = '', result;
  const say = text => { if (typeof text !== 'string' || !text) return; content += text; state.started = true; emit(text); };
  try {
    if (!isStream(response)) result = await readJson(response, to);
    else for await (const data of events(response, to)) {
      if (data === 'done') break;
      const { type } = data;
      if (type === 'response.output_text.delta' || type === 'response.refusal.delta') say(data.delta);
      else if (type === 'response.output_item.done' && data.item) items.set(data.output_index ?? items.size, data.item);
      else if (type === 'response.failed' || type === 'error' || !type && data.error) {
        result = data.response;
        throw streamFailure(data, to);
      } else if (type === 'response.completed' || type === 'response.incomplete') { result = data.response || {}; break; }
    }
  } finally { meter.add({ ...responsesUsage(result?.usage), limited: result?.status === 'incomplete' }); }
  // Only response.completed or response.incomplete says that this is all.
  if (!result) throw cutOff(to);
  if (result.error || result.status === 'failed') throw streamFailure({ response: result }, to);
  const output = items.size ? [...items].sort((a, b) => a[0] - b[0]).map(([, item]) => item) : Array.isArray(result.output) ? result.output : [];
  if (!content) say(output.map(itemText).filter(Boolean).join('\n\n') || result.output_text);
  const calls = output.filter(item => item?.type === 'function_call' && item.name);
  if (result.status === 'incomplete') {
    if (result.incomplete_details?.reason === 'content_filter') { if (!content) throw declined(to); }
    else if (calls.length || !content) throw limitReached(to);
    return { output, toolCalls: [] };
  }
  return { output, toolCalls: calls.map(item => ({ id: item.call_id || item.id, name: item.name, input: toolInput(item.arguments), namespace: item.namespace })) };
}

// The server keeps nothing, so every item goes back as it came. Thinking
// without its encrypted text would be a reference to something not saved.
function returned(output) {
  if (output.every(item => item?.type !== 'reasoning' || item.encrypted_content)) return output;
  return output.filter(item => item?.type !== 'reasoning').map(({ id, ...item }) => item);
}

/** Streams a reply from an OpenAI Responses endpoint, with function tools over several rounds. */
export async function streamResponsesChat(options) {
  const { baseUrl, apiKey = '', subscription = false, model, messages, info, maxTokens, headers, signal, onDelta, onUsage, onTurn, maxTurns, executeTool } = options;
  const to = target({ url: baseUrl.replace(/\/+$/, '') + '/responses', baseUrl, model, secret: apiKey, signIn: subscription, headers, signal, maxTokens, before: options.beforeRequest,
    auth: apiKey ? { Authorization: 'Bearer ' + apiKey } : {}, unsure: reasons(model, info) === undefined });
  const start = responsesInput(messages), tools = typeof executeTool === 'function' ? responsesTools(options.tools, subscription) : [];
  const meter = usageMeter(onUsage, options.onRound);
  let full = '';
  const emit = chunk => { full += chunk; onDelta?.(chunk); };
  try {
    for (let turn = 1; ; turn++) {
      if (signal?.aborted) throw aborted();
      onTurn?.(turn);
      const answerOnly = !!maxTurns && turn >= maxTurns;
      const result = await ask(to, {
        build: off => responsesBody(options, start, { tools, answerOnly }, off),
        read: (response, state) => readResponses(response, state, { to, emit, meter })
      });
      if (!result.toolCalls.length || !tools.length || answerOnly) break;
      const results = await runTools(result.toolCalls, options);
      start.input.push(...returned(result.output), ...results.map(({ call, text }) => ({ type: 'function_call_output', call_id: call.id, output: text })));
    }
  } finally { meter.report(); }
  return full;
}

/**
 * Best-effort ChatGPT account adapter using the Codex responses backend and an
 * OAuth access token. OpenAI can change this private backend at any time.
 */
export async function streamCodexChat({ token, accountId, model, messages, signal, onDelta }) {
  const baseUrl = (process.env.JARVIS_CODEX_BASE_URL || 'https://chatgpt.com/backend-api/codex').replace(/\/+$/, '');
  const { instructions, input } = responsesInput(messages.filter(message => typeof message?.content === 'string'));
  const name = model || process.env.JARVIS_CHATGPT_MODEL || 'gpt-6.2-sol';
  const to = target({ url: baseUrl + '/responses', baseUrl, model: name, secret: token, signIn: true, signal, name: 'ChatGPT',
    headers: accountId ? { 'chatgpt-account-id': accountId } : {},
    auth: { Authorization: 'Bearer ' + token, originator: 'codex_cli_rs', 'User-Agent': 'codex_cli_rs/0.0.0 (Jarvis)' } });
  let full = '';
  try {
    await ask(to, {
      build: () => ({ model: name, instructions: instructions || 'You are Jarvis, a helpful desktop assistant.', input, stream: true, store: false }),
      read: (response, state) => readResponses(response, state, { to, meter: usageMeter(), emit: chunk => { full += chunk; onDelta?.(chunk); } })
    });
  } catch (error) {
    if (error instanceof UpstreamError && [401, 403].includes(error.upstreamStatus)) {
      error.message += ' Your ChatGPT sign-in may have expired. Reconnect it in Settings > Accounts.';
    }
    throw error;
  }
  return full;
}
