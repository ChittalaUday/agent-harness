import { env, cwd } from 'node:process';
import { resolve, join } from 'node:path';
import { dataDir } from './settings.ts';
import { realpathSync } from 'node:fs';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';

const LLM_URL = env.LLM_URL ?? '';
const LLM_MODEL = env.LLM_MODEL ?? '';

// Every setting can be changed from the environment (or ~/.harness/.env) without touching code.
const num = (name: string, fallback: number) => {
  const value = Number(env[name]);
  return env[name]?.trim() && Number.isFinite(value) ? value : fallback;
};

type ServerModel = { id: string; max_model_len?: number };
const serverModels = async (): Promise<ServerModel[]> => {
  const res = await fetch(`${LLM_URL}/models`, { headers: authHeaders, signal: AbortSignal.timeout(5000) });
  return ((await res.json()) as { data: ServerModel[] }).data;
};

async function contextWindow(id: string, fallback = 262_144): Promise<number> {
  if (env.LLM_CONTEXT_WINDOW) return num('LLM_CONTEXT_WINDOW', fallback);
  try {
    return (await serverModels()).find((m) => m.id === id)?.max_model_len ?? fallback;
  } catch {
    return fallback;
  }
}

const authHeaders: Record<string, string> = env.LLM_API_KEY ? { Authorization: `Bearer ${env.LLM_API_KEY}` } : {};
const appDir = resolve(import.meta.dirname, '..');
const workspace = realpathSync(resolve(env.HARNESS_WORKSPACE || cwd()));

export const config = {
  url: LLM_URL,
  model: LLM_MODEL,
  contextWindow: await contextWindow(LLM_MODEL),

  sampling: {
    temperature: num('LLM_TEMPERATURE', 0.6),
    topP: num('LLM_TOP_P', 0.95),
    presencePenalty: num('LLM_PRESENCE_PENALTY', 0),
    maxOutputTokens: num('LLM_MAX_OUTPUT_TOKENS', 32_768),
    providerOptions: { llm: { top_k: num('LLM_TOP_K', 20), min_p: num('LLM_MIN_P', 0) } },
  },

  compactAt: num('HARNESS_COMPACT_AT', 0.7),
  keepRecent: num('HARNESS_KEEP_RECENT', 0.2),

  maxSteps: num('HARNESS_MAX_STEPS', 150),
  subagentMaxSteps: num('HARNESS_SUBAGENT_MAX_STEPS', 400),
  maxSubagents: num('HARNESS_MAX_SUBAGENTS', 4),
  subagentTimeoutMs: num('HARNESS_SUBAGENT_TIMEOUT_MIN', 240) * 60_000,
  bashTimeoutMs: num('HARNESS_BASH_TIMEOUT_SEC', 120) * 1000,
  bashMaxTimeoutMs: num('HARNESS_BASH_MAX_TIMEOUT_MIN', 30) * 60_000,
  maxToolText: num('HARNESS_MAX_TOOL_TEXT', 20_000),
  maxMemoryChars: num('HARNESS_MAX_MEMORY_CHARS', 8_000),
  approvalMode: (['model', 'ask', 'auto'].includes(env.HARNESS_APPROVALS ?? '') ? env.HARNESS_APPROVALS : 'model') as 'model' | 'ask' | 'auto',

  workspace,
  dataDir,
  appDir,
  screenshotsDir: join(dataDir, 'screenshots'),
  skillsDir: join(appDir, 'skills'),
};

// Environment for child processes (bash, MCP servers): no database URLs, API keys or harness internals.
export const childEnv = (): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !/^(DB_|LLM_API_KEY$|HARNESS_FIRST_MESSAGE$|HARNESS_CONFIG_URL$)/.test(e[0])));

const provider = createOpenAICompatible({ name: 'llm', baseURL: LLM_URL, apiKey: env.LLM_API_KEY || undefined, includeUsage: true });
export let model = provider(LLM_MODEL); // live binding: importers see the model /model switches to

/** Model ids the server offers (empty if it cannot be reached). */
export const listModels = () => serverModels().then((m) => m.map((x) => x.id), (): string[] => []);

/** Switch the running agent to another model on the same server. */
export async function useModel(id: string) {
  config.model = id;
  model = provider(id);
  config.contextWindow = await contextWindow(id);
}

type Quick = { system?: string; maxOutputTokens?: number; temperature?: number; timeoutMs?: number; signal?: AbortSignal };
export async function quickText(prompt: string, { system, maxOutputTokens = 200, temperature = 0, timeoutMs = 30_000, signal }: Quick = {}) {
  const abortSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const { text } = await generateText({ model, system, prompt, maxOutputTokens, temperature, abortSignal, providerOptions: { llm: { chat_template_kwargs: { enable_thinking: false } } } });
  return text;
}
