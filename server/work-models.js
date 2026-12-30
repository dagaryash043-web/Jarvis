import { HttpError } from './store.js';
import { streamTarget } from './stream-target.js';
import { costOf } from './usage.js';

// Runs the task commands (/work, /resume, /research, /doc, /code and code tasks)
// with a cloud model. A returned function takes the same options as
// LocalModels.streamChat, so the task loop does not know which model it uses.

const refuse = text => { throw new HttpError(409, text); };

/** Throws a clear message when this connection cannot run tasks. */
export function checkTaskTarget(target, { tools = true } = {}) {
  if (target.kind === 'agent') refuse('The Codex agent plans and checks its own work. Send the request without this command, or choose another model.');
  if (target.kind === 'program') refuse('Claude Code on this PC only answers with text here and cannot run tasks. Connect Anthropic with an API key or choose another model.');
  if (target.kind === 'codex') refuse('This ChatGPT sign-in cannot use tools, so it cannot run tasks. Connect OpenAI again under Settings > Providers or choose another model.');
  if (!['openai', 'anthropic', 'responses'].includes(target.kind)) refuse('Choose a model with tool support for tasks.');
  if (tools && !target.supportsTools) refuse('This model cannot use tools, so it cannot work on a task. Choose another model.');
  return target;
}

/** A task continues with the model that began it. Its notes are private to it. */
export function checkSameModel(chat, recipient) {
  const previous = chat.messages.findLast(message => message.role === 'assistant' && message.work);
  if (previous && previous.privateTo !== recipient) {
    refuse('This task ran with ' + (previous.model || 'another model') + '. Select that model to resume it, or start a new task with /work.');
  }
}

/** What makes two targets the same model at the same place. */
export const targetId = target => JSON.stringify([target.kind, target.provider || '', target.baseUrl || '', target.model || '', !!target.subscription, target.authType || '', target.accountId || '']);

// ---------------------------------------------------------------------------
// Answers as JSON
// ---------------------------------------------------------------------------

// Providers accept only part of JSON Schema in strict mode. Lengths and
// counts go, because the callers check them anyway.
export function strictSchema(schema) {
  const { type, enum: choices, description, properties, items } = schema;
  return {
    type: type || (choices ? 'string' : 'object'),
    ...(description && { description }),
    ...(choices && { enum: choices }),
    ...(properties && { properties: Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, strictSchema(value)])),
      required: Object.keys(properties), additionalProperties: false }),
    ...(items && { items: strictSchema(items) })
  };
}

function fits(value, schema) {
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === 'object') {
    return !!value && typeof value === 'object' && !Array.isArray(value) && (schema.required || []).every(name => name in value) &&
      Object.entries(schema.properties || {}).every(([name, part]) => !(name in value) || fits(value[name], part));
  }
  if (schema.type === 'array') return Array.isArray(value) && value.every(item => fits(item, schema.items || {}));
  if (schema.type === 'integer') return Number.isInteger(value);
  return !schema.type || typeof value === schema.type;
}

// The end of the object that starts at `from`, or -1. Braces in strings do not count.
function objectEnd(text, from) {
  let depth = 0, quoted = false;
  for (let i = from; i < text.length; i++) {
    const sign = text[i];
    if (quoted) { if (sign === '\\') i++; else if (sign === '"') quoted = false; }
    else if (sign === '"') quoted = true;
    else if (sign === '{') depth++;
    else if (sign === '}' && !--depth) return i + 1;
  }
  return -1;
}

/** Finds the object in an answer that may have words or a code fence around it. */
export function findJson(text, schema) {
  const source = String(text || '').slice(0, 200000);
  for (let at = source.indexOf('{'), tries = 0; at !== -1 && tries < 50; at = source.indexOf('{', at + 1), tries++) {
    const end = objectEnd(source, at);
    if (end === -1) continue;
    try {
      const value = JSON.parse(source.slice(at, end));
      if (fits(value, schema)) return JSON.stringify(value);
    } catch { /* the next brace may start the answer */ }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------

export const PAUSE_REQUESTS = 60, PAUSE_COST = 2;

/** Ends a task without an error: the owner chose to stop here. */
export class TaskPause extends HttpError {
  constructor(message) { super(409, message); this.paused = true; }
}

/**
 * Counts the requests, tokens and cost of one task. Before a request that goes
 * past a limit it asks the owner, and each yes allows the same amount again.
 */
export class TaskMeter {
  constructor({ target, ask, onChange = () => {} }) {
    Object.assign(this, { ask, onChange, price: target.price, billed: !target.plan && !target.local });
    this.spent = { requests: 0, input: 0, output: 0, cost: null };
    this.nextRequests = PAUSE_REQUESTS;
    this.nextCost = PAUSE_COST;
    this.beforeRequest = this.beforeRequest.bind(this);
    this.onRound = this.onRound.bind(this);
  }

  async beforeRequest(signal) {
    const { spent } = this, costly = spent.cost !== null && spent.cost >= this.nextCost;
    if (costly || spent.requests >= this.nextRequests) {
      if (!await this.ask({ ...spent, reason: costly ? 'cost' : 'requests' }, signal)) {
        signal?.throwIfAborted();
        throw new TaskPause('Paused after ' + spent.requests + ' requests. Resume when you want to go on.');
      }
      this.nextRequests = spent.requests + PAUSE_REQUESTS;
      this.nextCost = (spent.cost || 0) + PAUSE_COST;
    }
    spent.requests++;
    this.onChange(spent);
  }

  onRound(part) {
    const { spent } = this, cost = !this.billed ? null : Number.isFinite(part.cost) ? part.cost : Number.isFinite(part.input) ? costOf(part, this.price) : null;
    for (const name of ['input', 'output']) if (part[name] > 0) spent[name] += Math.round(part[name]);
    if (cost !== null) spent.cost = (spent.cost || 0) + cost;
    this.onChange(spent);
  }
}

// ---------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------

const withPictures = (text, images) => [{ type: 'text', text }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))];

/**
 * `target` comes from resolveTarget. `refresh` resolves it again before each
 * pass, because a sign-in can run out during a long task. `pictures` belong to
 * the last message of the conversation.
 */
export function taskModel({ target, refresh, effort, meter, pictures }) {
  const id = targetId(target);
  return async function stream(opts) {
    const { systemPrompt = '', responseSchema: schema, signal, temperature, onUsage } = opts;
    const current = refresh ? await refresh() : target;
    if (targetId(current) !== id) refuse('The model or its connection changed. Review your settings before resuming.');
    signal?.throwIfAborted();
    let limited = false;
    const system = systemPrompt + (schema ? '\n\nReturn only one JSON object that matches this JSON Schema, without Markdown or other text.\n' + JSON.stringify(schema) : '');
    const messages = opts.messages.map(({ role, content, pictures: own }, index, all) => {
      const images = own || !schema && index === all.length - 1 && pictures;
      return { role, content: images && typeof content === 'string' ? withPictures(content, images) : content };
    });
    const request = {
      signal, temperature, beforeRequest: meter?.beforeRequest,
      onRound: part => { limited = part.limited === true; meter?.onRound(part); }
    };
    if (!schema) {
      const text = await streamTarget(current, { ...request, effort, maxTokens: opts.maxTokens, messages: [{ role: 'system', content: system }, ...messages],
        tools: opts.tools || [], executeTool: opts.executeTool, onToolStart: opts.onToolStart, onToolEnd: opts.onToolEnd, onDelta: opts.onDelta });
      onUsage?.({ limited, contextSize: current.info?.context });
      return text;
    }
    // A strict format where the provider takes one. Any other answer is read
    // tolerantly and asked for once more, never again.
    let text = '', extra = [], maxTokens = opts.maxTokens;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        text = await streamTarget(current, { ...request, effort: 'low', maxTokens, answerSchema: strictSchema(schema), tools: [],
          messages: [{ role: 'system', content: system }, ...messages, ...extra] });
      } catch (error) {
        if (error.code !== 'limit' || attempt) throw error;
        maxTokens *= 4;
        continue;
      }
      const found = findJson(text, schema);
      if (found) return found;
      if (limited) maxTokens *= 4;
      extra = [...(text.trim() ? [{ role: 'assistant', content: text.slice(0, 4000) }] : []),
        { role: 'user', content: 'That was not the requested JSON object. Send only the complete object that matches the schema.' }];
    }
    return text;
  };
}
