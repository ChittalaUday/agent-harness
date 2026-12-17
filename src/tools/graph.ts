import { tool, jsonSchema, type ToolSet } from 'ai';

type Group = { description: string; tools: string[]; cleanup?: string };
export const graph: Record<string, Group> = {};

export const schema = <T>(properties: Record<string, object>, required: string[] = []) =>
  jsonSchema<T>({ type: 'object', properties, required, additionalProperties: false });
export const known = (groups: string[] = []) => groups.filter((g) => g in graph);
const firstLine = (text: unknown) => (typeof text === 'string' ? text : '').split('\n')[0].slice(0, 140);

export function activeTools(tools: ToolSet, open: string[] = []) {
  const owner = new Map(Object.entries(graph).flatMap(([g, { tools: names }]) => names.map((n) => [n, g] as const)));
  return Object.keys(tools).filter((name) => { const g = owner.get(name); return !g || open.includes(g); });
}

export const opened = (calls: { toolName: string; input: unknown }[]) =>
  known(calls.filter((c) => c.toolName === 'open_tools').flatMap((c) => (c.input as { groups?: string[] } | null)?.groups ?? []));

export const graphOverview = () =>
  Object.entries(graph).map(([name, g]) => `- ${name} (${g.tools.length} tools): ${g.description}`).join('\n');

export function graphTools(tools: ToolSet) {
  return {
    tool_graph: tool({
      description: 'View the tool graph. Without a group: every tool group and what it is for. With a group: each tool in it with a one-line description. Tools in a group can be called only after open_tools.',
      inputSchema: schema<{ group?: string }>({ group: { type: 'string' } }),
      execute: async ({ group }) => {
        if (!group) return `Core tools are always available. Groups:\n${graphOverview()}`;
        const g = graph[group];
        if (!g) return `unknown group "${group}". Groups: ${Object.keys(graph).join(', ')}`;
        return `${group}: ${g.description}\n${g.tools.map((t) => `- ${t}: ${firstLine(tools[t]?.description)}`).join('\n')}`;
      },
    }),
    open_tools: tool({
      description: 'Open tool groups so their tools can be called from your next step on. They stay open for the rest of the session. Open only what the task needs.',
      inputSchema: schema<{ groups: string[] }>({ groups: { type: 'array', items: { type: 'string' } } }, ['groups']),
      execute: async ({ groups }) => {
        const ok = known(groups);
        const unknown = groups.filter((g) => !ok.includes(g));
        return [
          ok.length ? `opened ${ok.join(', ')}: ${ok.flatMap((g) => graph[g].tools).join(', ')}` : '',
          unknown.length ? `unknown groups: ${unknown.join(', ')} (available: ${Object.keys(graph).join(', ')})` : '',
        ].filter(Boolean).join('\n');
      },
    }),
  };
}
