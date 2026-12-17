// Welcome-line suggestions personalized from the user's recent chats. Startup never waits on the
// model: it shows cached suggestions if they still match the recent chats, else the recent requests
// themselves, and refreshes the cache in the background for the next start.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config, quickText } from './config.ts';
import { sessionIndex } from './tools/sessions.ts';

const cacheFile = join(config.dataDir, 'suggestions.json');
const MAX = 3;
const short = (s: string, n = 60) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export async function suggestions(): Promise<string[]> {
  const recent = (await sessionIndex(undefined, 30).catch(() => [])).filter((s) => s.title === 'main').slice(0, 8);
  if (!recent.length) return [];
  const key = recent.map((s) => `${s.id}:${s.messages}`).join(',');
  const cached = (await readFile(cacheFile, 'utf8').then(JSON.parse).catch(() => undefined)) as { key: string; items: string[] } | undefined;
  if (cached?.key === key && cached.items.length) return cached.items;

  void refresh(key, recent.map((s) => s.first));
  const seen = new Set<string>();
  const items = recent.map((s) => short(s.first)).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, MAX);
  return items;
}

async function refresh(key: string, requests: string[]) {
  try {
    const text = await quickText(
      `A user's most recent requests to their coding and QA agent, newest first:\n${requests.map((r) => `- ${short(r, 200)}`).join('\n')}\n\n` +
        `Suggest ${MAX} things they are likely to ask next: follow-ups, unfinished work, or checks worth repeating. ` +
        'Each one short (under 60 characters), written as the user would type it, one per line, no numbering, no quotes.',
      { system: 'You suggest short, concrete next requests for a user of a coding agent.', maxOutputTokens: 150, temperature: 0.4, timeoutMs: 60_000 },
    );
    const items = text.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^["'“]|["'”]$/g, '').trim())
      .filter((l) => l.length > 3 && l.length <= 80).slice(0, MAX);
    if (items.length) await writeFile(cacheFile, JSON.stringify({ key, items }));
  } catch { /* suggestions are a nicety: keep the fallback */ }
}
