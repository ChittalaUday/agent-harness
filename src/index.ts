import { config } from './config.ts';
import { loadTools } from './tools/index.ts';
import { readMemory } from './tools/memory.ts';
import { subagentTools, agentsSummary, stopAllAgents } from './subagents.ts';
import { newSession, loadSession, listSessions, compact, runTurn } from './agent.ts';
import { approvals } from './guardrails/index.ts';
import { rl, lines, write, render, dim, yellow, red } from './ui.ts';
import { databases } from './tools/sql.ts';
import { sessionIndex, formatIndex } from './tools/sessions.ts';
import { prefixCache, cacheDelta, contextLine, contextReport, type CacheCounters } from './stats.ts';

const base = `You are an autonomous engineering and QA agent (model ${config.model}, ${config.contextWindow}-token context). Today is ${new Date().toDateString()}.
Workspace: ${config.workspace}

Tools:
- Code: bash (builds, tests, git, adb, package managers; background=true for servers/watchers), read_file, write_file, edit_file.
- Browser (default, headless): Lightpanda tools (search, goto, markdown, click, fill, evaluate, screenshot, ...). Use these unless the user asks otherwise.
- Browser (headful): browser_* tools drive a visible Chrome window the user can watch (browser_navigate, browser_snapshot, browser_click, browser_type, ...). Use them ONLY when the user asks for a headful / visible / watchable browser; for that task, do all browsing with browser_* tools and call browser_snapshot to read the page.
- Android: mobile_* tools for the connected device/emulator, plus adb through bash.
- SQL: sql_query runs read-only queries on configured databases${Object.keys(databases).length ? ` (${Object.keys(databases).join(', ')})` : ' (none configured)'}.
- Memory: remember / forget durable facts across sessions; list_sessions / recall_session to pull a compact digest of earlier chats when the user refers to past work or you need its context.

Permissions: you may create, edit and delete anything inside the workspace. Everything outside it is read-only (enforced by an OS sandbox). Read-only commands and workspace builds/tests run without asking; anything with outside effects (pushing, installing on devices, POST requests, clicking on real sites) needs the user's approval.

How to work:
- Plan briefly, then act. Verify every change with real commands or tests; iterate until it works or you are truly blocked.
- Prefer reading/inspecting before changing. Keep changes minimal and inside the workspace.
- Risky actions require the user's approval. If a call is denied, read the reason and adapt. Never try to bypass a denial or guardrail (no rewording, encoding, or using another tool to do the same thing).
- Screenshots are saved to disk; you cannot see images, so inspect pages/screens with text, tree and element tools.
- Save lasting learnings (how to build/run/test, device details, user preferences) with remember.
- Be concise. Cite files, commands and URLs you relied on.`;

const memory = await readMemory();
const recent = formatIndex(await sessionIndex(undefined, 5));
const withMemory = (prompt: string) =>
  `${prompt}${memory ? `\n\nMemory from previous sessions:\n${memory}` : ''}${recent ? `\n\nRecent chats. You only see their first request below; you do NOT remember their content. Before answering anything about an earlier chat, find it with list_sessions (search a distinctive keyword), prefer the session where the work was actually done (including sub-agent sessions) over later chats that only talked about it, then call recall_session — recall more than one if unsure. Never answer from memory or guess:\n${recent}` : ''}`;

const mainSystem = withMemory(`${base}
- Delegate long-running or independent work (test suites, device flows, site exploration) to sub-agents with spawn_agent, keep coordinating, and check them with agent_status / agent_result. Give each a complete, self-contained task.`);
const subSystem = withMemory(`${base}
- You are a sub-agent working in the background on one task from the main agent. Finish it autonomously, then reply with a concise final report: what you did, results, failures, and evidence (file paths, logs, URLs).`);

const { tools: baseTools, close } = await loadTools();
const tools = { ...baseTools, ...subagentTools(baseTools, subSystem) };
write(dim(`${Object.keys(tools).length} tools · context ${config.contextWindow} · workspace ${config.workspace}\n`));

let session = newSession('main', mainSystem);
let current: AbortController | undefined;
let lastCache: CacheCounters | undefined;
rl.on('SIGINT', () => (current ? current.abort() : rl.close()));

const commands: Record<string, (arg: string) => unknown> = {
  '/help': () => write('/mode model|ask|auto (approvals) · /agents · /context · /compact · /sessions · /resume <id> · /exit · Ctrl+C aborts a turn\n'),
  '/mode': (mode: string) => {
    if (mode === 'model' || mode === 'ask' || mode === 'auto') approvals.mode = mode;
    write(yellow(`approvals: ${approvals.mode} — model: the model approves routine actions and asks you about important ones · ask: you approve every non-routine action · auto: approve everything (guardrail denials still apply)\n`));
  },
  '/agents': () => write(`${agentsSummary()}\n`),
  '/context': async () => write(`${await contextReport(session, Object.keys(tools).length, lastCache)}\n`),
  '/compact': async () => { await compact(session, session.messages, tools); write('\n'); },
  '/sessions': async () => write(`${(await listSessions()).join('\n') || 'none'}\n`),
  '/resume': async (id: string) => {
    session = { ...(await loadSession(id)), system: mainSystem };
    write(yellow(`resumed ${id} (${session.messages.length} messages)\n`));
  },
};

write(dim(`session ${session.id} · /help for commands\n`));
write('> ');
for await (const line of lines) {
  const input = line.trim();
  if (input === '/exit') break;
  const [cmd = '', ...rest] = input.split(' ');
  try {
    if (commands[cmd]) await commands[cmd](rest.join(' '));
    else if (input) {
      current = new AbortController();
      const before = await prefixCache();
      await runTurn(session, input, { tools, handlers: render, label: 'main', maxSteps: config.maxSteps, signal: current.signal });
      lastCache = cacheDelta(before, await prefixCache());
      write(`\n${contextLine(session, lastCache)}\n`);
    }
  } catch (err) {
    const msg = (err as Error).message;
    write(`\n${red('error:')} ${msg}${msg.includes('Cannot connect') ? `\n(is ${config.url} reachable? for dgx_spark run \`pnpm tunnel\`)` : ''}\n`);
  } finally {
    current = undefined;
  }
  write('> ');
}
rl.close();
await stopAllAgents();
await close();
process.exit(0);
