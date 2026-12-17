#!/usr/bin/env node
// Entry point: update → settings → model setup → trusted folder → start the agent.
// Nothing here may import config.ts statically: config reads the environment this file prepares.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { env, argv, cwd, exit, stdin, stdout } from 'node:process';
import { parseEnv } from 'node:util';

const appDir = resolve(import.meta.dirname, '..');
const dataDir = resolve(env.HARNESS_DATA || join(homedir(), '.harness'));
const envFile = join(dataDir, '.env');
const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as { version: string };
const interactive = Boolean(stdin.isTTY && stdout.isTTY);
const c = (code: string) => (t: string) => (stdout.isTTY ? `\x1b[${code}m${t}\x1b[0m` : t);
const [bold, dim, yellow, magenta, green] = ['1', '2', '33', '35', '32'].map(c);

const [command = '', ...rest] = argv.slice(2);
if (command === '--help' || command === '-h') {
  console.log(`${magenta(bold('harness'))} ${dim(version)} · terminal AI agent

  harness                 start in the current folder (it becomes the workspace)
  harness "fix the tests" start and send a first message
  harness setup           choose the model server again
  harness update          update now
  harness --version       print the version

Settings live in ${envFile} (see .env.example for every option).`);
  exit(0);
}
if (command === '--version' || command === '-v') { console.log(version); exit(0); }

const git = (...args: string[]) =>
  execFileSync('git', ['-C', appDir, ...args], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// Fast-forward a clean git install to its upstream; never touches local changes.
function update(force: boolean) {
  if ((env.HARNESS_NO_UPDATE && !force) || !existsSync(join(appDir, '.git'))) return;
  try {
    if (git('status', '--porcelain', '--untracked-files=no')) return;
    git('rev-parse', '@{upstream}');
    git('fetch', '--quiet');
    const behind = Number(git('rev-list', '--count', 'HEAD..@{upstream}'));
    if (!behind) return force ? console.log('already up to date') : undefined;
    const before = git('rev-parse', 'HEAD');
    git('merge', '--ff-only', '--quiet', '@{upstream}');
    if (/^(package\.json|pnpm-lock\.yaml)$/m.test(git('diff', '--name-only', before, 'HEAD'))) {
      execFileSync('npx', ['--yes', 'pnpm@9.15.9', 'install', '--frozen-lockfile', '--prod', '--silent'],
        { cwd: appDir, stdio: 'ignore', timeout: 300_000, shell: process.platform === 'win32' });
    }
    console.log(dim(`updated harness (${behind} new change${behind === 1 ? '' : 's'})`));
  } catch {
    if (force) console.log('update failed: check your network, or run git pull in ' + appDir);
  }
}
update(command === 'update');
if (command === 'update') exit(0);

// Settings: the real environment wins, then the remote config, then ~/.harness/.env.
const apply = (text: string, keep: Set<string>) => {
  for (const [k, v] of Object.entries(parseEnv(text))) if (!keep.has(k)) env[k] = v;
};
const fromShell = new Set(Object.keys(env));
if (existsSync(envFile)) apply(readFileSync(envFile, 'utf8'), fromShell);
if (env.HARNESS_CONFIG_URL) {
  try {
    const res = await fetch(env.HARNESS_CONFIG_URL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    apply(await res.text(), fromShell);
  } catch (err) {
    console.log(yellow(`could not load remote settings from HARNESS_CONFIG_URL (${(err as Error).message}); using local ones`));
  }
}

function saveSettings(values: Record<string, string>) {
  mkdirSync(dataDir, { recursive: true });
  let text = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '# harness settings · see .env.example in the install folder for every option\n';
  for (const [k, v] of Object.entries(values)) {
    const entry = `${k}='${v.replace(/'/g, '')}'`;
    text = new RegExp(`^${k}=.*$`, 'm').test(text) ? text.replace(new RegExp(`^${k}=.*$`, 'm'), () => entry) : `${text.trimEnd()}\n${entry}\n`;
    env[k] = v;
  }
  writeFileSync(envFile, text, { mode: 0o600 });
}

const rl = interactive ? createInterface({ input: stdin, output: stdout }) : undefined;
const question = async (q: string, fallback = '') => ((await rl!.question(q)).trim() || fallback);

async function setup() {
  console.log(`\n${magenta(bold('◆ harness setup'))}\nharness talks to any OpenAI-compatible model server (vLLM, Ollama, LM Studio, a gateway, OpenAI…).\n`);
  const url = (await question(`Server URL ${dim('[http://localhost:11434/v1]')}: `, 'http://localhost:11434/v1')).replace(/\/+$/, '');
  const key = await question(`API key ${dim('(leave empty if none)')}: `);
  let models: string[] = [];
  try {
    const res = await fetch(`${url}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(5000) });
    models = ((await res.json()) as { data: { id: string }[] }).data.map((m) => m.id);
  } catch {
    console.log(yellow('  could not list models from that server; type the model name yourself'));
  }
  models.forEach((m, i) => console.log(`  ${bold(String(i + 1))}. ${m}`));
  const pick = await question(models.length ? `Model ${dim('[1]')}: ` : 'Model name: ', models.length ? '1' : '');
  const model = models[Number(pick) - 1] ?? pick;
  if (!model) { console.log('A model name is required.'); exit(1); }
  saveSettings({ LLM_URL: url, LLM_MODEL: model, ...(key ? { LLM_API_KEY: key } : {}) });
  console.log(green(`✓ saved to ${envFile}`) + dim(' · run "harness setup" to change it\n'));
}

if (command === 'setup' || !env.LLM_URL || !env.LLM_MODEL) {
  if (!rl) {
    console.error(`harness needs a model server. Set LLM_URL and LLM_MODEL (in ${envFile} or the environment), or run "harness setup" in a terminal.`);
    exit(1);
  }
  await setup();
}

// Trusted folders: the folder harness starts in becomes the only place it may change files.
const workspace = realpathSync(resolve(env.HARNESS_WORKSPACE || cwd()));
const trustFile = join(dataDir, 'trusted.json');
const trusted: string[] = existsSync(trustFile) ? JSON.parse(readFileSync(trustFile, 'utf8')) : [];
if (!trusted.includes(workspace) && env.HARNESS_TRUSTED !== '1') {
  if (!rl) {
    console.error(`${workspace} is not a trusted folder. Run harness there in a terminal once, or set HARNESS_TRUSTED=1.`);
    exit(1);
  }
  const broad = workspace === homedir() || workspace === parse(workspace).root;
  console.log(`\n${bold('Do you trust the files in this folder?')}\n  ${workspace}\n` +
    dim('harness can read files anywhere, but it can only create, change or delete files inside this folder.\n') +
    (broad ? yellow('⚠ This is your whole home folder or the drive root. Opening a project folder is safer.\n') : '') +
    `\n  ${bold('1')}. Yes, trust this folder\n  ${bold('2')}. Yes, only this time\n  ${bold('3')}. No, exit\n`);
  const answer = await question(`Choose ${dim('[1]')}: `, '1');
  if (answer === '1') {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(trustFile, JSON.stringify([...trusted, workspace], null, 2));
  } else if (answer !== '2') exit(0);
}
rl?.close();

env.HARNESS_WORKSPACE = workspace;
if (command && command !== 'setup') env.HARNESS_FIRST_MESSAGE = [command, ...rest].join(' ');
await import('./index.ts');
