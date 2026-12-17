// `harness doctor` and /doctor: checks every tool group and prints numbered steps for what is missing.
// Reads the same mcp.json as the agent. Needs no model server except for its own check.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { env, platform } from 'node:process';
import { dataDir } from './settings.ts';

type Server = { command: string; platforms?: string[]; disabled?: boolean; description?: string };
const here = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : 'Linux';
const has = (cmd: string) => spawnSync(platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' }).status === 0;
const chromeFound = () => platform === 'darwin' ? existsSync('/Applications/Google Chrome.app')
  : platform === 'win32' ? ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].some((v) => env[v] && existsSync(join(env[v]!, 'Google/Chrome/Application/chrome.exe')))
  : has('google-chrome') || has('google-chrome-stable');
const restart = 'Restart harness (tool servers start when it starts).';
const os = <T>(m: T, l: T, w: T) => (platform === 'darwin' ? m : platform === 'win32' ? w : l);

type Check = { ok: boolean; note?: string; steps: string[] };
const checks: Record<string, () => Check> = {
  browser: () => ({
    ok: has('lightpanda'),
    steps: platform === 'win32'
      ? ['Lightpanda has no native Windows build: use the "headful" group (visible Chrome), or run harness inside WSL.']
      : ['Run the installer again (it downloads Lightpanda): curl -fsSL https://raw.githubusercontent.com/ChittalaUday/agent-harness/main/install.sh | bash',
         'Open a NEW terminal so ~/.local/bin is on PATH, or run: export PATH="$HOME/.local/bin:$PATH"',
         'Check it: lightpanda --help', restart],
  }),
  headful: () => {
    const chromium = env.HARNESS_HEADFUL_BROWSER === 'chromium';
    return {
      ok: has('npx') && (chromeFound() || chromium),
      note: has('npx') ? (chromeFound() ? 'Google Chrome found' : chromium ? 'using Playwright Chromium' : 'no Google Chrome') : 'npx (Node.js) not found',
      steps: ['Install Node.js 22.18+ (https://nodejs.org) so "npx" works.',
        'Install Google Chrome (https://google.com/chrome), OR use Playwright\'s Chromium instead:',
        '   npx -y -p @playwright/mcp@latest playwright install chromium',
        `   then add this line to ${join(dataDir, '.env')}:  HARNESS_HEADFUL_BROWSER='chromium'`, restart],
    };
  },
  mobile: () => ({
    ok: has('npx') && has('adb'),
    note: !has('npx') ? 'npx (Node.js) not found' : !has('adb') ? 'adb not found' : undefined,
    steps: ['Install Node.js 22.18+ (https://nodejs.org) so "npx" works.',
      `Install adb (Android platform-tools): ${os('brew install --cask android-platform-tools', 'sudo apt install adb   (or your distro\'s android-tools package)', 'winget install Google.PlatformTools')}`,
      'On the phone: Settings → About → tap "Build number" 7 times → Developer options → turn on USB debugging. Plug it in and accept the prompt.',
      'Or start an emulator from Android Studio (Device Manager).',
      'Check it: adb devices   (the device must say "device", not "unauthorized")', restart],
  }),
  computer: () => ({
    ok: has('cua-driver'),
    steps: [
      `Install cua-driver (${here}): ${platform === 'win32' ? 'irm https://cua.ai/driver/install.ps1 | iex   (PowerShell)' : '/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"'}`,
      ...os(['Grant the permissions: cua-driver permissions grant   then allow BOTH "Accessibility" and "Screen Recording" for Cua Driver (System Settings → Privacy & Security).'],
        ['It needs a logged-in graphical session (X11 or Wayland): it cannot control a desktop over plain SSH or on a headless server.', 'Run cua-driver doctor and follow what it says for your desktop (Wayland compositors may need an extra helper).'],
        ['Run it from a normal signed-in desktop session (not a service or remote shell). Windows may ask you to allow it the first time.']),
      'Open a NEW terminal so cua-driver is on PATH, then check: cua-driver list-tools   (and: cua-driver doctor)', restart],
  }),
};

async function modelServer(): Promise<Check> {
  const url = env.LLM_URL;
  if (!url) return { ok: false, note: 'LLM_URL is not set', steps: ['Run: harness setup   (or set LLM_URL and LLM_MODEL in ' + join(dataDir, '.env') + ')'] };
  try {
    const res = await fetch(`${url}/models`, { headers: env.LLM_API_KEY ? { Authorization: `Bearer ${env.LLM_API_KEY}` } : {}, signal: AbortSignal.timeout(5000) });
    return { ok: res.ok, note: `${url} · HTTP ${res.status}`, steps: [`The server answered HTTP ${res.status}: check LLM_API_KEY.`] };
  } catch (err) {
    return { ok: false, note: `${url} unreachable (${(err as Error).message})`, steps: ['Start the model server (Ollama, vLLM, LM Studio…) and check it is on that address / the VPN or network is up.', 'Change the address: harness setup'] };
  }
}

export async function doctorReport(): Promise<string> {
  const file = existsSync(join(dataDir, 'mcp.json')) ? join(dataDir, 'mcp.json') : resolve(import.meta.dirname, '..', 'mcp.json');
  const { mcpServers } = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, Server> };
  const out = [`harness doctor · ${here} · tool config ${file}\n`];
  const show = (name: string, c: Check, extra = '') => {
    out.push(`${c.ok ? '✓' : '✗'} ${name}${c.note ? ` · ${c.note}` : ''}${extra}`);
    if (!c.ok) c.steps.forEach((s, i) => out.push(s.startsWith('   ') ? `      ${s.trim()}` : `    ${i + 1}. ${s}`));
  };
  show('model server', await modelServer());
  for (const [name, s] of Object.entries(mcpServers)) {
    if (s.disabled) { out.push(`- ${name} · disabled in mcp.json`); continue; }
    if (s.platforms && !s.platforms.includes(platform)) { out.push(`- ${name} · not available on ${here}`); continue; }
    show(name, checks[name]?.() ?? { ok: has(s.command), steps: [`Install "${s.command}" so it is on PATH, then restart harness.`] });
  }
  out.push(`\nAll ✓ but a tool still fails? Start harness again and look at the "✓ / ✗" lines at the top, or add the missing group to ${join(homedir(), '.harness', 'mcp.json')}.`);
  return out.join('\n');
}
