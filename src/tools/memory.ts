import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tool, jsonSchema } from 'ai';
import { config } from '../config.ts';

const FILE = join(config.dataDir, 'memory.md');

export async function readMemory(): Promise<string> {
  const text = await readFile(FILE, 'utf8').catch(() => '');
  return text.length > config.maxMemoryChars
    ? `[memory is over ${config.maxMemoryChars} chars; showing newest — consolidate with forget/remember]\n${text.slice(-config.maxMemoryChars)}`
    : text;
}

const schema = (key: string, description: string) =>
  jsonSchema<Record<string, string>>({ type: 'object', properties: { [key]: { type: 'string', description } }, required: [key], additionalProperties: false });

export const memoryTools = {
  remember: tool({
    description: 'Save one durable fact for future sessions: user preferences, project facts, how to build/run/test things, device or env details, lessons from failures. Not for temporary task state.',
    inputSchema: schema('note', 'One short, self-contained fact'),
    execute: async ({ note }) => {
      await mkdir(config.dataDir, { recursive: true });
      await appendFile(FILE, `- ${new Date().toISOString().slice(0, 10)}: ${note.replace(/\s+/g, ' ').trim()}\n`);
      return 'remembered (available from the next session)';
    },
  }),
  forget: tool({
    description: 'Delete remembered facts that contain this exact text (use to remove wrong or outdated memories).',
    inputSchema: schema('text', 'Exact text to match'),
    execute: async ({ text }) => {
      const lines = (await readFile(FILE, 'utf8').catch(() => '')).split('\n');
      const kept = lines.filter((l) => !l.includes(text));
      await writeFile(FILE, kept.join('\n'));
      return `removed ${lines.length - kept.length} memories`;
    },
  }),
};
