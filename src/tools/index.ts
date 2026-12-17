import { mkdir, writeFile } from 'node:fs/promises';
import { join, isAbsolute, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ToolSet } from 'ai';
import { config } from '../config.ts';
import { mcpSources } from './mcp.ts';
import { codeTools, killBackground } from './code.ts';
import { memoryTools } from './memory.ts';
import { sqlTools } from './sql.ts';
import { sessionTools } from './sessions.ts';
import { graph, graphTools } from './graph.ts';
import { skillTools } from './skills.ts';
import { rememberSnapshot } from '../guardrails/index.ts';
import { shrink } from '../images.ts';

type McpPart = { type: string; text?: string; data?: string; mimeType?: string };
const images = new Map<string, string[]>();
export const takeImages = (callIds: string[]) => callIds.flatMap((id) => { const files = images.get(id) ?? []; images.delete(id); return files; });
const small = (v: unknown) => typeof v !== 'object' || v === null || (Object.keys(v).length <= 8 && JSON.stringify(v).length <= 300);
const clip = (text: string) =>
  text.length > config.maxToolText ? `${text.slice(0, config.maxToolText)}\n[truncated ${text.length - config.maxToolText} chars]` : text;

async function fitForModel(result: unknown, callId: string): Promise<unknown> {
  if (typeof result === 'string') return clip(result);
  const { content, structuredContent } = (result ?? {}) as { content?: McpPart[]; structuredContent?: Record<string, unknown> };
  if (!Array.isArray(content)) return result;
  const saved: string[] = [];
  const parts = await Promise.all(content.map(async (part, i) => {
    if (part.type === 'image' && part.data) {
      await mkdir(config.screenshotsDir, { recursive: true });
      const file = join(config.screenshotsDir, `${Date.now()}-${randomUUID().slice(0, 8)}-${i}.${part.mimeType?.split('/')[1] ?? 'png'}`);
      await writeFile(file, Buffer.from(part.data, 'base64'));
      await shrink(file);
      saved.push(file);
      return { type: 'text', text: `[image saved: ${file}] (attached for you to look at in the next message)` };
    }
    return part.type === 'text' && part.text ? { ...part, text: clip(part.text) } : part;
  }));
  if (saved.length) images.set(callId, saved);
  if (structuredContent && typeof structuredContent === 'object') {
    const kept = Object.entries(structuredContent).filter(([, v]) => small(v));
    if (kept.length) parts.push({ type: 'text', text: `structured: ${JSON.stringify(Object.fromEntries(kept))}` });
    if (typeof structuredContent.snapshot_id === 'string') rememberSnapshot(structuredContent.snapshot_id, content.map((c) => c.text ?? '').join('\n'));
  }
  return { ...(result as object), content: parts };
}

const OUTPUT_PATHS = ['filename', 'saveTo', 'output', 'screenshot_out_file'];
export function intoScreenshots(input: unknown) {
  if (!input || typeof input !== 'object') return input;
  const out = { ...(input as Record<string, unknown>) };
  for (const key of OUTPUT_PATHS) {
    const value = out[key];
    if (typeof value !== 'string' || !/\.\w{2,5}$/.test(value) || isAbsolute(value) || value.startsWith('~')) continue;
    out[key] = join(config.screenshotsDir, value.split(/[\\/]/).includes('..') ? basename(value) : value);
  }
  return out;
}

export async function loadTools() {
  const mcp = await mcpSources();
  const local = { name: 'local', description: '', cleanup: undefined, tools: { ...codeTools, ...memoryTools, ...sqlTools, ...sessionTools, ...skillTools } as ToolSet };
  const sources = [local, ...mcp];
  const tools: ToolSet = {};
  for (const source of sources) {
    const names: string[] = [];
    const fix = source === local ? (input: unknown) => input : intoScreenshots;
    for (const [name, tool] of Object.entries(source.tools)) {
      const key = name in tools ? `${source.name}_${name}` : name;
      const run = tool.execute;
      tools[key] = run ? { ...tool, execute: async (input, options) => fitForModel(await run(fix(input) as never, options), options.toolCallId) } : tool;
      names.push(key);
    }
    if (source !== local) graph[source.name] = { description: source.description, tools: names, cleanup: source.cleanup };
  }
  Object.assign(tools, graphTools(tools));
  return { tools, close: async () => { killBackground(); await Promise.all(mcp.map((s) => s.close())); } };
}
