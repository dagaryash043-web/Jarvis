// Talking to model servers. Rules for today's models are in upstream/rules.js,
// requests, retries and streams in upstream/http.js.
export { LOCAL_DOWN_MESSAGE, UpstreamError } from './upstream/errors.js';
export { listModels, testConnection } from './upstream/models.js';
export { streamCompletion, streamOpenAiChat } from './upstream/openai.js';
export { streamAnthropicChat } from './upstream/anthropic.js';
export { streamCodexChat, streamResponsesChat } from './upstream/responses.js';
