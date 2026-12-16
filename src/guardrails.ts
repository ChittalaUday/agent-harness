import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import { generateText, type ModelMessage, type ToolApprovalStatus, type ToolSet } from 'ai';
import { config, model } from './config.ts';
import { ask, write, red, dim, green } from './ui.ts';

const DENY_COMMANDS: [RegExp, string][] = [
  [/\bsudo\b|\bsu\s+-?\w*\s*$|\bdoas\b/, 'privilege escalation'],
  [/\brm\s+-\w*[rR]\w*\s+(-\w+\s+)*(\/|~|\$HOME|\*)(\s|$)/, 'recursive delete of /, ~ or *'],
  [/\bmkfs|\bdd\s+.*of=\/dev\/|>\s*\/dev\/(sd|disk|nvme)/, 'raw disk write'],
  [/:\(\)\s*\{.*\};\s*:/, 'fork bomb'],
  [/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, 'piping a remote script into a shell'],
  [/\bgit\s+push\b.*(--force\b|-f\b|--mirror)|\bgit\s+push\b.*\b(main|master)\b/, 'force push / push to default branch'],
  [/\bgit\s+(reset\s+--hard|clean\s+-\w*f)/, 'destructive git command'],
  [/\b(shutdown|reboot|halt|launchctl\s+unload)\b/, 'host power / service control'],
  [/\badb\b.*\b(reboot|root|remount|disable-verity|unlock)\b|\badb\b.*\b(wipe|recovery|factory)/, 'destructive adb command'],
  [/\bchmod\s+-R\s+777|\bchown\s+-R\b/, 'recursive permission rewrite'],
  [/(^|[\s'"/])\.env(\.\w+)?\b|id_rsa|id_ed25519|\.ssh\/|\.aws\/|\.npmrc|security\s+find-|keychain|\$\{?DB_/i, 'secrets access'],
  [/\b(psql|mysql|sqlite3|mongosh|redis-cli)\b/, 'database clients are not allowed in bash; use the read-only sql_query tool'],
];
const SECRET_PATH = /(^|\/)(\.env(\.\w+)?|id_rsa|id_ed25519|\.npmrc)$|\/\.(ssh|aws|gnupg)\//;

export function deniedCommand(command: string): string | undefined {
  return DENY_COMMANDS.find(([re]) => re.test(command))?.[1];
}

const inside = (full: string, dir: string) => full === dir || full.startsWith(dir + sep);

export function readablePath(path: string): string {
  const full = resolve(config.workspace, path);
  if (SECRET_PATH.test(full)) throw new Error(`guardrail: ${path} looks like a secrets file`);
  return full;
}

export function writablePath(path: string): string {
  const full = readablePath(path);
  if (!inside(full, config.workspace)) throw new Error(`guardrail: only ${config.workspace} is writable; ${path} is read-only`);
  return full;
}

export const sandboxed = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const writable = [
  config.workspace, '/private/tmp', '/private/var/folders', '/dev',
  ...['.npm', '.cache', '.gradle', '.android', '.cargo/registry', 'Library/Caches', 'Library/pnpm'].map((d) => resolve(homedir(), d)),
];
const PROFILE = `(version 1)(allow default)(deny file-write*)(allow file-write* ${writable.map((_, i) => `(subpath (param "W${i}"))`).join(' ')})`;

export function shellCommand(command: string): [string, string[]] {
  return sandboxed
    ? ['/usr/bin/sandbox-exec', [...writable.flatMap((p, i) => ['-D', `W${i}=${p}`]), '-p', PROFILE, 'bash', '-c', command]]
    : ['bash', ['-c', command]];
}

const READ_CMDS = new Set(('cd ls pwd cat head tail wc grep egrep rg find fd tree file stat which whereis type echo printf date uname whoami hostname ' +
  'df du ps top sort uniq cut tr awk sed jq yq diff cmp comm column nl xxd od strings basename dirname realpath readlink sleep true false test lsof').split(' '));
const WORKSPACE_CMDS = new Set(('mkdir touch cp mv rm ln chmod tee tar unzip zip gzip gunzip patch node npm npx pnpm yarn bun deno tsc ' +
  'python python3 pip pip3 pytest uv make cmake gradle ./gradlew mvn cargo go rustc java javac kotlinc swift xcodebuild jest vitest playwright').split(' '));
const GIT_READ = /^(status|diff|log|show|branch|remote|ls-files|blame|rev-parse|describe|tag|grep|reflog|shortlog|fetch)$/;
const GIT_WRITE = /^(add|commit|checkout|switch|restore|stash|init|mv|rm|merge|rebase|cherry-pick|pull|clone|worktree|apply)$/;
const ADB_READ = /^adb\s+(-s\s+\S+\s+)?(devices|logcat|get-state|get-serialno|exec-out\s+screencap|shell\s+(getprop|dumpsys|pm\s+(list|path)|wm\s+(size|density)|settings\s+get|ps|top\s+-n|ls|cat|df|uiautomator\s+dump))\b/;
const HTTP_WRITE = /\s(-X\s*(POST|PUT|PATCH|DELETE)|--request\s+(POST|PUT|PATCH|DELETE)|-d\b|--data|-F\b|--form|-T\b|--upload-file|--post-|--method)/i;
const PKG_REMOTE = /\b(publish|unpublish|login|logout|adduser|token|owner|deprecate|dist-tag)\b/;

function segmentAllowed(segment: string): boolean {
  const words = segment.trim().replace(/^(\w+=\S*\s+)*/, '').split(/\s+/);
  const [cmd = '', sub = ''] = words;
  if (!cmd) return true;
  if (cmd === 'git') return GIT_READ.test(sub) || (sandboxed && GIT_WRITE.test(sub));
  if (cmd === 'adb') return ADB_READ.test(segment.trim());
  if (cmd === 'curl' || cmd === 'wget') return !HTTP_WRITE.test(segment);
  if (cmd === 'find') return !/\s-(exec|execdir|ok|delete)\b/.test(segment);
  if (cmd === 'sed') return !/\s-i\b/.test(segment) || sandboxed;
  if (WORKSPACE_CMDS.has(cmd)) return sandboxed && !PKG_REMOTE.test(segment);
  return READ_CMDS.has(cmd);
}

export function bashAllowed(command: string): boolean {
  if (/\$\(|`|<\(|\beval\b|\bsource\b|\bxargs\b/.test(command)) return false;
  if (!sandboxed && />/.test(command.replace(/[12]?>\s*&?[12]|>\s*\/dev\/null/g, ''))) return false;
  return command.split(/&&|\|\||[;|\n]/).every(segmentAllowed);
}

const LOCAL_AUTO = new Set(['read_file', 'write_file', 'edit_file', 'sql_query', 'remember', 'forget', 'spawn_agent', 'agent_status', 'agent_result', 'agent_stop', 'screenshot', 'acceptCookies']);
type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean };

export type Decision = 'approved' | 'ask' | { type: 'denied'; reason: string };

export function policy(toolName: string, input: unknown, tools?: ToolSet): Decision {
  if (toolName === 'bash') {
    const command = String((input as { command?: string }).command ?? '');
    const deny = deniedCommand(command);
    if (deny) return { type: 'denied', reason: `guardrail: ${deny}. Do not retry or work around this; choose another approach or ask the user.` };
    return bashAllowed(command) ? 'approved' : 'ask';
  }
  const hints = (tools?.[toolName] as { metadata?: { annotations?: Annotations } } | undefined)?.metadata?.annotations;
  return LOCAL_AUTO.has(toolName) || hints?.readOnlyHint || hints?.destructiveHint === false ? 'approved' : 'ask';
}

const INTERACTIONS = new Set(['click', 'press']);
const IMPORTANT = new RegExp('\\b(buy|purchase|pay|payment|checkout|check out|place order|order now|subscribe|unsubscribe|delete|remove|destroy|erase|wipe|' +
  'send|transfer|withdraw|publish|post|tweet|share|invite|donate|book now|reserve|confirm|approve|sign (the )?(contract|agreement)|' +
  'deactivate|close (my )?account|cancel (my )?(account|subscription|order|plan|booking)|upgrade|downgrade|refund)\\b', 'i');

export const isImportant = (label: string) => IMPORTANT.test(label);

type Run = (input: unknown, options: unknown) => Promise<unknown>;
const textOf = (result: unknown) =>
  ((result as { content?: { text?: string }[] } | null)?.content ?? []).map((c) => c.text ?? '').join(' ');

export async function elementLabel(toolName: string, input: unknown, tools?: ToolSet): Promise<string | undefined> {
  const { selector, backendNodeId, key } = (input ?? {}) as { selector?: string; backendNodeId?: number; key?: string };
  const call = (name: string, args: object) => (tools?.[name]?.execute as Run | undefined)?.(args, { toolCallId: 'approval-check', messages: [] });
  try {
    if (backendNodeId) return textOf(await call('nodeDetails', { backendNodeId }));
    const target = selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.activeElement';
    const withForm = toolName === 'press' && /enter/i.test(key ?? '');
    const script = `(() => { const e = ${target}; if (!e) return ''; const f = ${withForm} && e.closest('form');
      return [e.innerText, e.value, e.getAttribute('aria-label'), e.title, f && [...f.querySelectorAll('button,[type=submit]')].map((b) => b.innerText || b.value).join(' '), f && f.action]
        .filter(Boolean).join(' | ').slice(0, 300); })()`;
    const label = textOf(await call('evaluate', { script }));
    return label || undefined;
  } catch {
    return undefined;
  }
}

export type ApprovalMode = 'model' | 'ask' | 'auto';
export const approvals: { mode: ApprovalMode; always: Set<string> } = { mode: 'model', always: new Set<string>() };

const JUDGE = `You are the approval gate for an autonomous QA / testing agent. Decide whether a tool call may run without the user, or needs the user's attention.
ALLOW routine testing work: navigating and clicking ordinary UI (login, menus, tabs, next, search, forms with test data), running local builds/tests/scripts,
installing and driving the app under test on an emulator or test device (adb install, input, am start), reading logs, local dev servers,
requests to localhost / test / staging hosts, killing processes the agent started.
ASK for anything with real-world, external or irreversible effects: payments or purchases, messages/emails to real people, publishing or posting,
deleting or changing real (production) data or accounts, pushing code or releases, entering credentials on real third-party sites,
acting on production hosts or a physical personal device, or anything that does not fit the user's task.
Reply with JSON only: {"decision":"allow"|"ask","reason":"<max 15 words>"}`;

const lastUserText = (messages: ModelMessage[] = []) => {
  const m = [...messages].reverse().find((x) => x.role === 'user');
  return typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
};

export async function judge(toolName: string, input: unknown, task: string, label?: string): Promise<{ allow: boolean; reason: string }> {
  try {
    const { text } = await generateText({
      model, system: JUDGE, maxOutputTokens: 200, temperature: 0,
      providerOptions: { llm: { chat_template_kwargs: { enable_thinking: false } } },
      prompt: `User's task: ${task.slice(0, 1500)}\nTool: ${toolName}\nInput: ${JSON.stringify(input).slice(0, 1500)}${label ? `\nTarget element: ${label}` : ''}`,
      abortSignal: AbortSignal.timeout(30_000),
    });
    const decision = /"decision"\s*:\s*"(allow|ask)"/.exec(text)?.[1];
    const reason = /"reason"\s*:\s*"([^"]*)"/.exec(text)?.[1] ?? '';
    return { allow: decision === 'allow', reason: decision ? reason : `unclear judge reply: ${text.slice(0, 80)}` };
  } catch (err) {
    return { allow: false, reason: `judge unavailable: ${(err as Error).message}` };
  }
}

const alwaysKey = (toolName: string, input: unknown) =>
  toolName === 'bash' ? `bash:${String((input as { command?: string }).command ?? '').trim().split(/\s+/)[0]}` : toolName;

type Call = { toolCall: { toolName: string; input: unknown }; tools?: ToolSet; messages?: ModelMessage[] };

export function approver(label: string) {
  return async ({ toolCall: { toolName, input }, tools, messages }: Call): Promise<ToolApprovalStatus> => {
    const decision = policy(toolName, input, tools);
    if (decision !== 'ask') return decision;
    const key = alwaysKey(toolName, input);
    if (approvals.mode === 'auto' || approvals.always.has(key)) return 'approved';

    const target = INTERACTIONS.has(toolName) ? await elementLabel(toolName, input, tools) : undefined;
    const important = target !== undefined && isImportant(target);
    if (target && !important) return 'approved';

    let why = important ? 'important action' : '';
    if (!important && approvals.mode === 'model') {
      const verdict = await judge(toolName, input, lastUserText(messages), target);
      if (verdict.allow) { write(`\n${green('✓')} ${dim(`[${label}] auto-approved ${toolName}: ${verdict.reason}`)}`); return 'approved'; }
      why = verdict.reason;
    }

    const shown = `${toolName === 'bash' ? String((input as { command?: string }).command) : JSON.stringify(input)}${target ? `  "${target}"` : ''}`;
    const answer = await ask(
      `\n${red('approve?')} [${label}] ${toolName} ${dim(shown.length > 400 ? `${shown.slice(0, 400)}…` : shown)}${why ? `\n  ${red('why:')} ${why}` : ''}\n` +
        `  y = yes, a = always allow ${key}, n = no, or type a reason/instruction to deny > `,
    );
    if (answer === 'y' || answer === 'yes') return 'approved';
    if (answer === 'a') { approvals.always.add(key); return 'approved'; }
    return { type: 'denied', reason: answer && answer !== 'n' ? `user denied: ${answer}` : 'user denied this call' };
  };
}
