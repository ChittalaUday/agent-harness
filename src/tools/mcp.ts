import { readFile } from 'node:fs/promises';
import { env } from 'node:process';
import type { ToolSet } from 'ai';
import { createMCPClient } from '@ai-sdk/mcp';
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';
import { dim, red, write } from '../ui.ts';

type Server = { command: string; args?: string[]; env?: Record<string, string>; disabled?: boolean };

export async function mcpSources(file = 'mcp.json') {
  const { mcpServers } = JSON.parse(await readFile(file, 'utf8')) as { mcpServers: Record<string, Server> };
  const enabled = Object.entries(mcpServers).filter(([, s]) => !s.disabled);
  const loaded = await Promise.all(enabled.map(async ([name, s]) => {
    try {
      const client = await createMCPClient({
        transport: new StdioMCPTransport({ command: s.command, args: s.args, env: { ...Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('DB_'))), ...s.env } as Record<string, string>, stderr: 'ignore' }),
      });
      const tools: ToolSet = await client.tools();
      write(dim(`mcp ${name}: ${Object.keys(tools).length} tools\n`));
      return { name, tools, close: () => client.close() };
    } catch (err) {
      write(red(`mcp ${name} failed to start, skipping: ${(err as Error).message}\n`));
      return undefined;
    }
  }));
  return loaded.filter((s) => s !== undefined);
}
