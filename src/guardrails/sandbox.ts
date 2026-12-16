import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { config } from '../config.ts';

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
