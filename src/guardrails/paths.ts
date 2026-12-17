import { resolve, sep } from 'node:path';
import { config } from '../config.ts';

// Keys and credentials are never readable. .env files are, but only after the user approves (see approval.ts).
const SECRET_PATH = /(^|[\\/])(id_rsa|id_ed25519|\.npmrc)$|[\\/]\.(ssh|aws|gnupg)[\\/]/;
const ENV_FILE = /(^|[\\/])\.env(\.(?!(example|sample|template)$)\w+)?$/;
const granted = new Set<string>();

/** The full path when `input.path` is a real .env file (not .env.example), else undefined. */
export const envFile = (input: unknown): string | undefined => {
  const { path } = (input ?? {}) as { path?: unknown };
  const full = typeof path === 'string' ? resolve(config.workspace, path) : '';
  return ENV_FILE.test(full) ? full : undefined;
};
export const grantEnvFile = (full: string) => granted.add(full);

const inside = (full: string, dir: string) => full === dir || full.startsWith(dir + sep);

export function readablePath(path: string): string {
  const full = resolve(config.workspace, path);
  if (SECRET_PATH.test(full)) throw new Error(`guardrail: ${path} looks like a secrets file`);
  if (ENV_FILE.test(full) && !granted.has(full)) throw new Error(`guardrail: ${path} is an .env file; the user has not approved access`);
  return full;
}

export function writablePath(path: string): string {
  const full = readablePath(path);
  if (!inside(full, config.workspace)) throw new Error(`guardrail: only ${config.workspace} is writable; ${path} is read-only`);
  return full;
}
