import * as upstream from './upstream.js';
import { HttpError } from './store.js';

// Sends a request to a cloud target from resolveTarget, whatever protocol it
// speaks, with its extra headers, model facts and usage counting.
export function streamTarget(target, request) {
  const { kind, baseUrl, model, headers, info, onUsage } = target, options = { ...request, baseUrl, model, headers, info, onUsage };
  if (kind === 'program') return target.stream(options);
  if (kind === 'anthropic') return upstream.streamAnthropicChat({ ...options, token: target.token, authType: target.authType });
  if (kind === 'codex') return upstream.streamCodexChat({ ...options, token: target.token, accountId: target.accountId });
  if (kind === 'responses' && upstream.streamResponsesChat) return upstream.streamResponsesChat({ ...options, apiKey: target.apiKey, subscription: target.subscription });
  if (target.subscription) throw new HttpError(409, 'This version of Jarvis cannot use a ChatGPT plan yet. Connect OpenAI with an API key.');
  return upstream.streamOpenAiChat({ ...options, apiKey: target.apiKey });
}
