import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateText, tool, jsonSchema, type ModelMessage } from 'ai';
import { config, model } from '../config.ts';
import type { Session } from '../agent.ts';

const dir = join(config.dataDir, 'sessions');
type Part = { type: string; text?: string; toolName?: string; input?: unknown; output?: unknown };

export const textOf = (content: ModelMessage['content'], max = 300): string =>
  typeof content === 'string'
    ? content
    : (content as Part[]).map((p) =>
        p.type === 'text' ? p.text
        : p.type === 'tool-call' ? `[called ${p.toolName} ${JSON.stringify(p.input).slice(0, max)}]`
        : p.type === 'tool-result' ? `[${p.toolName} → ${JSON.stringify(p.output).slice(0, max)}]`
        : '').filter(Boolean).join(' ');

type Entry = { id: string; title: string; when: string; messages: number; first: string };

export async function sessionIndex(query?: string, limit = 15): Promise<Entry[]> {
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.json') && !f.endsWith('.digest.json'));
  const dated = await Promise.all(files.map(async (f) => ({ f, mtime: (await stat(join(dir, f))).mtimeMs })));
  const out: Entry[] = [];
  for (const { f, mtime } of dated.sort((a, b) => b.mtime - a.mtime)) {
    const raw = await readFile(join(dir, f), 'utf8');
    if (query && !raw.toLowerCase().includes(query.toLowerCase())) continue;
    const s = JSON.parse(raw) as Session;
    const first = s.messages.find((m) => m.role === 'user');
    if (!first) continue;
    out.push({ id: s.id, title: s.title, when: new Date(mtime).toISOString().slice(0, 16).replace('T', ' '), messages: s.messages.length, first: textOf(first.content).replace(/\s+/g, ' ').slice(0, 120) });
    if (out.length >= limit) break;
  }
  return out;
}

export const formatIndex = (rows: Entry[]) => rows.map((r) => `${r.id} (${r.title}, ${r.when}, ${r.messages} msgs): ${r.first}`).join('\n');

async function digest(id: string, focus?: string): Promise<string> {
  if (!/^[\w-]+$/.test(id)) return `error: invalid session id ${id}`;
  const s = JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8')) as Session;
  const cacheFile = join(dir, `${id}.digest.json`);
  if (!focus) {
    const cached = (await readFile(cacheFile, 'utf8').then(JSON.parse).catch(() => undefined)) as { messages: number; text: string } | undefined;
    if (cached?.messages === s.messages.length) return cached.text;
  }
  const visible = s.summary ? [s.summary, ...s.messages.slice(s.covered)] : s.messages;
  const transcript = visible.map((m) => `${m.role}: ${textOf(m.content)}`).join('\n').slice(-Math.floor(config.contextWindow * 1.6));
  const { text } = await generateText({
    model, maxOutputTokens: 2000, temperature: 0.3,
    providerOptions: { llm: { chat_template_kwargs: { enable_thinking: false } } },
    system: 'You write compact, factual digests of past agent sessions so a later session can pick up the context.',
    prompt: `Transcript of session ${id}:\n${transcript}\n\nWrite a compact digest (at most ~300 words): the user's goals, what was done, key results and decisions, ` +
      `important file paths / commands / URLs / ids, and anything left unfinished.${focus ? ` Focus especially on: ${focus}` : ''}`,
  });
  if (!focus) await writeFile(cacheFile, JSON.stringify({ messages: s.messages.length, text }));
  return text;
}

const schema = <T>(properties: Record<string, object>, required: string[]) =>
  jsonSchema<T>({ type: 'object', properties, required, additionalProperties: false });

export const sessionTools = {
  list_sessions: tool({
    description: 'List previous chat sessions (newest first) with their first request, optionally only sessions whose content mentions a text. Use to find earlier work before recall_session.',
    inputSchema: schema<{ query?: string }>({ query: { type: 'string' } }, []),
    execute: async ({ query }) => formatIndex(await sessionIndex(query)) || 'no matching sessions',
  }),
  recall_session: tool({
    description: 'Get a compact digest of a previous session (goals, what was done, results, paths, open items), optionally focused on a topic. Use when the user refers to earlier chats or you need context from past work.',
    inputSchema: schema<{ id: string; focus?: string }>({ id: { type: 'string' }, focus: { type: 'string' } }, ['id']),
    execute: ({ id, focus }) => digest(id, focus),
  }),
};
