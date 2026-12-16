import { config } from './config.ts';
import type { Session } from './agent.ts';
import { dim, tokens } from './ui.ts';

const METRICS = `${config.url.replace(/\/v1\/?$/, '')}/metrics`;
export type CacheCounters = { hits: number; queries: number };

export async function prefixCache(): Promise<CacheCounters | undefined> {
  try {
    const text = await (await fetch(METRICS, { signal: AbortSignal.timeout(3000) })).text();
    const sum = (name: string) => [...text.matchAll(new RegExp(`^${name}\\{[^}]*\\} ([\\d.e+]+)$`, 'gm'))].reduce((a, m) => a + Number(m[1]), 0);
    return { hits: sum('vllm:prefix_cache_hits_total'), queries: sum('vllm:prefix_cache_queries_total') };
  } catch {
    return undefined;
  }
}

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');

export function cacheDelta(before?: CacheCounters, after?: CacheCounters): CacheCounters | undefined {
  return before && after ? { hits: after.hits - before.hits, queries: after.queries - before.queries } : undefined;
}

export function contextLine(s: Session, turn?: CacheCounters): string {
  const used = s.lastInputTokens;
  const parts = [
    `context ${tokens(used)} / ${tokens(config.contextWindow)} (${pct(used, config.contextWindow)})`,
    `compacts at ${tokens(config.compactAt * config.contextWindow)}`,
    s.summary ? `${s.covered} msgs summarized` : '',
    turn ? `cache hit ${tokens(turn.hits)} / ${tokens(turn.queries)} prompt tokens (${pct(turn.hits, turn.queries)})` : '',
  ];
  return dim(`[${parts.filter(Boolean).join(' · ')}]`);
}

export async function contextReport(s: Session, toolCount: number, lastTurn?: CacheCounters): Promise<string> {
  const server = await prefixCache();
  return [
    `session   ${s.id} · ${s.messages.length} messages${s.summary ? ` (${s.covered} summarized into ${tokens(JSON.stringify(s.summary).length / 4)} tokens)` : ''}`,
    `context   ${tokens(s.lastInputTokens)} / ${tokens(config.contextWindow)} tokens (${pct(s.lastInputTokens, config.contextWindow)}) · auto-compact at ${pct(config.compactAt, 1)}, keeps ${pct(config.keepRecent, 1)} verbatim`,
    `cache     last turn ${lastTurn ? `${tokens(lastTurn.hits)} / ${tokens(lastTurn.queries)} prompt tokens from prefix cache (${pct(lastTurn.hits, lastTurn.queries)})` : 'n/a'}` +
      ` · server lifetime ${server ? pct(server.hits, server.queries) : 'n/a'} (vLLM prefix cache, shared by all agents)`,
    `docs      ${s.docs?.length ? `${s.docs.length} context docs · latest ${s.docs.at(-1)}` : 'none yet (written at each compaction)'}`,
    `model     ${config.model} · max output ${tokens(config.sampling.maxOutputTokens)} · ${toolCount} tools`,
  ].join('\n');
}
