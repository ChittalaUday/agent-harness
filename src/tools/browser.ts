import { env } from 'node:process';
import { createMCPClient } from '@ai-sdk/mcp';
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';

// Full Lightpanda browser over MCP: goto, search, click, fill, evaluate, login, download, sessions...
export async function browser() {
  const client = await createMCPClient({
    transport: new StdioMCPTransport({ command: env.LIGHTPANDA_BIN ?? 'lightpanda', args: ['mcp'], stderr: 'ignore' }),
  });
  return { tools: await client.tools(), close: () => client.close() };
}
