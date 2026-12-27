import { z } from 'zod';

export const platformKey = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export const consolePlatformKey = (platform: string) => platform === 'chat_gpt' ? 'chatgpt' : platform;
export const localPlatformKey = (platform: string) => platform === 'chatgpt' ? 'chat_gpt' : platform;

/** Merge label aliases in visual breakdowns only. Request keys and saved evidence retain their exact spelling. */
export const displayPlatformKey = (platform: string) => platform === 'google_ai_mode' ? 'ai_mode' : consolePlatformKey(platform);

/** Branding is a display fallback for saved answers, never an availability list. */
export function platformName(platform: string) {
  const names: Record<string, string> = { chatgpt: 'ChatGPT', gemini: 'Gemini', perplexity: 'Perplexity',
    ai_mode: 'Google AI Mode', google_ai_overview: 'Google AI Overview', meta_ai: 'Meta AI',
    claude: 'Claude', grok: 'Grok', deepseek: 'DeepSeek', copilot: 'Copilot', openrouter: 'OpenRouter' };
  const display = displayPlatformKey(platform);
  return Object.hasOwn(names, display) ? names[display] : platform.replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}
