// ~/.harness/.env: the user's saved settings and preferences. No config.ts import: main.ts loads
// this file before config reads the environment.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { env } from 'node:process';

export const dataDir = resolve(env.HARNESS_DATA || join(homedir(), '.harness'));
export const envFile = join(dataDir, '.env');

/** Writes (or replaces) these keys in ~/.harness/.env and applies them to the running process. */
export function saveSettings(values: Record<string, string>) {
  mkdirSync(dataDir, { recursive: true });
  let text = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '# harness settings · see .env.example in the install folder for every option\n';
  for (const [k, v] of Object.entries(values)) {
    const entry = `${k}='${v.replace(/'/g, '')}'`;
    const line = new RegExp(`^${k}=.*$`, 'm');
    text = line.test(text) ? text.replace(line, () => entry) : `${text.trimEnd()}\n${entry}\n`;
    env[k] = v;
  }
  writeFileSync(envFile, text, { mode: 0o600 });
}

/** Same as saveSettings, but never throws: a preference that cannot be saved still applies for this run. */
export const remember = (values: Record<string, string>) => { try { saveSettings(values); } catch { /* read-only home */ } };
