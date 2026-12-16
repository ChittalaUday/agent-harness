import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import type { ToolApprovalStatus, ToolSet } from 'ai';
import { config } from './config.ts';
import { ask, red, dim } from './ui.ts';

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

const LOCAL_AUTO = new Set(['read_file', 'write_file', 'edit_file', 'sql_query', 'remember', 'forget', 'spawn_agent', 'agent_status', 'agent_result', 'agent_stop', 'screenshot']);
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

export const approvals = { auto: false, always: new Set<string>() };

const alwaysKey = (toolName: string, input: unknown) =>
  toolName === 'bash' ? `bash:${String((input as { command?: string }).command ?? '').trim().split(/\s+/)[0]}` : toolName;

type Call = { toolCall: { toolName: string; input: unknown }; tools?: ToolSet };

export function approver(label: string) {
  return async ({ toolCall: { toolName, input }, tools }: Call): Promise<ToolApprovalStatus> => {
    const decision = policy(toolName, input, tools);
    if (decision !== 'ask') return decision;
    const key = alwaysKey(toolName, input);
    if (approvals.auto || approvals.always.has(key)) return 'approved';

    const shown = toolName === 'bash' ? String((input as { command?: string }).command) : JSON.stringify(input);
    const answer = await ask(
      `\n${red('approve?')} [${label}] ${toolName} ${dim(shown.length > 400 ? `${shown.slice(0, 400)}…` : shown)}\n` +
        `  y = yes, a = always allow ${key}, n = no, or type a reason/instruction to deny > `,
    );
    if (answer === 'y' || answer === 'yes') return 'approved';
    if (answer === 'a') { approvals.always.add(key); return 'approved'; }
    return { type: 'denied', reason: answer && answer !== 'n' ? `user denied: ${answer}` : 'user denied this call' };
  };
}
