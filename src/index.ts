import { config } from './config.ts';
import { loadTools } from './tools/index.ts';
import { readMemory } from './tools/memory.ts';
import { subagentTools, agentsSummary, stopAllAgents, agentLoad, activeAgents } from './subagents.ts';
import { newSession, loadSession, listSessions, compact, runTurn } from './agent.ts';
import { approvals, sandboxName, sandboxed } from './guardrails/index.ts';
import { stdin } from 'node:process';
import { pasteImage, imagesIn } from './images.ts';
import { clearScreen, rl, lines, line, render, dim, yellow, red, bold, cyan, magenta, green, bar, activity, idle, userMessage, commandNames, tokens, tty, cancelQuestions } from './ui.ts';
import { databases } from './tools/sql.ts';
import { sessionIndex, formatIndex } from './tools/sessions.ts';
import { graph, graphOverview, activeTools } from './tools/graph.ts';
import { skills, skillsOverview } from './tools/skills.ts';
import { prefixCache, cacheDelta, contextLine, contextReport, type CacheCounters } from './stats.ts';

const { tools: baseTools, close } = await loadTools();

const base = `You are part of harness, an autonomous engineering and QA agent team (model ${config.model}, ${config.contextWindow}-token context). Today is ${new Date().toDateString()}.
harness was built by Uday Chittala (github.com/ChittalaUday) together with Claude (Anthropic); source: github.com/ChittalaUday/agent-harness.
Workspace: ${config.workspace}

Core tools (always available):
- Code: bash (builds, tests, git, adb, package managers; background=true for servers/watchers), read_file, write_file, edit_file.
- SQL: sql_query runs queries on configured databases (reads freely; writes are checked first)${Object.keys(databases).length ? ` (${Object.keys(databases).join(', ')})` : ' (none configured)'}.
- Memory: remember / forget durable facts across sessions; list_sessions / recall_session to pull a compact digest of earlier chats when the user refers to past work or you need its context.
- tool_graph shows the tool groups and the tools inside each group.

Tool groups:
${graphOverview()}
${skills.length ? `
Skills: proven playbooks for kinds of work. Before you start any task, and again whenever the work changes direction, check this list. If a skill fits (even partly, even if the user did not name it), your FIRST action is to call skill with its name, then follow what it returns. Choose them yourself; several can be used in one task.
${skillsOverview()}
` : ''}
Permissions: you may create, edit and delete anything inside the workspace; everything outside it is read-only${sandboxed ? ' (enforced by the OS sandbox)' : ''} and writes there are refused. Commands run without asking; only actions with outside effects (git push, publishing, global installs, killing processes, sending data to servers, remote machines, controlling devices, clicking important buttons on real sites or apps) need approval.
Risky actions require the user's approval. If a call is denied, read the reason and adapt. Never try to bypass a denial or guardrail (no rewording, encoding, or using another tool to do the same thing).
Save lasting learnings (how to build/run/test, device details, user preferences) with remember. Be concise. Cite files, commands and URLs you relied on.`;

const memory = await readMemory();
const recent = formatIndex(await sessionIndex(undefined, 5));
const withMemory = (prompt: string) =>
  `${prompt}${memory ? `\n\nMemory from previous sessions:\n${memory}` : ''}${recent ? `\n\nRecent chats. You only see their first request below; you do NOT remember their content. Before answering anything about an earlier chat, find it with list_sessions (search a distinctive keyword), prefer the session where the work was actually done (including sub-agent sessions) over later chats that only talked about it, then call recall_session — recall more than one if unsure. Never answer from memory or guess:\n${recent}` : ''}`;

const mainSystem = withMemory(`${base}

You are the COORDINATOR. Sub-agents do the work; you plan, delegate, review and report.
- Do work yourself only for quick checks (read a file, one read-only command) or answering from results you already have. Anything needing a browser, device or computer, or more than a few steps, goes to sub-agents.
- Split the work into phases, e.g. explore → plan → implement → test → verify (skip what does not apply). Run each phase with run_phase: several independent agents in parallel, each with a complete, self-contained task (goal, context, constraints, what to report) and only the tool groups it needs.
- Feed each phase's findings (paths, ids, URLs, errors, decisions) into the next phase's tasks. Agents share the workspace, so never give two agents in the same phase the same files to edit.
- Use spawn_agent + agent_result for a single background job while you keep talking with the user.
- When a skill fits the whole job, load it and let it drive the phases; when one fits a sub-task, tell that agent to load it (e.g. "load the tdd skill and follow it").
- Review reports critically. If something failed or is unverified, run another phase to fix or verify it. Then give the user a concise answer with evidence.`);
const subSystem = withMemory(`${base}

You are a SUB-AGENT working on one task from the coordinator.
- Groups listed for your task are already open. If you need another group, call open_tools with its name (group names are not tools themselves).
- Screenshots from browser, mobile and computer tools are attached to the next message as images. Look at them to check what is really on screen.
- Computer use (computer_* tools) runs with your own agent cursor and does not disturb the user's mouse or focus. Find the app/window with computer_list_apps / computer_list_windows, call computer_get_window_state before acting, prefer element actions (element_index with the snapshot_id it returned) over pixel clicks, and re-snapshot after each action to verify. If the tree comes back empty or degraded, wait and re-snapshot, or act by pixel from the screenshot.
- Load a skill with the skill tool whenever one fits your task, and follow it.
- Use the headless browser group for web work unless your task asks for a visible browser.
- Finish autonomously, then reply with a concise final report: what you did, results, failures, and evidence (file paths, logs, URLs, screenshots).`);

const core = activeTools(baseTools).filter((name) => name !== 'open_tools');
const tools = { ...Object.fromEntries(core.map((name) => [name, baseTools[name]])), ...subagentTools(baseTools, subSystem) };

let session = newSession('main', mainSystem);
let current: AbortController | undefined;
let lastCache: CacheCounters | undefined;
const shortModel = config.model.split('/').at(-1);
bar.info = () => {
  const { running, queued } = agentLoad();
  const agents = running ? `${running} agent${running > 1 ? 's' : ''} working${queued ? ` · ${queued} queued` : ''}` : 'no agents working';
  const used = session.lastInputTokens / config.contextWindow;
  return [shortModel ?? '', `approvals ${approvals.mode}`, `context ${tokens(session.lastInputTokens)}/${tokens(config.contextWindow)} (${Math.round(used * 100)}%)`, agents];
};
bar.agents = () => activeAgents().map((a) => [a.label, `${Math.floor((Date.now() - a.since) / 1000)}s ${a.lastEvent}`]);
const stop = () => { current?.abort(); cancelQuestions(); };
rl.on('SIGINT', () => (current ? stop() : rl.close()));
const MODE_ORDER = ['model', 'ask', 'auto'] as const;
if (tty) stdin.on('keypress', (_s, key: { name?: string; ctrl?: boolean; shift?: boolean } | undefined) => {
  if (key?.name === 'escape') stop();
  else if (key?.ctrl && key.name === 'l') clearScreen();
  else if (key?.shift && key.name === 'tab') {
    approvals.mode = MODE_ORDER[(MODE_ORDER.indexOf(approvals.mode) + 1) % MODE_ORDER.length];
    line(dim(`approvals: ${approvals.mode}`));
  } else if (key?.ctrl && key.name === 'v') {
    void pasteImage().then((tag) => (tag ? rl.write(`${tag} `) : line(dim('no image on the clipboard (to attach a file, drag it into the terminal)'))));
  }
});

const MODES = `${bold('model')} the model approves routine actions and asks you about important ones · ${bold('ask')} you approve every non-routine action · ${bold('auto')} approve everything (guardrails still apply)`;
const help: [string, string][] = [
  ['/help', 'show this list'],
  ['/new', 'start a fresh conversation'],
  ['/mode model|ask|auto', 'how tool approvals work'],
  ['/agents', 'list sub-agents and what they are doing'],
  ['/context', 'context window, cache and session details'],
  ['/compact', 'summarize the conversation now to free context'],
  ['/sessions', 'list saved conversations'],
  ['/resume <id>', 'continue a saved conversation'],
  ['/exit', 'quit (or Ctrl+D)'],
];
const keys: [string, string][] = [
  ['Enter', 'send (you can type the next message while the agent works)'],
  ['Esc / Ctrl+C', 'stop the current turn · Ctrl+C when idle quits'],
  ['↑ / ↓', 'previous / next message (kept between sessions)'],
  ['Tab', 'complete a /command'],
  ['Shift+Tab', 'switch approval mode (model → ask → auto)'],
  ['Ctrl+V', 'paste an image from the clipboard (or drag an image file in)'],
  ['Ctrl+L', 'clear the screen'],
  ['Ctrl+A / E · Ctrl+U / K / W', 'start / end of line · delete before / after / word'],
  ['Ctrl+D', 'quit'],
];
const table = (title: string, rows: [string, string][]) => `${bold(title)}\n${rows.map(([k, d]) => `  ${cyan(k.padEnd(30))}${dim(d)}`).join('\n')}`;
const commands: Record<string, (arg: string) => unknown> = {
  '/help': () => line(`\n${table('Commands', help)}\n\n${table('Keys', keys)}\n`),
  '/new': () => { session = newSession('main', mainSystem); line(yellow(`new conversation ${session.id}`)); },
  '/mode': (mode: string) => {
    if (mode === 'model' || mode === 'ask' || mode === 'auto') approvals.mode = mode;
    else if (mode) line(red(`unknown mode "${mode}"`));
    line(`${yellow(`approvals: ${approvals.mode}`)}\n${dim(MODES)}`);
  },
  '/agents': () => line(agentsSummary()),
  '/context': async () => line(await contextReport(session, `${activeTools(tools, session.open).length}/${Object.keys(tools).length} tools active · open groups: ${session.open?.join(', ') || 'none'}`, lastCache)),
  '/compact': async () => { activity('compacting'); try { await compact(session, session.messages, tools); } finally { idle(); } },
  '/sessions': async () => line((await listSessions()).join('\n') || 'no saved conversations yet'),
  '/resume': async (id: string) => {
    if (!id) return line(red('usage: /resume <id>  (see /sessions)'));
    session = { ...(await loadSession(id.trim())), system: mainSystem };
    line(yellow(`resumed ${session.id} (${session.messages.length} messages)`));
  },
};
commandNames.push(...Object.keys(commands), '/exit');

const tip = (text: string) => `${dim('│')} ${text}`;
line([
  '',
  ...((process.stdout.columns ?? 80) >= 64 ? [
    `   ${magenta('◆')}     ${bold('┬ ┬╭─╮┬─╮╭╮╭╭─╮╭─╮╭─╮')}`,
    ` ${dim('╭─┼─╮')}   ${bold('├─┤├─┤├┬╯│││├┤ ╰─╮╰─╮')}`,
    ` ${cyan('◆ ◆ ◆')}   ${bold('┴ ┴┴ ┴┴╰─╯╰╯╰─╯╰─╯╰─╯')}  ${dim('autonomous engineering & QA agent')}`,
    '',
  ] : [`${magenta(bold('◆ harness'))}  ${dim('autonomous engineering & QA agent')}`]),
  tip(`${dim('model')}      ${shortModel} ${dim(`· ${tokens(config.contextWindow)} context`)}`),
  tip(`${dim('workspace')}  ${config.workspace}`),
  tip(`${dim('tools')}      ${core.length} core · ${Object.keys(graph).length} groups (${Object.keys(graph).join(', ') || 'none'}) · ${skills.length} skills`),
  tip(`${dim('session')}    ${session.id}`),
  tip(`${dim('safety')}     writes only inside the workspace · ${sandboxed ? sandboxName : 'command checks (install bubblewrap on Linux for an OS sandbox)'}`),
  '',
  dim(`Ask for anything: "test the login page on localhost:3000", "why does npm test fail?". Type /help for commands.`),
].join('\n'));

let queued = 0;
const first = process.env.HARNESS_FIRST_MESSAGE?.trim();
delete process.env.HARNESS_FIRST_MESSAGE;
const inputs = (async function* () { if (first) yield first; for (;;) { const next = await lines.next(); if (next.done) return; yield next.value; } })();
rl.on('line', () => { if (current) { queued++; line(dim(`  (queued, ${queued} waiting — runs after the current turn)`)); } });

for await (const raw of inputs) {
  if (queued) queued--;
  const input = raw.trim();
  if (!input) continue;
  if (input === '/exit' || input === '/quit') break;
  const [cmd = '', ...rest] = input.split(' ');
  userMessage(input);
  const started = Date.now();
  try {
    if (commands[cmd]) await commands[cmd](rest.join(' '));
    else if (cmd.startsWith('/')) line(red(`unknown command ${cmd} · /help lists them`));
    else {
      current = new AbortController();
      bar.tokens = 0;
      bar.rate = '';
      activity('thinking');
      const images = await imagesIn(input);
      if (images.length) line(dim(`  📎 ${images.length} image${images.length > 1 ? 's' : ''} attached`));
      const before = await prefixCache();
      await runTurn(session, input, { tools, handlers: render, label: 'main', maxSteps: config.maxSteps, signal: current.signal, images });
      lastCache = cacheDelta(before, await prefixCache());
      line(`\n${green('✓')} ${dim(`done in ${((Date.now() - started) / 1000).toFixed(1)}s`)}  ${contextLine(session, lastCache)}`);
    }
  } catch (err) {
    const msg = (err as Error).message;
    const hint = /Cannot connect|ECONNREFUSED|fetch failed|ENOTFOUND|timed out/i.test(msg)
      ? `\n  ${dim(`The model server at ${config.url} is not reachable. Check that it is running, or run "harness setup" to change it.`)}`
      : '';
    line(`\n${red('✗ error:')} ${msg === 'aborted' ? 'stopped' : msg}${hint}`);
  } finally {
    current = undefined;
    idle();
  }
}
line(dim('bye'));
rl.close();
await stopAllAgents();
await close();
process.exit(0);
