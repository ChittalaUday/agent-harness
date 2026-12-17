import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { config } from '../config.ts';

export const writable = [...new Set([
  config.workspace, tmpdir(), '/tmp', '/private/tmp', '/private/var/folders', '/dev',
  ...['.npm', '.cache', '.gradle', '.android', '.cargo/registry', 'Library/Caches', 'Library/pnpm', '.local/share/pnpm'].map((d) => resolve(homedir(), d)),
])];

const PROFILE = `(version 1)(allow default)(deny file-write*)(allow file-write* ${writable.map((_, i) => `(subpath (param "W${i}"))`).join(' ')})`;
const seatbelt = (command: string): [string, string[]] =>
  ['/usr/bin/sandbox-exec', [...writable.flatMap((p, i) => ['-D', `W${i}=${p}`]), '-p', PROFILE, 'bash', '-c', command]];
const binds = writable.filter((p) => p !== '/dev' && existsSync(p)).flatMap((p) => ['--bind', p, p]);
const bubblewrap = (command: string): [string, string[]] =>
  ['bwrap', ['--ro-bind', '/', '/', '--dev-bind', '/dev', '/dev', ...binds, '--die-with-parent', 'bash', '-c', command]];

const works = (wrap: (c: string) => [string, string[]]) => {
  try { const [file, args] = wrap('true'); execFileSync(file, args, { stdio: 'ignore', timeout: 10_000 }); return true; } catch { return false; }
};

const wrapper = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? seatbelt
  : process.platform === 'linux' && works(bubblewrap) ? bubblewrap
  : undefined;

export const sandboxed = wrapper !== undefined;
export const sandboxName = wrapper === seatbelt ? 'macOS sandbox' : wrapper === bubblewrap ? 'bubblewrap' : 'none';

export function shellCommand(command: string): [string, string[]] {
  return wrapper ? wrapper(command) : [process.env.HARNESS_BASH || 'bash', ['-c', command]];
}
