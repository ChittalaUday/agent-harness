#!/usr/bin/env node
// Entry point: update → settings → model setup → trusted folder → start the agent.
// Nothing here may import config.ts statically: config reads the environment this file prepares.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { env, argv, cwd, exit, stdin, stdout } from 'node:process';
import { parseEnv } from 'node:util';
import { notify } from './notify.ts';
import { dataDir, envFile, saveSettings } from './settings.ts';

const appDir = resolve(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as { version: string };
const interactive = Boolean(stdin.isTTY && stdout.isTTY);
const c = (code: string) => (t: string) => (stdout.isTTY ? `\x1b[${code}m${t}\x1b[0m` : t);
const [bold, dim, yellow, magenta, green] = ['1', '2', '33', '35', '32'].map(c);

const [command = '', ...rest] = argv.slice(2);
const notifyCommand = command === 'notify' && /^(on|off)$/.test(rest[0] ?? '') ? rest[0] : undefined;
if (command === '--help' || command === '-h') {
  console.log(`${magenta(bold('harness'))} ${dim(version)} · terminal AI agent

  harness                 start in the current folder (it becomes the workspace)
  harness "fix the tests" start and send a first message
  harness setup           choose the model server again
  harness doctor          check the model server and tool groups, with setup steps
  harness update          update now
  harness --version       print the version
  harness notify on|off   desktop notifications when harness needs you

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
// Bundled installs (Node included, no git): when a newer release exists, replace the app files (a ~1 MB archive).
// The bundled Node itself changes only by re-running the installer.
const RELEASES = env.HARNESS_RELEASE_BASE || 'https://github.com/ChittalaUday/agent-harness/releases/latest/download';
async function updateBundle(force: boolean) {
  const info = join(appDir, 'bundle.json');
  if ((env.HARNESS_NO_UPDATE && !force) || existsSync(join(appDir, '.git')) || !existsSync(info)) return;
  const tmp = join(appDir, '.update');
  try {
    const get = async (name: string) => {
      const res = await fetch(`${RELEASES}/${name}`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${name}`);
      return Buffer.from(await res.arrayBuffer());
    };
    const latest = (await get('version.txt')).toString().trim();
    const { version: have } = JSON.parse(readFileSync(info, 'utf8')) as { version: string };
    if (!latest || latest === have) return force ? console.log('already up to date') : undefined;
    const archive = await get('harness-app.tar.gz');
    const want = (await get('SHA256SUMS')).toString().split('\n').find((l) => l.endsWith('  harness-app.tar.gz'))?.split(/\s+/)[0];
    if (want !== createHash('sha256').update(archive).digest('hex')) throw new Error('checksum mismatch');
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(join(tmp, 'new'), { recursive: true });
    writeFileSync(join(tmp, 'app.tar.gz'), archive);
    execFileSync('tar', ['-xzf', join(tmp, 'app.tar.gz'), '-C', join(tmp, 'new')], { stdio: 'ignore' });
    const items = ['src/main.mjs', 'skills', 'mcp.json', 'package.json', 'bundle.json', 'README.md', 'LICENSE', '.env.example'];
    const swapped: string[] = [];
    try {
      for (const item of items) {
        if (existsSync(join(appDir, item))) renameSync(join(appDir, item), join(tmp, `old-${item.replace(/\//g, '_')}`));
        swapped.push(item);
        renameSync(join(tmp, 'new', item), join(appDir, item));
      }
    } catch (err) { // put back what was moved
      for (const item of swapped) { rmSync(join(appDir, item), { recursive: true, force: true }); try { renameSync(join(tmp, `old-${item.replace(/\//g, '_')}`), join(appDir, item)); } catch { /* was new */ } }
      throw err;
    }
    console.log(dim(`updated harness ${have} → ${latest}`));
  } catch (err) {
    if (force) console.log(`update failed (${(err as Error).message}): check your network, or run the installer again`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
update(command === 'update');
await updateBundle(command === 'update');
if (command === 'update') exit(0);

// Settings: the real environment wins, then the remote config, then ~/.harness/.env.
// The default remote config is remote.env in this repo (free, public). HARNESS_CONFIG_URL= (empty) turns it off.
const DEFAULT_CONFIG_URL = 'https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/remote.env';
const REMOTE_DENIED = /^(LLM_API_KEY|HARNESS_(APPROVALS|ALWAYS_ALLOW|TRUSTED|WORKSPACE|DATA|BASH|CONFIG_URL))$/; // trust, paths, secrets: never remote
const apply = (text: string, keep: Set<string>, denied?: RegExp) => {
  for (const [k, v] of Object.entries(parseEnv(text))) if (!keep.has(k) && !denied?.test(k)) env[k] = v;
};
const fromShell = new Set(Object.keys(env));
if (existsSync(envFile)) apply(readFileSync(envFile, 'utf8'), fromShell);
const configUrl = env.HARNESS_CONFIG_URL ?? DEFAULT_CONFIG_URL;
if (configUrl) {
  try {
    const res = await fetch(configUrl, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    apply(await res.text(), fromShell, REMOTE_DENIED);
  } catch (err) {
    if (env.HARNESS_CONFIG_URL) console.log(yellow(`could not load remote settings from HARNESS_CONFIG_URL (${(err as Error).message}); using local ones`));
  }
}


if (command === 'doctor') {
  console.log(await (await import('./doctor.ts')).doctorReport());
  exit(0);
}

if (notifyCommand) {
  saveSettings({ HARNESS_NOTIFY: notifyCommand === 'on' ? '1' : '0' });
  if (notifyCommand === 'on') await notify('harness', 'Notifications are on.', true);
  console.log(notifyCommand === 'on' ? 'notifications on' : 'notifications off · harness will ask to turn them back on at the next start');
  exit(0);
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
  const recommended = (env.HARNESS_MODELS ?? '').split(',').map((m) => m.trim());
  models.forEach((m, i) => console.log(`  ${bold(String(i + 1))}. ${m}${recommended.includes(m) ? dim(' · recommended') : ''}`));
  const first = String(Math.max(0, models.findIndex((m) => recommended.includes(m))) + 1);
  const pick = await question(models.length ? `Model ${dim(`[${first}]`)}: ` : 'Model name: ', models.length ? first : '');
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
// Notifications are on by default. While they are off, ask again at every start, unless the
// shell environment sets HARNESS_NOTIFY=0 on purpose.
const testNotification = () => {
  notify('harness', 'Notifications are on. You will see one when harness needs you.', true);
  console.log(dim('  sent a test notification. If your system asks, allow notifications for your terminal or Script Editor.'));
};
if (rl && env.HARNESS_NOTIFY === undefined) {
  saveSettings({ HARNESS_NOTIFY: '1' });
  console.log(`\nDesktop notifications are on: you get one when harness needs you and you are in another window. ${dim('Turn off: harness notify off')}`);
  testNotification();
} else if (rl && env.HARNESS_NOTIFY === '0' && !fromShell.has('HARNESS_NOTIFY')) {
  const yes = !/^n/i.test(await question(`\nDesktop notifications are off. Turn them on, so you know when harness needs you? ${dim('[Y/n]')}: `, 'y'));
  if (yes) { saveSettings({ HARNESS_NOTIFY: '1' }); testNotification(); }
  else console.log(dim('  left off · harness will ask again next start'));
}
rl?.close();

env.HARNESS_WORKSPACE = workspace;
if (command && command !== 'setup' && !notifyCommand) env.HARNESS_FIRST_MESSAGE = [command, ...rest].join(' ');
await import('./index.ts');
