import { tool, jsonSchema, type ToolSet } from 'ai';
import { config } from './config.ts';
import { newSession, runTurn, type Session } from './agent.ts';
import { graph, known, schema } from './tools/graph.ts';
import { brief, green, red, dim, line, agentTag, fit } from './ui.ts';

type Agent = {
  id: string;
  label: string;
  task: string;
  phase?: string;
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
const elapsed = (a: Agent) => { const s = Math.round((Date.now() - a.startedAt) / 1000); return s < 60 ? `${s}s` : `${Math.round(s / 60)}m`; };

let busy = 0;
const queue: (() => void)[] = [];
const acquire = () => (busy < config.maxSubagents ? (busy++, Promise.resolve()) : new Promise<void>((r) => queue.push(r)));
const release = () => { const next = queue.shift(); if (next) next(); else busy--; };

export const agentLoad = () => ({ running: busy, queued: queue.length });
export const activeAgents = () => [...agents.values()].filter((a) => a.status === 'running').map((a) => ({ label: a.label, lastEvent: a.lastEvent, since: a.startedAt }));

export function agentsSummary(): string {
  if (!agents.size) return 'no sub-agents';
  return [...agents.values()]
    .map((a) => `${a.id}${a.phase ? `·${a.phase}` : ''} [${a.status}] ${elapsed(a)}, ${a.steps} steps, groups ${a.session.open?.join(',') || '-'}, session ${a.session.id} — ${a.task.slice(0, 80)}\n    last: ${a.lastEvent}`)
    .join('\n');
}

export async function stopAllAgents() {
  for (const a of agents.values()) a.controller.abort();
  await Promise.allSettled([...agents.values()].map((a) => a.done));
}

const hasSession = (t: ToolSet[string]) =>
  'session' in (((t.inputSchema as { jsonSchema?: { properties?: object } }).jsonSchema?.properties) ?? {});

function ownSession(tools: ToolSet, label: string): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, t]) => {
    const run = t.execute;
    return [name, run && hasSession(t) ? { ...t, execute: (input: object, o: Parameters<typeof run>[1]) => run({ ...input, session: label }, o) } : t];
  }));
}

function start(tools: ToolSet, system: string, task: string, groups: string[], phase?: string): Agent {
  const id = `agent${++counter}`;
  const controller = new AbortController();
  const session = { ...newSession(id, system), open: known(groups) };
  const own = ownSession(tools, session.id);
  const label = phase ? `${id}·${phase}` : id;
  const agent: Agent = { id, label, task, phase, status: 'running', steps: 0, lastEvent: 'starting', startedAt: Date.now(), session, controller, done: Promise.resolve() };
  const handlers = brief(label, (e) => { if (e === 'step') agent.steps++; else agent.lastEvent = e; });
  line(`${agentTag(label)} ${dim(`started · ${session.open.join(', ') || 'core tools'} · ${fit(task, 70)}`)}`);
  const brief_ = session.open.length ? `${task}\n\n(Tool groups already open for you: ${session.open.join(', ')}.)` : task;
  agent.done = runTurn(session, brief_, {
    tools: own, handlers, label, maxSteps: config.subagentMaxSteps,
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(config.subagentTimeoutMs)]),
  }).then(
    (text) => { agent.status = 'done'; agent.result = text; line(`${agentTag(label)} ${green(`✓ done in ${elapsed(agent)}`)}`); },
    (err) => {
      agent.status = controller.signal.aborted ? 'stopped' : 'failed';
      agent.result = `${agent.status}: ${(err as Error).message}`;
      line(`${agentTag(label)} ${red(`✗ ${agent.result}`)}`);
    },
  ).finally(async () => {
    release();
    session.messages = [];
    const cleanups = (session.open ?? []).flatMap((g) => {
      const end = own[graph[g]?.cleanup ?? '']?.execute as ((input: object, o: object) => Promise<unknown>) | undefined;
      return end ? [end({}, { toolCallId: 'cleanup', messages: [] }).catch(() => undefined)] : [];
    });
    if (cleanups.length) await Promise.race([Promise.all(cleanups), new Promise((r) => setTimeout(r, 10_000))]);
  });
  agents.set(id, agent);
  return agent;
}

export function subagentTools(tools: ToolSet, system: string) {
  const groups = { type: 'array', items: { type: 'string', enum: Object.keys(graph) }, description: 'Tool groups the agent needs (see tool_graph). Core tools are always included.' };
  const spec = { type: 'object', properties: { task: { type: 'string' }, groups }, required: ['task'], additionalProperties: false };
  return {
    spawn_agent: tool({
      description: 'Start ONE background sub-agent with its own fresh context for an independent or long-running task, and keep working while it runs. ' +
        'Give it a complete, self-contained task (goal, context, constraints, how to report) and the tool groups it needs. ' +
        `Returns an id immediately; collect it with agent_result. At most ${config.maxSubagents} sub-agents run at once.`,
      inputSchema: jsonSchema<{ task: string; groups?: string[] }>(spec),
      execute: async ({ task, groups: g }) => {
        if (busy >= config.maxSubagents) return `refused: ${busy} sub-agents already running (limit ${config.maxSubagents}). Wait for one with agent_result, stop one, or use run_phase which queues.`;
        await acquire();
        const a = start(tools, system, task, g ?? []);
        return `started ${a.id} (session ${a.session.id}, groups ${a.session.open?.join(', ') || 'core only'})`;
      },
    }),

    run_phase: tool({
      description: 'Run one phase of the work as a swarm: start several sub-agents in parallel, each with its own task and tool groups, wait until ALL finish, and return all their reports. ' +
        'Use one call per phase (for example: explore → plan → implement → test → verify), feeding the previous phase\'s findings into the next phase\'s tasks. ' +
        `Tasks in one phase must be independent. Extra agents queue beyond ${config.maxSubagents} at once.`,
      inputSchema: jsonSchema<{ phase: string; agents: { task: string; groups?: string[] }[] }>({
        type: 'object', additionalProperties: false, required: ['phase', 'agents'],
        properties: { phase: { type: 'string', description: 'short phase name, e.g. explore, implement, test' }, agents: { type: 'array', minItems: 1, maxItems: 8, items: spec } },
      }),
      execute: async ({ phase, agents: list }, { abortSignal }) => {
        line(`\n${dim('━━')} phase ${phase} ${dim(`· ${list.length} agent${list.length > 1 ? 's' : ''} in parallel ━━`)}`);
        const started: Agent[] = [];
        const stop = () => started.forEach((a) => a.controller.abort());
        abortSignal?.addEventListener('abort', stop);
        await Promise.all(list.map(async ({ task, groups: g }) => {
          await acquire();
          if (abortSignal?.aborted) return release();
          const a = start(tools, system, task, g ?? [], phase);
          started.push(a);
          await a.done;
        }));
        abortSignal?.removeEventListener('abort', stop);
        const share = Math.floor(config.maxToolText / Math.max(started.length, 1)) - 200;
        line(`${dim('━━')} phase ${phase} ${dim('finished ━━')}`);
        return started.map((a) => `## ${a.id} [${a.status}] ${a.task.slice(0, 120)}\n${(a.result ?? '').slice(0, share)}`).join('\n\n') || 'phase aborted';
      },
    }),

    agent_status: tool({
      description: 'List all sub-agents with phase, status, runtime, step count, tool groups and latest activity.',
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
