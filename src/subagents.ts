import { tool, jsonSchema, type ToolSet } from 'ai';
import { config } from './config.ts';
import { newSession, runTurn, type Session } from './agent.ts';
import { brief, green, red, write } from './ui.ts';

type Agent = {
  id: string;
  task: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  result?: string;
  steps: number;
  lastEvent: string;
  startedAt: number;
  session: Session;
  controller: AbortController;
  done: Promise<void>;
};

const agents = new Map<string, Agent>();
let counter = 0;
const elapsed = (a: Agent) => `${Math.round((Date.now() - a.startedAt) / 60000)}m`;

export function agentsSummary(): string {
  if (!agents.size) return 'no sub-agents';
  return [...agents.values()]
    .map((a) => `${a.id} [${a.status}] ${elapsed(a)}, ${a.steps} steps, session ${a.session.id} — ${a.task.slice(0, 80)}\n    last: ${a.lastEvent}`)
    .join('\n');
}

export async function stopAllAgents() {
  for (const a of agents.values()) a.controller.abort();
  await Promise.allSettled([...agents.values()].map((a) => a.done));
}

const schema = <T>(properties: Record<string, object>, required: string[]) =>
  jsonSchema<T>({ type: 'object', properties, required, additionalProperties: false });

export function subagentTools(tools: ToolSet, system: string) {
  return {
    spawn_agent: tool({
      description: `Start a background sub-agent with its own fresh context for an independent or long-running task ` +
        `(e.g. run and watch a test suite, test an Android app flow, explore a website, investigate a bug). ` +
        `It has all your tools except sub-agents. Give it a complete, self-contained task with goal, context and how to report. ` +
        `Returns an id immediately. At most ${config.maxSubagents} run at once.`,
      inputSchema: schema<{ task: string }>({ task: { type: 'string' } }, ['task']),
      execute: async ({ task }) => {
        const running = [...agents.values()].filter((a) => a.status === 'running').length;
        if (running >= config.maxSubagents) return `refused: ${running} sub-agents already running (limit ${config.maxSubagents}). Wait for one with agent_result or stop one.`;

        const id = `agent${++counter}`;
        const controller = new AbortController();
        const agent: Agent = { id, task, status: 'running', steps: 0, lastEvent: 'starting', startedAt: Date.now(), session: newSession(id, system), controller, done: Promise.resolve() };
        const handlers = brief(id, (e) => { if (e === 'step') agent.steps++; else agent.lastEvent = e; });
        agent.done = runTurn(agent.session, task, {
          tools, handlers, label: id, maxSteps: config.subagentMaxSteps,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(config.subagentTimeoutMs)]),
        }).then(
          (text) => { agent.status = 'done'; agent.result = text; write(`\n${green(`[${id}] done in ${elapsed(agent)}`)}\n`); },
          (err) => {
            agent.status = controller.signal.aborted ? 'stopped' : 'failed';
            agent.result = `${agent.status}: ${(err as Error).message}`;
            write(`\n${red(`[${id}] ${agent.result}`)}\n`);
          },
        );
        agents.set(id, agent);
        return `started ${id} (session ${agent.session.id})`;
      },
    }),

    agent_status: tool({
      description: 'List all sub-agents with status, runtime, step count and latest activity.',
      inputSchema: schema<Record<string, never>>({}, []),
      execute: async () => agentsSummary(),
    }),

    agent_result: tool({
      description: 'Wait for a sub-agent to finish (up to wait_seconds, default 600) and return its final report. If it is still running, returns its status so you can do other work and check again.',
      inputSchema: schema<{ id: string; wait_seconds?: number }>({ id: { type: 'string' }, wait_seconds: { type: 'number' } }, ['id']),
      execute: async ({ id, wait_seconds = 600 }, { abortSignal }) => {
        const agent = agents.get(id);
        if (!agent) return `unknown agent ${id}`;
        const timeout = AbortSignal.timeout(Math.min(wait_seconds, 3600) * 1000);
        await Promise.race([agent.done, new Promise((r) => { timeout.onabort = r; if (abortSignal) abortSignal.onabort = r; })]);
        return agent.status === 'running'
          ? `${id} still running (${elapsed(agent)}, ${agent.steps} steps). Last: ${agent.lastEvent}`
          : `${id} ${agent.status}:\n${agent.result}`;
      },
    }),

    agent_stop: tool({
      description: 'Stop a running sub-agent.',
      inputSchema: schema<{ id: string }>({ id: { type: 'string' } }, ['id']),
      execute: async ({ id }) => {
        const agent = agents.get(id);
        if (!agent) return `unknown agent ${id}`;
        agent.controller.abort();
        await agent.done;
        return `${id} ${agent.status}`;
      },
    }),
  };
}
