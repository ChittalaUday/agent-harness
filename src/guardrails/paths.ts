import { resolve, sep } from 'node:path';
import { config } from '../config.ts';

const SECRET_PATH = /(^|[\\/])(\.env(\.\w+)?|id_rsa|id_ed25519|\.npmrc)$|[\\/]\.(ssh|aws|gnupg)[\\/]/;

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
