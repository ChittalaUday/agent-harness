import { env, cwd } from 'node:process';
import { resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

const { LLM_URL, LLM_MODEL } = env;
if (!LLM_URL || !LLM_MODEL) throw new Error('Set LLM_URL and LLM_MODEL in .env');

async function contextWindow(fallback = 262_144): Promise<number> {
  try {
    const res = await fetch(`${LLM_URL}/models`, { signal: AbortSignal.timeout(5000) });
    const { data } = (await res.json()) as { data: { id: string; max_model_len?: number }[] };
    return data.find((m) => m.id === LLM_MODEL)?.max_model_len ?? fallback;
  } catch {
    return fallback;
  }
}

export const config = {
  url: LLM_URL,
  model: LLM_MODEL,
  contextWindow: await contextWindow(),

  sampling: {
    temperature: 0.6,
    topP: 0.95,
    presencePenalty: 0,
    maxOutputTokens: 32_768,
    providerOptions: { llm: { top_k: 20, min_p: 0 } },
  },

  compactAt: 0.7,
  keepRecent: 0.2,

  maxSteps: 150,
  subagentMaxSteps: 400,
  maxSubagents: 3,
  subagentTimeoutMs: 4 * 60 * 60 * 1000,
  bashTimeoutMs: 120_000,
  bashMaxTimeoutMs: 30 * 60 * 1000,
  maxToolText: 20_000,
  maxMemoryChars: 8_000,

  workspace: realpathSync(resolve(env.HARNESS_WORKSPACE ?? cwd())),
  dataDir: resolve(cwd(), '.harness'),
};

export const model = createOpenAICompatible({ name: 'llm', baseURL: LLM_URL, includeUsage: true })(LLM_MODEL);
