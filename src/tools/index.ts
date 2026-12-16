import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolSet } from 'ai';
import { config } from '../config.ts';
import { mcpSources } from './mcp.ts';
import { codeTools, killBackground } from './code.ts';
import { memoryTools } from './memory.ts';
import { sqlTools } from './sql.ts';
import { sessionTools } from './sessions.ts';

type McpPart = { type: string; text?: string; data?: string; mimeType?: string };
const clip = (text: string) =>
  text.length > config.maxToolText ? `${text.slice(0, config.maxToolText)}\n[truncated ${text.length - config.maxToolText} chars]` : text;

async function fitForModel(result: unknown): Promise<unknown> {
  if (typeof result === 'string') return clip(result);
  const content = (result as { content?: McpPart[] } | null)?.content;
  if (!Array.isArray(content)) return result;
  const parts = await Promise.all(content.map(async (part, i) => {
    if (part.type === 'image' && part.data) {
      const dir = join(config.dataDir, 'screenshots');
      await mkdir(dir, { recursive: true });
      const file = join(dir, `${Date.now()}-${i}.${part.mimeType?.split('/')[1] ?? 'png'}`);
      await writeFile(file, Buffer.from(part.data, 'base64'));
      return { type: 'text', text: `Screenshot saved to ${file} (the image itself is not visible to you; use text/tree/element tools to inspect the screen).` };
    }
    return part.type === 'text' && part.text ? { ...part, text: clip(part.text) } : part;
  }));
  return { ...(result as object), content: parts };
}

export async function loadTools() {
  const mcp = await mcpSources();
  const sources = [...mcp, { name: 'local', tools: { ...codeTools, ...memoryTools, ...sqlTools, ...sessionTools } as ToolSet }];
  const tools: ToolSet = {};
  for (const source of sources) {
    for (const [name, tool] of Object.entries(source.tools)) {
      const key = name in tools ? `${source.name}_${name}` : name;
      const run = tool.execute;
      tools[key] = run ? { ...tool, execute: async (input, options) => fitForModel(await run(input, options)) } : tool;
    }
  }
  return { tools, close: async () => { killBackground(); await Promise.all(mcp.map((s) => s.close())); } };
}
