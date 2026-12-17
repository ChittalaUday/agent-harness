import { readFile } from 'node:fs/promises';
import { env } from 'node:process';
import { mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { config, childEnv } from '../config.ts';
import type { ToolSet } from 'ai';
import { createMCPClient } from '@ai-sdk/mcp';
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';
import { dim, red, line } from '../ui.ts';

type Server = {
  command: string; args?: string[]; cwd?: string; platforms?: string[]; env?: Record<string, string>; disabled?: boolean; description?: string;
  prefix?: string; alwaysAsk?: string[]; onAgentEnd?: string;
};

export function forceAsk(tools: ToolSet, patterns: string[] = []): ToolSet {
  const match = patterns.map((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`));
  return Object.fromEntries(Object.entries(tools).map(([name, t]) => {
    if (!match.some((re) => re.test(name))) return [name, t];
    return [name, { ...t, metadata: { ...(t as { metadata?: object }).metadata, alwaysAsk: true } }];
  }));
}

const userFile = join(config.dataDir, 'mcp.json');
const vars: Record<string, string> = { SCREENSHOTS: config.screenshotsDir, WORKSPACE: config.workspace, DATA: config.dataDir, APP: config.appDir, BROWSER: env.HARNESS_HEADFUL_BROWSER || 'chrome' };
const expand = (text: string) => text.replace(/\$\{(\w+)\}/g, (all, name: string) => vars[name] ?? env[name] ?? all);

export async function mcpSources(file = existsSync(userFile) ? userFile : join(config.appDir, 'mcp.json')) {
  const { mcpServers } = JSON.parse(await readFile(file, 'utf8'), (_, v) => typeof v === 'string' ? expand(v) : v) as { mcpServers: Record<string, Server> };
  const enabled = Object.entries(mcpServers).filter(([, s]) => !s.disabled && (!s.platforms || s.platforms.includes(process.platform)));
  const loaded = await Promise.all(enabled.map(async ([name, s]) => {
    try {
      const cwd = s.cwd ? resolve(dirname(file), s.cwd) : undefined;
      if (cwd) mkdirSync(cwd, { recursive: true });
      const client = await createMCPClient({
        transport: new StdioMCPTransport({ command: s.command, args: s.args, cwd, env: { ...childEnv(), ...s.env }, stderr: 'ignore' }),
      });
      const own = forceAsk(await client.tools(), s.alwaysAsk);
      const tools: ToolSet = Object.fromEntries(Object.entries(own).map(([n, t]) => [`${s.prefix ?? ''}${n}`, t]));
      line(dim(`  ✓ ${name} · ${Object.keys(tools).length} tools`));
      const cleanup = s.onAgentEnd ? `${s.prefix ?? ''}${s.onAgentEnd}` : undefined;
      return { name, description: s.description ?? `${name} MCP server`, tools, cleanup, close: () => client.close() };
    } catch (err) {
      line(`${red(`  ✗ ${name} did not start`)} ${dim(`(${(err as Error).message}) · continuing without it · run "harness doctor" for the setup steps, or set "disabled": true for it in mcp.json`)}`);
      return undefined;
    }
  }));
  return loaded.filter((s) => s !== undefined);
}
