import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ToolSet } from 'ai';
import { browser } from './browser.ts';

// Each source returns { tools, close }. Add a new tool source here and it is loaded automatically.
const sources = [browser];

const MAX_TEXT = 20_000; // chars per text part (~5k tokens); keeps big pages from flooding the context
type McpPart = { type: string; text?: string; data?: string; mimeType?: string };

// The model can't receive images in tool results (openai-compatible stringifies them, ~500k chars per
// screenshot), so images go to ./screenshots and the model gets the path; long text is truncated.
async function fitForModel(result: unknown): Promise<unknown> {
  const content = (result as { content?: McpPart[] } | null)?.content;
  if (!Array.isArray(content)) return result;
  const parts = await Promise.all(content.map(async (part, i) => {
    if (part.type === 'image' && part.data) {
      await mkdir('screenshots', { recursive: true });
      const file = resolve('screenshots', `${Date.now()}-${i}.${part.mimeType?.split('/')[1] ?? 'png'}`);
      await writeFile(file, Buffer.from(part.data, 'base64'));
      return { type: 'text', text: `Screenshot saved to ${file} (the image itself is not visible to you).` };
    }
    if (part.type === 'text' && part.text && part.text.length > MAX_TEXT) {
      return { ...part, text: `${part.text.slice(0, MAX_TEXT)}\n[truncated ${part.text.length - MAX_TEXT} chars]` };
    }
    return part;
  }));
  return { ...result as object, content: parts };
}

export async function loadTools() {
  const loaded = await Promise.all(sources.map((load) => load()));
  const tools: ToolSet = Object.assign({}, ...loaded.map((s) => s.tools));
  for (const tool of Object.values(tools)) {
    const run = tool.execute;
    if (run) tool.execute = async (input, options) => fitForModel(await run(input, options));
  }
  return { tools, close: () => Promise.all(loaded.map((s) => s.close())) };
}
