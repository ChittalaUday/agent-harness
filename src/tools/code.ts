import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile, open } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { tool } from 'ai';
import { schema } from './graph.ts';
import { config, childEnv } from '../config.ts';
import { readablePath, writablePath, shellCommand } from '../guardrails/index.ts';

const background = new Set<ChildProcess>();
const shellEnv = childEnv();
export function killBackground() {
  for (const child of background) if (child.pid) try { process.kill(-child.pid, 'SIGTERM'); } catch {}
}

function runShell(command: string, timeout: number): Promise<string> {
  return new Promise((done) => {
    const [file, args] = shellCommand(command);
    execFile(file, args, { cwd: config.workspace, env: shellEnv, timeout, maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (Error & { code?: number | string; killed?: boolean }) | null;
      const status = e?.killed ? `killed after ${timeout / 1000}s timeout` : `exit ${e ? e.code ?? 1 : 0}`;
      done(`${status}\n${stdout}${stderr ? `\n[stderr]\n${stderr}` : ''}`);
    });
  });
}

async function runBackground(command: string): Promise<string> {
  const logs = join(config.dataDir, 'logs');
  await mkdir(logs, { recursive: true });
  const log = join(logs, `${Date.now()}.log`);
  const fd = await open(log, 'a');
  const [file, args] = shellCommand(command);
  const child = spawn(file, args, { cwd: config.workspace, env: shellEnv, detached: true, stdio: ['ignore', fd.fd, fd.fd] });
  background.add(child);
  child.on('exit', () => { background.delete(child); void fd.close(); });
  return `started pid ${child.pid} (process group); output → ${log}\nCheck it with: tail -n 50 ${log}   Stop it with: kill -- -${child.pid}`;
}

export const codeTools = {
  bash: tool({
    description: `Run a bash command in the workspace (${config.workspace}). Use for builds, tests, git, adb, package managers. ` +
      'Writes are only allowed inside the workspace (and temp folders); everything else is read-only and writing there is refused. ' +
      'Set background=true for long-running processes (dev servers, watchers, logcat) — returns a pid and log file immediately.',
    inputSchema: schema<{ command: string; timeout_seconds?: number; background?: boolean }>({
      command: { type: 'string' },
      timeout_seconds: { type: 'number', description: `Default ${config.bashTimeoutMs / 1000}, max ${config.bashMaxTimeoutMs / 1000}` },
      background: { type: 'boolean' },
    }, ['command']),
    execute: ({ command, timeout_seconds, background: bg }) =>
      bg ? runBackground(command) : runShell(command, Math.min((timeout_seconds ?? config.bashTimeoutMs / 1000) * 1000, config.bashMaxTimeoutMs)),
  }),

  read_file: tool({
    description: 'Read any text file (absolute, or relative to the workspace), with line numbers.',
    inputSchema: schema<{ path: string; offset?: number; limit?: number }>({
      path: { type: 'string' },
      offset: { type: 'number', description: 'First line, 1-based' },
      limit: { type: 'number', description: 'Max lines (default 1000)' },
    }, ['path']),
    execute: async ({ path, offset = 1, limit = 1000 }) => {
      const lines = (await readFile(readablePath(path), 'utf8')).split('\n');
      const slice = lines.slice(offset - 1, offset - 1 + limit).map((l, i) => `${offset + i}\t${l}`).join('\n');
      return lines.length > offset - 1 + limit ? `${slice}\n[${lines.length} lines total]` : slice;
    },
  }),

  view_image: tool({
    description: 'Look at 1-4 image files (png, jpg, webp, gif): video frames from ffmpeg, screenshots, photos. They are attached to your next message as pictures.',
    inputSchema: schema<{ paths: string[] }>({ paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 4 } }, ['paths']),
    execute: async ({ paths }) => {
      const mime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
      const files = paths.slice(0, 4).map((p) => readablePath(p));
      const bad = files.find((f) => !mime[extname(f).toLowerCase()]);
      if (bad) throw new Error(`${bad} is not a png, jpg, webp or gif image`);
      // each picture is preceded by its own name, so you can tell which frame is which
      const content = (await Promise.all(files.map(async (f, i) => [
        { type: 'text', text: `image ${i + 1} = ${paths[i]}` },
        { type: 'image', data: (await readFile(f)).toString('base64'), mimeType: mime[extname(f).toLowerCase()] },
      ]))).flat();
      return { content };
    },
  }),

  write_file: tool({
    description: 'Create or overwrite a file in the workspace.',
    inputSchema: schema<{ path: string; content: string }>({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
    execute: async ({ path, content }) => {
      const full = writablePath(path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content);
      return `wrote ${content.length} chars to ${full}`;
    },
  }),

  edit_file: tool({
    description: 'Replace one exact, unique occurrence of old_text with new_text in a workspace file. Include enough context to be unique.',
    inputSchema: schema<{ path: string; old_text: string; new_text: string }>({
      path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' },
    }, ['path', 'old_text', 'new_text']),
    execute: async ({ path, old_text, new_text }) => {
      const full = writablePath(path);
      const text = await readFile(full, 'utf8');
      const count = text.split(old_text).length - 1;
      if (count !== 1) return `error: old_text found ${count} times in ${path}; it must match exactly once`;
      await writeFile(full, text.replace(old_text, () => new_text));
      return `edited ${full}`;
    },
  }),
};
