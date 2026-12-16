import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { streamText, generateText, isStepCount, createSummaryMessage, type ModelMessage, type ToolSet } from 'ai';
import { config, model } from './config.ts';
import { approver } from './guardrails/index.ts';
import { handle, write, yellow, type Handlers } from './ui.ts';
import { textOf } from './tools/sessions.ts';


export type Session = {
  id: string;
  title: string;
  system: string;
  messages: ModelMessage[];
  summary?: ModelMessage;
  covered: number;
  lastInputTokens: number;
  docs?: string[];
};

const sessionsDir = join(config.dataDir, 'sessions');
const contextDir = join(config.dataDir, 'context');

export function newSession(title: string, system: string): Session {
  return { id: `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 6)}`, title, system, messages: [], covered: 0, lastInputTokens: 0 };
}

export async function saveSession(s: Session, messages = s.messages) {
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(join(sessionsDir, `${s.id}.json`), JSON.stringify({ ...s, messages }));
}

export async function loadSession(id: string): Promise<Session> {
  return JSON.parse(await readFile(join(sessionsDir, `${id}.json`), 'utf8')) as Session;
}

export async function listSessions(): Promise<string[]> {
  const files = await readdir(sessionsDir).catch(() => []);
  return files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

const view = (s: Session, raw: ModelMessage[]) => (s.summary ? [s.summary, ...raw.slice(s.covered)] : raw);

const COMPACT_PROMPT = `Context is nearly full. Write a dense summary of everything above that a fresh copy of you needs to continue seamlessly:
- the user's goals, constraints and preferences (verbatim where it matters)
- what has been done, key findings, decisions and their reasons
- exact file paths, commands, URLs, ids (sessions, agents, devices, pids, logs) and their current state
- open problems, failures seen, and the immediate next steps
Do not call tools. Output only the summary.`;

export async function compact(s: Session, raw: ModelMessage[], tools: ToolSet): Promise<boolean> {
  const visible = view(s, raw);
  let cut = visible.length;
  for (let kept = 0; cut > 1 && kept < config.keepRecent * config.contextWindow; ) kept += JSON.stringify(visible[--cut]).length / 4;
  while (cut < visible.length && visible[cut].role === 'tool') cut++;
  if (cut < 2) return false;

  write(`\n${yellow(`[compacting ${cut} messages · last request ${s.lastInputTokens} tokens]`)}`);
  const docs = (s.docs ??= []);
  const doc = join(contextDir, `${s.id}-${docs.length + 1}.md`);
  const header = `# Context doc ${docs.length + 1} · session ${s.id} · ${new Date().toISOString()}\n\n`;
  const transcript = `## Transcript (${cut} messages)\n\n${visible.slice(0, cut).map((m) => `**${m.role}:** ${textOf(m.content, 4000)}`).join('\n\n')}\n`;
  await mkdir(contextDir, { recursive: true });
  await writeFile(doc, header + transcript);

  const { text } = await generateText({
    model, system: s.system, tools, toolChoice: 'none',
    messages: [...visible.slice(0, cut), { role: 'user', content: COMPACT_PROMPT }],
    ...config.sampling,
    providerOptions: { llm: { ...config.sampling.providerOptions.llm, chat_template_kwargs: { enable_thinking: false } } },
  });
  const offset = s.summary ? 1 : 0;
  s.covered += cut - offset;
  await writeFile(doc, `${header}## Summary\n\n${text}\n\n${transcript}`);
  docs.push(doc);
  s.summary = createSummaryMessage(
    `Summary of the earlier part of this session (auto-compacted). The full transcript of that part, with tool results, is saved in ${doc} — ` +
      `read or grep it (read_file / bash) whenever you need exact details the summary leaves out:\n\n${text}`,
  );
  write(`\n${yellow(`[compacted → ${text.length} char summary · context doc ${doc}]`)}`);
  return true;
}

type TurnOptions = { tools: ToolSet; handlers: Handlers; label: string; maxSteps: number; signal?: AbortSignal };

export async function runTurn(s: Session, input: string, { tools, handlers, label, maxSteps, signal }: TurnOptions): Promise<string> {
  s.messages.push({ role: 'user', content: input });
  let failure: unknown;
  try {
    const result = streamText({
      model, system: s.system, messages: view(s, s.messages), tools,
      toolApproval: approver(label),
      stopWhen: isStepCount(maxSteps),
      abortSignal: signal,
      ...config.sampling,
      prepareStep: async ({ steps, responseMessages }) => {
        const raw = [...s.messages, ...responseMessages];
        const last = steps.at(-1)?.usage;
        s.lastInputTokens = last ? (last.inputTokens ?? 0) + (last.outputTokens ?? 0) : s.lastInputTokens;
        if (s.lastInputTokens > config.compactAt * config.contextWindow && (await compact(s, raw, tools))) s.lastInputTokens = 0;
        void saveSession(s, raw);
        return s.summary ? { messages: view(s, raw) } : {};
      },
      onError: ({ error }) => { failure = error; },
    });
    for await (const part of result.fullStream) handle(handlers, part);
    if (failure) throw failure;
    if (signal?.aborted) throw new Error('aborted');
    s.messages.push(...(await result.responseMessages));
    const usage = (await result.steps).at(-1)?.usage;
    if (usage) s.lastInputTokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    await saveSession(s);
    return await result.text;
  } catch (err) {
    s.messages.pop();
    s.covered = Math.min(s.covered, s.messages.length);
    await saveSession(s);
    throw err;
  }
}
