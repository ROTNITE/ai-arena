import type { ParticipantInput } from '../../../../packages/shared/src/index.js';

const unknown = 'Не уточнён';
const router = 'Router / источник не уточнён';
function models(platform: string, provider: string, identifiers: string[], chatUrl = '') {
  return identifiers.map(model => ({ key: platform + ':' + model, displayName: model, model, provider, platform, chatUrl }));
}

export const predefinedCatalog: (ParticipantInput & { key: string })[] = [
  ...models(router, unknown, [
    'gemini-4-argon-high', 'gemini-3.8-flash-high', 'mimo-v2.6-pro', 'glm-5.3-flash', 'mimo-v2.6-flash',
    'gpt-6-luna-max', 'qwen3.8-27b', 'claude-haiku-5.5-high', 'grok-4.6-medium', 'gpt-6.1-terra-low',
    'inkling-medium', 'claude-sonnet-5.5-high', 'muse-spark-1.3-xhigh', 'deepseek-v4.1-flash-max', 'kimi-k3', 'deepseek-v4.1-flash-high',
  ]).map(row => ({
    ...row,
    modelFamily: ({
      'deepseek-v4.1-flash-max': 'deepseek-v4.1-flash', 'deepseek-v4.1-flash-high': 'deepseek-v4.1-flash',
      'gpt-6-luna-max': 'GPT-6 Luna', 'gpt-6.1-terra-low': 'GPT-6.1 Terra', 'glm-5.3-flash': 'GLM-5.3-Flash',
    } as Record<string, string>)[row.model],
  })),
  { key: 'router:max', displayName: 'Max', model: '', provider: unknown, platform: router, participantType: 'router' },
  ...models('Z.ai', 'Z.ai', ['GLM-5.3-Flash', 'GLM-5.3', 'GLM-5.2']),
  ...models('ChatGPT', 'OpenAI', [
    'GPT-6', 'GPT-6.1 Sol', 'GPT-6 Astra', 'GPT-6.1 Terra', 'GPT-6 Sol', 'GPT-6 Luna', 'GPT-5.6 Sol', 'GPT-5.6 Terra', 'GPT-5.6 Luna',
  ]),
  ...models('Duck.ai', 'OpenAI', ['GPT-6 Luna', 'GPT-5.4 mini', 'gpt-oss 120B'], 'https://duck.ai'),
  ...models('Duck.ai', 'Anthropic', ['Claude Haiku 4.5'], 'https://duck.ai'),
  ...models('Duck.ai', 'Mistral AI', ['Mistral Small 4'], 'https://duck.ai'),
  ...models('Duck.ai', 'Google', ['Gemma 4 31B'], 'https://duck.ai'),
  ...models('Gemma Cloud', 'Google', ['gemma4:31b-cloud']).map(row => ({ ...row, modelFamily: 'Gemma 4 31B' })),
  ...models('MiniMax Code', 'MiniMax', ['M3.1-Flash', 'M3'], 'https://agent.minimax.io'),
  ...models('Kimi', 'Moonshot AI', ['K3.1 Pro', 'K2.8 Preview', 'K3'], 'https://www.kimi.com'),
  { key: 'kimi:fast', displayName: 'Быстрый', model: '', provider: 'Moonshot AI', platform: 'Kimi',
    chatUrl: 'https://www.kimi.com', participantType: 'dynamic' },
];
