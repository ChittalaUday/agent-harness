import { resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { config } from '../config.ts';
import { sandboxed, writable } from './sandbox.ts';
import type { Decision } from './approval.ts';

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
  [/id_rsa|id_ed25519|\.ssh\/|\.aws\/|\.npmrc|security\s+find-|keychain|\$\{?(DB_|LLM_API_KEY)/i, 'secrets access'],
  [/\b(psql|mysql|sqlite3|mongosh|redis-cli)\b/, 'database clients are not allowed in bash (they would expose credentials); use the sql_query tool'],
];

// .env files may be read when the user approves (never in auto mode or by the model judge).
const ENV_FILE = /(^|[\s'"/=])\.env(?!\.(example|sample|template)\b)(\.\w+)?\b/;

export function deniedCommand(command: string): string | undefined {
  return DENY_COMMANDS.find(([re]) => re.test(command))?.[1];
}

const DANGEROUS: RegExp[] = [
  /\bgit\s+push\b/,
  /\b(npm|pnpm|yarn|bun|cargo|gem|twine|poetry|dotnet|vsce)\b.*\b(publish|unpublish|login|logout|adduser|owner|deprecate|dist-tag|yank)\b/,
  /\b(npm|pnpm|yarn|bun)\b[^;&|]*\s(-g|--global)\b|\byarn\s+global\b|\b(cargo|go)\s+install\b|\bpip3?\s+install\b[^;&|]*--user/,
  /\b(brew|apt|apt-get|dnf|yum|pacman|zypper|snap|winget|choco|scoop)\s+(install|remove|uninstall|upgrade|purge)\b/,
  /\b(pip3?|pipx|uv)\s+(tool\s+)?install\b|\bpython3?\s+-m\s+pip\s+install\b/, // installs: the user approves each one
  /\b(kill|pkill|killall|taskkill)\b/,
  /\b(ssh|scp|sftp|telnet|ftp)\b|\brsync\b[^;&|]*\s\S+:/,
  /\bdocker\s+(rm|rmi|kill|stop|prune|system|volume|network|push|login)\b|\bdocker\s+compose\s+down\b/,
  /\b(crontab|systemctl|launchctl|osascript)\b|\bdefaults\s+write\b|\breg\s+(add|delete)\b/,
  /\bgit\s+config\s+--(global|system)\b|\bnpm\s+config\s+set\b/,
  /\bgh\s+(repo\s+(create|delete|edit|rename|archive)|release|secret|pr\s+(merge|close)|issue\s+(close|delete)|api)\b/,
];
const ADB_READ = /^adb\s+(-s\s+\S+\s+)?(devices|logcat|get-state|get-serialno|exec-out\s+screencap|shell\s+(getprop|dumpsys|pm\s+(list|path)|wm\s+(size|density)|settings\s+get|ps|top\s+-n|ls|cat|df|uiautomator\s+dump))\b/;
const HTTP_WRITE = /\s(-X\s*(POST|PUT|PATCH|DELETE)|--request\s+(POST|PUT|PATCH|DELETE)|-d\b|--data|-F\b|--form|-T\b|--upload-file|--post-|--method)/i;
const LOCAL_HOST = /\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])\b/;

const HOME = homedir();
const words = (text: string) => [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
const fullPath = (path: string, cwd: string) =>
  resolve(cwd, path.replace(/^~(?=[\\/]|$)/, HOME).replace(/^\$\{?HOME\}?(?=[\\/]|$)/, HOME).replace(/^\/([a-z])\//i, process.platform === 'win32' ? '$1:/' : '/$1/'));
const canWrite = (full: string) => writable.some((dir) => full === dir || full.startsWith(dir + sep));

function segmentDanger(segment: string, cmd: string): boolean {
  if (DANGEROUS.some((re) => re.test(segment))) return true;
  if (cmd === 'adb') return !ADB_READ.test(segment.trim());
  return (cmd === 'curl' || cmd === 'wget') && HTTP_WRITE.test(segment) && !LOCAL_HOST.test(segment);
}

function writeTargets(segment: string, [cmd = '', ...args]: string[]): string[] {
  const targets = [...segment.matchAll(/(?:^|[^<])>>?\s*([^\s;&|<>()]+)/g)].map((m) => m[1].replace(/^["']|["']$/g, ''));
  const files = args.filter((a) => !a.startsWith('-'));
  if (/^(rm|rmdir|unlink|mkdir|touch|chmod|chown|truncate|shred|tee)$/.test(cmd)) targets.push(...files);
  if (/^(cp|mv|ln|install|rsync)$/.test(cmd)) targets.push(...files.slice(-1));
  if (cmd === 'sed' && args.some((a) => /^-i|^--in-place/.test(a))) targets.push(...files.slice(1));
  if (cmd === 'dd') targets.push(...args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3)));
  return targets;
}

// Runs without asking unless the command is dangerous. Writes outside the workspace are refused here
// (and by the OS sandbox when there is one), so a plain build/test/edit command never needs a prompt.
export function bashDecision(command: string): Decision {
  const deny = deniedCommand(command);
  if (deny) return { type: 'denied', reason: `guardrail: ${deny}. Do not retry or work around this; choose another approach or ask the user.` };
  let cwd = config.workspace;
  let ask = !sandboxed && /\$\(|`|<\(|\beval\b/.test(command);
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    const parts = words(segment.trim().replace(/^(\w+=\S*\s+)*/, ''));
    if (parts[0] === 'cd') { if (parts[1] !== '-') cwd = fullPath(parts[1] ?? HOME, cwd); continue; }
    for (const target of writeTargets(segment, parts)) {
      const full = fullPath(target, cwd);
      if (full.includes('$')) { ask = true; continue; }
      if (!canWrite(full))
        return { type: 'denied', reason: `guardrail: "${target}" is outside the workspace. Only ${config.workspace} (and temp folders) can be written; everything else is read-only. Write inside the workspace instead.` };
    }
    ask ||= segmentDanger(segment, parts[0] ?? '');
  }
  return ENV_FILE.test(command) ? 'secret' : ask ? 'ask' : 'approved';
}
