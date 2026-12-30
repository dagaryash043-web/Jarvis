// What Jarvis itself knows about providers. The catalogue (server/catalog.js)
// supplies names, models and prices. Protocols, special addresses, key pages and
// notes are decided here, because an API key follows them.

// How each client library in the catalogue talks to its server.
const PROTOCOLS = {
  '@ai-sdk/openai-compatible': 'openai',
  '@openrouter/ai-sdk-provider': 'openai',
  '@ai-sdk/groq': 'openai',
  '@ai-sdk/cerebras': 'openai',
  '@ai-sdk/togetherai': 'openai',
  '@ai-sdk/deepinfra': 'openai',
  '@ai-sdk/perplexity': 'openai',
  '@ai-sdk/mistral': 'openai',
  '@ai-sdk/xai': 'openai',
  'venice-ai-sdk-provider': 'openai',
  '@ai-sdk/openai': 'responses',
  '@ai-sdk/anthropic': 'anthropic',
  '@ai-sdk/amazon-bedrock/mantle': 'responses'
};
export function protocolOf(npm, shape) {
  const kind = PROTOCOLS[npm] || null;
  return shape === 'completions' && kind === 'responses' ? 'openai' : shape === 'responses' && kind === 'openai' ? 'responses' : kind;
}

const AZURE = resource => ({
  // The v1 address serves OpenAI models and those of other vendors alike.
  api: 'https://${' + resource + '}.openai.azure.com/openai/v1', kind: 'responses',
  route: route => route.npm === '@ai-sdk/anthropic'
    ? { api: 'https://${' + resource + '}.services.ai.azure.com/anthropic/v1', kind: 'anthropic' }
    : { api: 'https://${' + resource + '}.openai.azure.com/openai/v1', kind: route.shape === 'completions' || route.npm === '@ai-sdk/openai-compatible' ? 'openai' : 'responses' },
  note: 'Models run under the name of your own deployment. Name it like the model.'
});

// `api` and `kind` replace the catalogue's values for the whole provider.
// `route` decides for models that the catalogue sends elsewhere.
// `check` is an address that only answers to a valid key.
export const KNOWN = {
  openai: { api: 'https://api.openai.com/v1', kind: 'responses', popular: 1, note: 'GPT models, with an API key or your ChatGPT plan', keyUrl: 'https://platform.openai.com/api-keys' },
  anthropic: { api: 'https://api.anthropic.com/v1', kind: 'anthropic', popular: 2, note: 'Claude models', keyUrl: 'https://platform.claude.com/keys/api-keys' },
  google: { api: 'https://generativelanguage.googleapis.com/v1beta/openai', kind: 'openai', name: 'Google Gemini', popular: 3, note: 'Gemini models. The key has a free tier', keyUrl: 'https://aistudio.google.com/apikey' },
  openrouter: { api: 'https://openrouter.ai/api/v1', kind: 'openai', popular: 4, note: 'One account for hundreds of models, some of them free', keyUrl: 'https://openrouter.ai/settings/keys', check: 'https://openrouter.ai/api/v1/key' },
  xai: { api: 'https://api.x.ai/v1', kind: 'openai', name: 'xAI', popular: 5, note: 'Grok models', keyUrl: 'https://console.x.ai/team/default/api-keys' },
  groq: { api: 'https://api.groq.com/openai/v1', kind: 'openai', popular: 6, note: 'Very fast answers from open models', keyUrl: 'https://console.groq.com/keys' },
  mistral: { api: 'https://api.mistral.ai/v1', kind: 'openai', popular: 7, note: 'European models', keyUrl: 'https://console.mistral.ai/api-keys' },
  deepseek: { popular: 8, note: 'Low-cost reasoning models', keyUrl: 'https://platform.deepseek.com/api_keys' },
  ollama: { popular: 9, local: true, note: 'Models that run on this PC with Ollama' },
  lmstudio: { popular: 10, local: true, name: 'LM Studio', note: 'Models that run on this PC with LM Studio' },
  cerebras: { api: 'https://api.cerebras.ai/v1', kind: 'openai', note: 'Very fast answers from open models', keyUrl: 'https://cloud.cerebras.ai/platform' },
  togetherai: { api: 'https://api.together.ai/v1', kind: 'openai', note: 'Many open models', keyUrl: 'https://api.together.ai/settings/api-keys' },
  deepinfra: { api: 'https://api.deepinfra.com/v1/openai', kind: 'openai', note: 'Many open models', keyUrl: 'https://deepinfra.com/dash/keys' },
  'fireworks-ai': { note: 'Many open models', keyUrl: 'https://app.fireworks.ai/settings/users/api-keys' },
  perplexity: { api: 'https://api.perplexity.ai', kind: 'openai', note: 'Answers with web search', keyUrl: 'https://console.perplexity.ai/project/keys' },
  'perplexity-agent': { keyUrl: 'https://console.perplexity.ai/project/keys' },
  cohere: { api: 'https://api.cohere.ai/compatibility/v1', kind: 'openai', keyUrl: 'https://dashboard.cohere.com/api-keys' },
  venice: { api: 'https://api.venice.ai/api/v1', kind: 'openai', keyUrl: 'https://venice.ai/settings/api' },
  vercel: { api: 'https://ai-gateway.vercel.sh/v1', kind: 'openai', route: () => ({}), note: 'One key for models of many vendors', keyUrl: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys', check: 'https://ai-gateway.vercel.sh/v1/credits' },
  huggingface: { note: 'Open models through one account', keyUrl: 'https://huggingface.co/settings/tokens', check: 'https://huggingface.co/api/whoami-v2' },
  nvidia: { keyUrl: 'https://build.nvidia.com/settings/api-keys' },
  moonshotai: { note: 'Kimi models', keyUrl: 'https://platform.kimi.ai/console/api-keys' },
  zai: { note: 'GLM models', keyUrl: 'https://z.ai/manage-apikey/apikey-list' },
  alibaba: { note: 'Qwen models', keyUrl: 'https://bailian.console.alibabacloud.com/?tab=model#/api-key' },
  minimax: { keyUrl: 'https://platform.minimax.io/console/keys' },
  nebius: { keyUrl: 'https://tokenfactory.nebius.com' },
  siliconflow: { keyUrl: 'https://cloud.siliconflow.com/account/ak' },
  'novita-ai': { keyUrl: 'https://novita.ai/settings/key-management' },
  'ollama-cloud': { note: 'Larger models on Ollama servers', keyUrl: 'https://ollama.com/settings/keys' },
  poe: { keyUrl: 'https://poe.com/api/keys' },
  sambanova: { keyUrl: 'https://cloud.sambanova.ai/apis' },
  upstage: { keyUrl: 'https://console.upstage.ai/api-keys' },
  'nano-gpt': { keyUrl: 'https://nano-gpt.com/api' },
  meta: { keyUrl: 'https://dev.meta.ai' },
  opencode: { keyUrl: 'https://opencode.ai/auth' },
  'opencode-go': { keyUrl: 'https://opencode.ai/auth' },
  azure: AZURE('AZURE_RESOURCE_NAME'),
  'azure-cognitive-services': AZURE('AZURE_COGNITIVE_SERVICES_RESOURCE_NAME'),
  'amazon-bedrock': { api: 'https://bedrock-mantle.${AWS_REGION}.api.aws/openai/v1', kind: null, note: 'Only the models that accept a Bedrock API key', keyEnv: 'AWS_BEARER_TOKEN_BEDROCK' },
  'cloudflare-workers-ai': { keyUrl: 'https://dash.cloudflare.com/profile/api-tokens' },
  'cloudflare-ai-gateway': { api: 'https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/ai/v1', kind: 'openai', route: () => ({}), keyUrl: 'https://dash.cloudflare.com/profile/api-tokens', headers: { 'cf-aig-gateway-id': '${CLOUDFLARE_GATEWAY_ID}' } },
  'merge-gateway': { api: 'https://api-gateway.merge.dev/v1/openai', kind: 'openai', route: () => ({}), keyUrl: 'https://gateway.merge.dev/api-keys' },
  aihubmix: { api: 'https://aihubmix.com/v1', kind: 'openai' },
  'salad-cloud': { api: 'https://ai.salad.cloud/v1', kind: 'openai' },
  'atomic-chat': { local: true, note: 'Models that run on this PC with Atomic Chat' },
  lynkr: { local: true, note: 'A server on this PC. It may pass messages on to the internet', proxy: true },
  'privatemode-ai': { local: true, note: 'A server on this PC that passes encrypted messages on', proxy: true },
  // These need more than a key, or their owner rules out other apps.
  'google-vertex': { reason: 'Vertex AI needs a Google Cloud service account, which Jarvis cannot use. Connect Google Gemini with an API key instead.' },
  'google-vertex-anthropic': { reason: 'Vertex AI needs a Google Cloud service account, which Jarvis cannot use. Connect Anthropic with an API key instead.' },
  'github-copilot': { reason: 'GitHub only allows Copilot through its own apps and tools, so Jarvis cannot connect to it directly.' },
  watsonx: { reason: 'IBM watsonx uses a sign-in and a protocol that Jarvis does not support yet.' },
  'sap-ai-core': { reason: 'SAP AI Core uses a sign-in and a protocol that Jarvis does not support yet.' },
  gitlab: { reason: 'GitLab Duo uses a sign-in and a protocol that Jarvis does not support yet.' },
  qvac: { reason: 'QVAC runs inside its own app and has no address that Jarvis can connect to.' }
};
export const known = id => Object.hasOwn(KNOWN, id) ? KNOWN[id] : {};

// Ollama on this PC is not part of the catalogue.
export const EXTRA_PROVIDERS = [
  { id: 'ollama', name: 'Ollama', npm: '@ai-sdk/openai-compatible', api: 'http://127.0.0.1:11434/v1', env: [], doc: 'https://docs.ollama.com', routes: [], models: [] }
];

// Parts of an address that the owner fills in. Checked before they enter a URL.
const PART = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
export const PARTS = {
  AZURE_RESOURCE_NAME: { label: 'Resource name', hint: 'The part before .openai.azure.com', test: PART },
  AZURE_COGNITIVE_SERVICES_RESOURCE_NAME: { label: 'Resource name', hint: 'The part before .openai.azure.com', test: PART },
  AWS_REGION: { label: 'AWS region', hint: 'For example us-east-1', value: 'us-east-1', test: /^[a-z]{2}(?:-[a-z]+)+-\d$/ },
  CLOUDFLARE_ACCOUNT_ID: { label: 'Account ID', hint: 'Shown on the overview page of your Cloudflare account', test: /^[a-f0-9]{32}$/i },
  CLOUDFLARE_GATEWAY_ID: { label: 'Gateway name', hint: 'Leave it as default unless you made your own', value: 'default', test: PART },
  INFOMANIAK_PRODUCT_ID: { label: 'Product ID', hint: 'The number of your AI product', test: /^\d{1,12}$/ },
  DATABRICKS_HOST: { label: 'Workspace address', hint: 'For example my-workspace.cloud.databricks.com', test: /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:databricks\.com|azuredatabricks\.net)$/i },
  SNOWFLAKE_ACCOUNT: { label: 'Account identifier', hint: 'The part before .snowflakecomputing.com', test: /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[a-z0-9-]+){0,2}$/ },
  NEON_AI_GATEWAY_BASE_URL: { label: 'Gateway address', hint: 'Copy it from the Neon console. It starts with https://', test: /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[\w./-]*)?$/i }
};
