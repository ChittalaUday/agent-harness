import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import type { TextStreamPart, ToolSet } from 'ai';

export const rl = createInterface({ input: stdin, output: stdout });
export const lines = rl[Symbol.asyncIterator]();
export const write = (text: string) => stdout.write(text);

const ansi = (code: number) => (t: string) => `\x1b[${code}m${t}\x1b[0m`;
export const [dim, red, green, yellow, cyan] = [2, 31, 32, 33, 36].map(ansi);
const [bold, italic, underline, strike, magenta] = [1, 3, 4, 9, 35].map(ansi);

let fence = false;
const inline = (text: string) => text
  .replace(/`([^`]+)`/g, (_, c) => cyan(c))
  .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => bold(a ?? b))
  .replace(/(^|[^*\w])\*([^*\s][^*]*)\*|(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, (_, p1, a, p2, b) => `${p1 ?? p2}${italic(a ?? b)}`)
  .replace(/~~([^~]+)~~/g, (_, t) => strike(t))
  .replace(/(?<!\x1b)\[([^\]\x1b]+)\]\(([^)\s]+)\)/g, (_, t, u) => `${underline(t)} ${dim(`(${u})`)}`);

export function markdownLine(line: string): string {
  if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return dim(line.trim().slice(0, 3) === line.trim() ? '───' : `─── ${line.trim().slice(3)}`); }
  if (fence) return cyan(`  ${line}`);
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) return heading[1].length <= 2 ? bold(underline(magenta(inline(heading[2])))) : bold(magenta(inline(heading[2])));
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return dim('─'.repeat(40));
  if (/^\s*\|.*\|\s*$/.test(line)) return /^[\s|:-]+$/.test(line) ? dim(line) : inline(line).replace(/\|/g, dim('│'));
  return inline(line
    .replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+/, (_, sp, c) => `${sp}${c === ' ' ? '☐' : '☑'} `)
    .replace(/^(\s*)[-*+]\s+/, '$1• ')
    .replace(/^(\s*)>\s?/, `$1${dim('▌ ')}`));
}

let pending = '';
const streamMarkdown = (text: string) => {
  const lines = (pending + text).split('\n');
  pending = lines.pop() ?? '';
  for (const line of lines) write(`${markdownLine(line)}\n`);
};
const flushMarkdown = () => { if (pending) write(markdownLine(pending)); pending = ''; fence = false; };

let queue: Promise<unknown> = Promise.resolve();
export function ask(question: string): Promise<string> {
  const answer = queue.then(() => new Promise<string>((res) => rl.question(question, (a) => res(a.trim()))));
  queue = answer.catch(() => undefined);
  return answer;
}

export type Part = TextStreamPart<ToolSet>;
export type Handlers = { [K in Part['type']]?: (part: Extract<Part, { type: K }>) => void };
export const handle = (handlers: Handlers, part: Part) => (handlers[part.type] as ((p: Part) => void) | undefined)?.(part);

const preview = (v: unknown, max = 120) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? '';
  return `${s.length} chars: ${s.slice(0, max).replace(/\s+/g, ' ')}${s.length > max ? '…' : ''}`;
};
export const tokens = (n: number | undefined) => (n == null ? '?' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

let mode = '';
const enter = (m: string, label = '') => { if (mode !== m) { write(`\n${label}`); mode = m; } };
export const render: Handlers = {
  'reasoning-delta': (p) => { enter('think', dim('thinking: ')); write(dim(p.text)); },
  'text-delta': (p) => { enter('text'); streamMarkdown(p.text); },
  'text-end': () => flushMarkdown(),
  'tool-call': (p) => { mode = ''; write(`\n${cyan(`→ ${p.toolName}`)} ${dim(preview(p.input, 200).replace(/^\d+ chars: /, ''))}`); },
  'tool-result': (p) => write(`\n${green('←')} ${dim(preview(p.output))}`),
  'tool-error': (p) => write(`\n${red('✗ tool error:')} ${String(p.error)}`),
  'tool-approval-response': (p) => { if (!p.approved) write(`\n${red(`⛔ ${p.toolCall.toolName} denied`)}${p.reason ? dim(`: ${p.reason}`) : ''}`); },
  'finish-step': (p) => {
    mode = '';
    const u = p.usage;
    const cached = u.inputTokenDetails.cacheReadTokens;
    write(`\n${dim(`[step: ${p.finishReason} · in ${tokens(u.inputTokens)}${cached ? ` (cached ${tokens(cached)})` : ''} · out ${tokens(u.outputTokens)} · ${p.performance.outputTokensPerSecond?.toFixed(0) ?? '?'} tok/s]`)}`);
  },
  finish: (p) => write(`\n${dim(`[turn done · ${tokens(p.totalUsage.inputTokens)} in / ${tokens(p.totalUsage.outputTokens)} out]`)}`),
  abort: () => write(`\n${yellow('[aborted]')}`),
};

export const brief = (id: string, onEvent: (e: string) => void): Handlers => ({
  'tool-call': (p) => { const e = `→ ${p.toolName} ${preview(p.input, 80).replace(/^\d+ chars: /, '')}`; onEvent(e); write(`\n${dim(`[${id}] ${e}`)}`); },
  'tool-error': (p) => write(`\n${dim(`[${id}]`)} ${red(`✗ ${p.toolName}: ${String(p.error).slice(0, 200)}`)}`),
  'finish-step': () => onEvent('step'),
});
