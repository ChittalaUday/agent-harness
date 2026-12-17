// Pictures the user adds to a message: Ctrl+V pastes the clipboard image, and dragging an image
// file into the terminal pastes its path. Both are copied to ~/.harness/pastes and sent with the message.
import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { config } from './config.ts';

const run = promisify(execFile);
const dir = join(config.dataDir, 'pastes');
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const pasted = new Map<number, string>();
const newFile = async (ext: string) => { await mkdir(dir, { recursive: true }); return join(dir, `${Date.now()}-${pasted.size + 1}${ext}`); };

async function clipboardTo(file: string): Promise<boolean> {
  const q = file.replace(/["\\]/g, '\\$&');
  const tries: Record<string, () => Promise<unknown>> = {
    darwin: () => run('osascript', ['-e', `set d to the clipboard as «class PNGf»\nset f to open for access POSIX file "${q}" with write permission\nwrite d to f\nclose access f`]),
    win32: () => run('powershell', ['-NoProfile', '-STA', '-Command',
      `Add-Type -AssemblyName System.Windows.Forms; $i = [Windows.Forms.Clipboard]::GetImage(); if (-not $i) { exit 1 }; $i.Save('${file.replace(/'/g, "''")}')`]),
    linux: async () => {
      const { stdout } = await run('wl-paste', ['--type', 'image/png'], { encoding: 'buffer', maxBuffer: 64 << 20 })
        .catch(() => run('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o'], { encoding: 'buffer', maxBuffer: 64 << 20 }));
      if (!stdout.length) throw new Error('empty');
      await writeFile(file, stdout);
    },
  };
  try { await tries[process.platform]?.(); return existsSync(file) && (await stat(file)).size > 0; } catch { return false; }
}

/** Saves the clipboard image and returns the placeholder to insert, e.g. "[image #1]". */
export async function pasteImage(): Promise<string | undefined> {
  const file = await newFile('.png');
  if (!(await clipboardTo(file))) return undefined;
  pasted.set(pasted.size + 1, file);
  return `[image #${pasted.size}]`;
}

// Dragged files arrive as a path, sometimes quoted or with escaped spaces.
const PATHS = /'([^']+)'|"([^"]+)"|((?:\\ |[^\s'"])+)/g;

/** Image files referenced by a message: pasted placeholders and dropped paths. */
export async function imagesIn(text: string): Promise<string[]> {
  const files = [...text.matchAll(/\[image #(\d+)\]/g)].map((m) => pasted.get(Number(m[1]))).filter((f): f is string => !!f);
  for (const m of text.matchAll(PATHS)) {
    const raw = (m[1] ?? m[2] ?? m[3]).replace(/\\ /g, ' ').replace(/^~(?=[\\/])/, homedir()).replace(/^file:\/\//, '');
    if (!IMAGE.test(raw) || !existsSync(raw)) continue;
    const copy = await newFile(extname(raw).toLowerCase());
    await copyFile(raw, copy);
    files.push(copy);
  }
  await Promise.all(files.map(shrink));
  return [...new Set(files)];
}

export const shrink = (file: string) =>
  process.platform === 'darwin' ? run('sips', ['-Z', '1280', file]).catch(() => undefined) : Promise.resolve(undefined);

export async function imagePart(file: string) {
  const ext = extname(file).slice(1).toLowerCase();
  return { type: 'file' as const, mediaType: `image/${ext === 'jpg' ? 'jpeg' : ext}`, data: (await readFile(file)).toString('base64') };
}
