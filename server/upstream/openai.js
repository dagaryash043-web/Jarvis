import { UpstreamError } from './errors.js';
import { aborted, ask, cutOff, declined, events, isStream, limitReached, readJson, streamFailure, target, usageMeter } from './http.js';
import { claudeVersion, needsResponses, officialOpenAi, openRouter, outputLimit, reasons, remembered, roughTokens, takesTemperature } from './rules.js';
import { runTools, toolInput } from './tools.js';
import { streamResponsesChat } from './responses.js';

function textFromDelta(delta) {
  if (!delta) return '';
  if (typeof delta.content === 'string') return delta.content;
  if (Array.isArray(delta.content)) return delta.content.map(part => (typeof part === 'string' ? part : part?.text || '')).join('');
  return typeof delta.text === 'string' ? delta.text : '';
}
const errorText = data => (typeof data?.error === 'string' ? data.error : typeof data?.error?.message === 'string' ? data.error.message : '');

const chatUsage = usage => ({
  input: usage?.prompt_tokens, output: usage?.completion_tokens,
  cached: usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens,
  reasoning: usage?.completion_tokens_details?.reasoning_tokens, cost: usage?.cost
});

// Thinking of the current round. Several providers want it back unchanged
// together with the tool results.
function thoughts() {
  const kept = {};
  return {
    kept,
    add(delta) {
      for (const name of ['reasoning_content', 'reasoning']) if (typeof delta?.[name] === 'string') kept[name] = (kept[name] || '') + delta[name];
      for (const part of Array.isArray(delta?.reasoning_details) ? delta.reasoning_details : []) {
        const list = kept.reasoning_details ||= [], last = list.at(-1);
        const field = part?.type === 'reasoning.text' ? 'text' : part?.type === 'reasoning.summary' ? 'summary' : '';
        if (field && last?.type === part.type && last.index === part.index) Object.assign(last, part, { [field]: (last[field] || '') + (part[field] || '') });
        else if (part) list.push({ ...part });
      }
    },
    // One form is enough, the most complete one first.
    back() {
      const name = ['reasoning_details', 'reasoning_content', 'reasoning'].find(field => kept[field]?.length);
      return name ? { [name]: kept[name] } : {};
    }
  };
}

function callCollector(local, turn) {
  const calls = new Map();
  return {
    add(parts) {
      for (const part of Array.isArray(parts) ? parts : []) {
        if (!part || typeof part !== 'object') continue;
        let index = Number.isInteger(part.index) ? part.index : local || part.id || !calls.size ? calls.size : [...calls.keys()].at(-1);
        // Some servers give every parallel call the same index.
        if (!local && part.id && calls.get(index)?.id && calls.get(index).id !== part.id) {
          index = [...calls].find(([, call]) => call.id === part.id)?.[0] ?? Math.max(...calls.keys()) + 1;
        }
        const current = calls.get(index) || { id: '', name: '', arguments: '' };
        if (typeof part.id === 'string' && part.id) current.id = part.id;
        const fn = part.function || {};
        if (typeof fn.name === 'string' && fn.name && (local || fn.name !== current.name)) current.name += fn.name;
        if (typeof fn.arguments === 'string') current.arguments += fn.arguments;
        else if (fn.arguments && typeof fn.arguments === 'object') current.arguments = JSON.stringify(fn.arguments);
        // Gemini keeps its thought signature here and refuses calls without it.
        if (!local && part.extra_content) current.extra_content = part.extra_content;
        calls.set(index, current);
      }
    },
    list: () => [...calls.values()].filter(call => call.name)
      .map((call, index) => ({ ...call, id: call.id || 'call_' + (local ? '' : turn + '_') + index, arguments: call.arguments || '{}' }))
  };
}

async function readChat(response, state, { to, turn, emit, meter }) {
  const thinking = thoughts(), calls = callCollector(to.local, turn);
  let content = '', finish = '', ended = false, usage;
  const say = text => { if (!text) return; content += text; state.started = true; emit(text); };
  const fail = data => { if (errorText(data)) throw to.local ? new UpstreamError(errorText(data)) : streamFailure(data, to); };
  try {
    if (!isStream(response)) {
      const data = await readJson(response, to);
      fail(data);
      const choice = data?.choices?.[0], message = choice?.message || {};
      say(textFromDelta(message) || (typeof choice?.text === 'string' ? choice.text : ''));
      thinking.add(message);
      calls.add((Array.isArray(message.tool_calls) ? message.tool_calls : []).filter(Boolean)
        .map((call, index) => ({ ...call, index, function: { name: call.name, arguments: {}, ...call.function } })));
      ({ usage } = data || {});
      finish = choice?.finish_reason || '';
      ended = true;
    } else for await (const data of events(response, to)) {
      if (data === 'done') { ended = true; break; }
      fail(data);
      const choice = data.choices?.[0];
      say(textFromDelta(choice?.delta));
      thinking.add(choice?.delta);
      calls.add(choice?.delta?.tool_calls);
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (data.usage) ({ usage } = data);
    }
  } finally { meter.add({ ...chatUsage(usage), limited: finish === 'length' }); }
  const toolCalls = calls.list();
  const parsed = toolCalls.map(call => ({ ...call, input: toolInput(call.arguments) }));
  if (to.local) {
    if (finish === 'length' && parsed.length) throw limitReached(to);
    return { content, toolCalls: parsed, thoughts: {} };
  }
  // Never run a step whose input was cut off.
  if (finish === 'length' && (parsed.length ? parsed.some(call => !call.input) : !content)) throw limitReached(to);
  if (!ended && !finish) throw cutOff(to);
  if (finish === 'content_filter' && !content && !parsed.length) throw declined(to);
  return { content, toolCalls: parsed, thoughts: thinking.back() };
}

// Same fields in the same order as ever for servers on this PC.
const localBody = ({ model, temperature, maxTokens }, messages, tools) => ({
  model, messages, temperature, max_tokens: maxTokens, stream: true, ...(tools.length && { tools, tool_choice: 'auto' })
});

function cloudBody({ baseUrl, model, temperature, maxTokens, effort, info, answerSchema }, messages, tools, off) {
  const known = reasons(model, info), think = !!effort && known !== false && !off.has('effort');
  const limit = outputLimit({ maxTokens, effort, thinks: known === true && !off.has('room'), output: info?.output, context: info?.context,
    used: info?.context ? roughTokens([messages, tools]) : 0 });
  const newer = officialOpenAi(baseUrl) ? !off.has('max_completion_tokens') : off.has('max_tokens') && !off.has('max_completion_tokens');
  const router = openRouter(baseUrl);
  const list = off.has('echo') ? messages.map(({ reasoning, reasoning_content, reasoning_details, ...message }) => message)
    : off.has('pad') ? messages.map(message => (message.role === 'assistant' ? { reasoning_content: '', ...message } : message)) : messages;
  return {
    model, messages: list,
    ...(temperature !== undefined && !off.has('temperature') && takesTemperature(model, info, think) && { temperature }),
    [newer ? 'max_completion_tokens' : 'max_tokens']: limit,
    stream: true,
    ...(!off.has('usage') && { stream_options: { include_usage: true } }),
    ...(think && (router ? { reasoning: { effort } } : { reasoning_effort: effort })),
    ...(router && claudeVersion(model) !== null && !off.has('cache') && (tools.length || messages.length > 2) && { cache_control: { type: 'ephemeral' } }),
    ...(answerSchema && !off.has('format') && { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: answerSchema } } }),
    ...(tools.length && { tools, ...(!off.has('choice') && { tool_choice: 'auto' }) })
  };
}

/**
 * Streams a chat reply from an OpenAI-compatible endpoint, optionally running a
 * tool-calling loop. Tool callbacks receive the tool name and a short summary.
 */
export async function streamOpenAiChat(options) {
  const { baseUrl, apiKey = '', model, messages, maxTokens, info, headers, signal, onDelta, onUsage, onTurn, maxTurns, tools = [], executeTool } = options;
  const to = target({ url: baseUrl + '/chat/completions', baseUrl, model, secret: apiKey, auth: apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
    headers, signal, maxTokens, before: options.beforeRequest, chat: true, unsure: reasons(model, info) === undefined });
  const hasTools = Array.isArray(tools) && tools.length > 0 && typeof executeTool === 'function';
  if (!to.local && (remembered(to).has('chat') || hasTools && needsResponses(baseUrl, model))) return streamResponsesChat(options);
  const working = messages.map(message => ({ role: message.role, content: message.content }));
  const meter = usageMeter(onUsage, options.onRound);
  let full = '';
  const emit = chunk => { full += chunk; onDelta?.(chunk); };
  let previousFailure;
  try {
    for (let turn = 1; ; turn++) {
      if (signal?.aborted) throw aborted();
      onTurn?.(turn);
      const allowTools = hasTools && (!maxTurns || turn < maxTurns), offered = allowTools ? tools : [];
      // A local assistant may send progress text before a tool call. Wait for
      // the round boundary in that case. Plain chat continues to stream.
      const separate = to.local && allowTools;
      let result;
      try {
        result = await ask(to, {
          build: off => (to.local ? localBody(options, working, offered) : cloudBody(options, working, offered, off)),
          read: (response, state) => readChat(response, state, { to, turn, emit: separate ? () => {} : emit, meter })
        });
      } catch (error) {
        if (error?.code === 'responses' && turn === 1) return await streamResponsesChat({ ...options, onTurn: n => { if (n > 1) onTurn?.(n); } });
        throw error;
      }
      if (!result.toolCalls.length || !allowTools) {
        if (separate && result.content) emit(result.content);
        break;
      }
      if (separate && result.content) options.onProgress?.(result.content);
      working.push({
        role: 'assistant', content: result.content || '', ...result.thoughts,
        tool_calls: result.toolCalls.map(call => ({ id: call.id, type: 'function',
          function: { name: call.name, arguments: call.arguments || '{}' }, ...(call.extra_content && { extra_content: call.extra_content }) }))
      });
      for (const { call, text, failed } of await runTools(result.toolCalls, options)) {
        if (to.local && failed) {
          // Break a failing cycle without imposing a limit on useful work.
          const repeated = previousFailure?.name === call.name && previousFailure.text === text;
          const count = repeated ? previousFailure.count + 1 : 1;
          if (count >= 3) throw new UpstreamError('The same tool failed three times without progress. Check the last failed step and try a different input.');
          previousFailure = { name: call.name, text, count };
        } else previousFailure = undefined;
        working.push({ role: 'tool', tool_call_id: call.id, content: text });
      }
    }
  } finally { meter.report(); }
  return full;
}

/** One reply without tools. Resolves with the full text. */
export const streamCompletion = options => streamOpenAiChat({ ...options, tools: [] });
