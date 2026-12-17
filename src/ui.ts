import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';
import { notify } from './notify.ts';
import { PassThrough, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { stdin, stdout } from 'node:process';
import type { TextStreamPart, ToolSet } from 'ai';

export const tty = Boolean(stdin.isTTY && stdout.isTTY && stdout.rows > 6 && stdout.columns > 20);
const ESC = '\x1b[';
const ansi = (open: string) => (t: string) => `${ESC}${open}m${t}${ESC}0m`;
export const [dim, red, green, yellow, cyan, bold, magenta, gray] = ['2', '31', '32', '33', '36', '1', '35', '90'].map(ansi);
const [italic, blue, underline, strike] = ['3', '34', '4', '9'].map(ansi);
const userBg = ansi('48;5;236;1');
const PALETTE = ['36', '35', '33', '32', '34', '96', '95', '93'].map(ansi);

const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const WIDE = /\p{Extended_Pictographic}|[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;
const width = (s: string) => {
  const p = plain(s);
  return /^[\x20-\x7e]*$/.test(p) ? p.length : [...p].reduce((w, c) => w + (/[​-‍️]/.test(c) ? 0 : WIDE.test(c) ? 2 : 1), 0);
};
const cols = () => stdout.columns || 100;
export const fit = (s: string, max: number) => { const flat = s.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, Math.max(0, max - 1))}…` : flat; };

const sink = new Writable({ write(_chunk, _enc, done) { schedule(); done(); } });
export const commandNames: string[] = [];
const completer = (text: string): [string[], string] => {
  const hits = text.startsWith('/') ? commandNames.filter((c) => c.startsWith(text)) : [];
  if (hits.length > 1) line(gray(hits.join('   ')));
  return [hits, text];
};
const historyFile = join(config.dataDir, 'history');
const saved = (() => { try { return readFileSync(historyFile, 'utf8').split('\n').filter(Boolean).map((e) => e.replace(/␤/g, '\n')).reverse(); } catch { return []; } })();
// Keyboard input reaches readline through this stream. The filter below takes mouse clicks and
// bracketed pastes out of the raw input first; every other key passes through unchanged.
class Keys extends PassThrough {
  isTTY = true;
  setRawMode(mode: boolean) { stdin.setRawMode?.(mode); return this; }
}
export const keys: NodeJS.ReadableStream = tty ? new Keys() : stdin;
export const rl = createInterface({ input: keys, output: tty ? sink : stdout, terminal: tty, history: saved.slice(0, 500), historySize: 500, removeHistoryDuplicates: true, prompt: '❯ ', completer });
rl.on('history', (entries: string[]) => {
  try { mkdirSync(config.dataDir, { recursive: true }); writeFileSync(historyFile, `${[...entries].reverse().map((e) => e.replace(/\n/g, '␤')).join('\n')}\n`, { mode: 0o600 }); } catch { /* history is a convenience */ }
});
export const lines = rl[Symbol.asyncIterator]();

// Pastes of more than 3 lines show as one token; the full text is sent when the message is.
const pastes: string[] = [];
const TOKEN = /\[Pasted text #(\d+) \+\d+ lines\]/g;
export const expandPastes = (text: string) => text.replace(TOKEN, (t, n: string) => pastes[Number(n) - 1] ?? t);
const editable = rl as unknown as { line: string; cursor: number };
let lastCursor = 0;
function setInput(text: string, cursor: number) { editable.line = text; editable.cursor = cursor; lastCursor = cursor; schedule(); }
function insert(text: string) { setInput(rl.line.slice(0, rl.cursor) + text + rl.line.slice(rl.cursor), rl.cursor + text.length); }
function paste(raw: string) {
  const text = raw.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const count = text.split('\n').length;
  if (count <= 3) return insert(text);
  pastes.push(text);
  insert(`[Pasted text #${pastes.length} +${count} lines]`);
}
/** Backspace right after a paste token (or Delete right before one) removes the whole token. */
function deleteToken(key: string): boolean {
  if (key === '\x7f' || key === '\b') {
    const m = /\[Pasted text #\d+ \+\d+ lines\]$/.exec(rl.line.slice(0, rl.cursor));
    if (m) { setInput(rl.line.slice(0, m.index) + rl.line.slice(rl.cursor), m.index); return true; }
  } else if (key === '\x1b[3~') {
    const m = /^\[Pasted text #\d+ \+\d+ lines\]/.exec(rl.line.slice(rl.cursor));
    if (m) { setInput(rl.line.slice(0, rl.cursor) + rl.line.slice(rl.cursor + m[0].length), rl.cursor); return true; }
  }
  return false;
}

// The cursor never rests inside a token: moving left lands before it, moving right after it.
// (Registered after readline's own keypress listener, so it sees the cursor readline just moved.)
keys.on('keypress', () => {
  for (const m of rl.line.matchAll(TOKEN)) {
    if (rl.cursor > m.index && rl.cursor < m.index + m[0].length) { editable.cursor = rl.cursor < lastCursor ? m.index : m.index + m[0].length; schedule(); }
  }
  lastCursor = rl.cursor;
});

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const decoder = new StringDecoder('utf8');
let held = '';
let pasting: string | undefined;
function onInput(chunk: Buffer) {
  let s = held + decoder.write(chunk);
  held = '';
  const forward = (text: string) => { if (text && !deleteToken(text)) (keys as Keys).write(text); };
  while (s) {
    if (pasting !== undefined) {
      pasting += s;
      const end = pasting.indexOf(PASTE_END);
      if (end < 0) return;
      s = pasting.slice(end + PASTE_END.length);
      paste(pasting.slice(0, end));
      pasting = undefined;
      continue;
    }
    const m = /\x1b\[200~|\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(s);
    if (!m) {
      const tail = /\x1b\[(<[\d;]*|2|20|200)$/.exec(s);
      if (tail) { held = tail[0]; s = s.slice(0, tail.index); }
      forward(s);
      return;
    }
    forward(s.slice(0, m.index));
    s = s.slice(m.index + m[0].length);
    if (m[0] === PASTE_START) pasting = '';
    else if (m[4] === 'M') click(Number(m[1]), Number(m[2]), Number(m[3]));
  }
}

export const bar = { activity: '', since: 0, tokens: 0, rate: '', info: (): string[] => [], agents: (): [string, string][] => [] };
const count = () => { bar.tokens++; };
let rows = 0;
let trailing = 1;
let live = '';
let liveStyle = (s: string) => s;
let spinner: ReturnType<typeof setInterval> | undefined;
// Tools the main agent has called that have not returned yet, keyed by tool-call id.
const running = new Map<string, [string, string]>();
const frame = () => '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[Math.floor(Date.now() / 90) % 10];
// The prompt stays hidden until startup has finished (inputReady), or a question needs an answer.
let ready = false;
export function inputReady() { ready = true; schedule(); }
const busy = () => Boolean(!ready || bar.activity || running.size || bar.agents().length);
let drawQueued = false;
const out = (s: string) => stdout.write(s);

function statusLine() {
  const left = !ready ? `${cyan(frame())} ${dim('starting…')}`
    : bar.activity
    ? `${cyan(frame())} ${bar.activity} ${dim(`${Math.floor((Date.now() - bar.since) / 1000)}s · ↓ ${tokens(bar.tokens)} tokens${bar.rate} · esc to stop`)}`
    : dim('ready · type a message, /help for commands');
  const parts = bar.info();
  while (parts.length && width(left) + width(parts.join(' · ')) + 3 > cols()) parts.shift();
  const right = dim(parts.join(' · '));
  const gap = cols() - width(left) - width(right) - 1;
  return gap > 1 ? `${left}${' '.repeat(gap)}${right}` : fit(plain(left), cols() - 1);
}

// One row of everything still working: running tools, then sub-agents, each with a spinner on its left.
function taskRow() {
  const spin = cyan(frame());
  const tasks: [string, string, string][] = [
    ...[...running.values()].map(([name, detail]): [string, string, string] => [name, bold(name), detail]),
    ...bar.agents().map(([label, detail]): [string, string, string] => [`◆ ${label}`, agentTag(label), detail]),
  ];
  let room = cols() - 1;
  const shown: string[] = [];
  for (const [i, [raw, tag, detail]] of tasks.entries()) {
    const used = 2 + width(raw) + 1;
    const reserve = i < tasks.length - 1 ? 6 : 0; // room for "+N" if more tasks follow
    if (room - reserve < used + 8) { shown.push(gray(`+${tasks.length - i}`)); break; }
    const text = fit(detail, Math.min(40, room - used - reserve));
    shown.push(`${spin} ${tag} ${gray(text)}`);
    room -= used + text.length + 3;
  }
  return shown.join('   ');
}

// The prompt wraps onto at most this many rows; beyond that it scrolls to keep the cursor in view.
const MAX_INPUT_ROWS = 5;
let inputH = 1;
let inputTop = 0;
type Row = { start: number; end: number };
let view: { first: number; top: number; rows: Row[]; indent: number } | undefined;

/** Splits the input into screen rows: at its newlines, and wherever a row runs out of room. */
function inputRows(text: string, room: number): Row[] {
  const out: Row[] = [];
  let start = 0;
  let used = 0;
  let i = 0;
  for (const ch of text) {
    if (ch === '\n') { out.push({ start, end: i }); i += 1; start = i; used = 0; continue; }
    const w = width(ch);
    if (used + w > room) { out.push({ start, end: i }); start = i; used = 0; }
    used += w;
    i += ch.length;
  }
  out.push({ start, end: i });
  return out;
}
const rowOf = (all: Row[], cursor: number) => { let r = 0; while (r + 1 < all.length && all[r + 1].start <= cursor) r++; return r; };
const showTokens = (text: string) => text.replace(TOKEN, (t) => cyan(t));

// Output above, then the live/task row, the status row and the prompt rows at the bottom.
// When the prompt grows, the output scrolls up so nothing ends up hidden behind it.
function setHeight(h: number) {
  const oldBottom = rows - 2 - inputH;
  const bottom = rows - 2 - h;
  if (h > inputH) {
    const k = h - inputH;
    out(`\x1b8${'\n'.repeat(k)}${ESC}${k}A\x1b7${ESC}1;${bottom}r`);
  } else {
    out(`${ESC}1;${bottom}r`);
    for (let r = oldBottom + 1; r <= bottom; r++) out(`${ESC}${r};1H${ESC}2K`);
  }
  inputH = h;
}

let mouse = false;
function draw() {
  drawQueued = false;
  if (!tty || !rows) return;
  const room = cols() - 2;
  const preview = live ? liveStyle(live.length > room ? `…${live.slice(-(room - 1))}` : live) : taskRow();
  const prompt = rl.getPrompt();
  const indent = width(prompt);
  const all = ready ? inputRows(rl.line, Math.max(10, cols() - indent - 1)) : [{ start: 0, end: 0 }];
  const cur = rowOf(all, rl.cursor);
  const h = Math.min(MAX_INPUT_ROWS, all.length, Math.max(1, rows - 6));
  if (h !== inputH) setHeight(h);
  inputTop = Math.min(Math.max(inputTop, cur - h + 1, 0), cur, all.length - h);
  const first = rows - h + 1;
  view = ready ? { first, top: inputTop, rows: all, indent } : undefined;
  let s = `${ESC}?25l${ESC}${first - 2};1H${ESC}2K${preview}${ESC}${first - 1};1H${ESC}2K${statusLine()}`;
  for (let i = 0; i < h; i++) {
    const r = all[inputTop + i];
    const lead = inputTop + i === 0 ? cyan(prompt) : ' '.repeat(indent);
    s += `${ESC}${first + i};1H${ESC}2K${ready ? lead + showTokens(rl.line.slice(r.start, r.end)) : ''}`;
  }
  if (ready) s += `${ESC}${first + cur - inputTop};${indent + width(rl.line.slice(all[cur].start, rl.cursor)) + 1}H${ESC}?25h`;
  // Mouse reporting only while there is text to click into: with it on, the terminal's own
  // scrolling and selecting need Shift (Option in iTerm2), so it is off while you just read.
  const want = ready && rl.line.length > 0;
  if (want !== mouse) { mouse = want; s += want ? `${ESC}?1000h${ESC}?1006h` : `${ESC}?1006l${ESC}?1000l`; }
  out(s);
}
const schedule = () => { if (!drawQueued) { drawQueued = true; setImmediate(draw); } };

/** A left click in the prompt moves the cursor there (never into the middle of a paste token). */
function click(button: number, x: number, y: number) {
  if (!view || (button & ~(4 | 8 | 16)) !== 0) return;
  const r = y >= view.first ? view.rows[view.top + y - view.first] : undefined;
  if (!r) return;
  const target = x - 1 - view.indent;
  let at = r.start;
  let used = 0;
  for (const ch of rl.line.slice(r.start, r.end)) {
    const w = width(ch);
    if (used + w / 2 > target) break;
    used += w;
    at += ch.length;
  }
  for (const m of rl.line.matchAll(TOKEN)) if (at > m.index && at < m.index + m[0].length) at = m.index + m[0].length;
  setInput(rl.line, at);
}

export const clearScreen = () => { if (tty) { out(`${ESC}2J${ESC}3J`); trailing = 2; layout(); } };

function layout() {
  rows = stdout.rows;
  const bottom = rows - 2 - inputH;
  out(`${ESC}${bottom};1H${ESC}J${ESC}1;${bottom}r${ESC}${bottom};1H\x1b7`);
  draw();
}

if (tty) {
  out('\n\n\n');
  layout();
  tick();
  out(`${ESC}?2004h`);
  stdin.on('data', onInput);
  stdin.resume();
  stdout.on('resize', layout);
  process.on('exit', () => out(`${ESC}?1006l${ESC}?1000l${ESC}?2004l${ESC}r${ESC}${rows - 1 - inputH};1H${ESC}J`));
}

function emit(text: string) {
  const lead = /^\n*/.exec(text)?.[0].length ?? 0;
  text = '\n'.repeat(Math.min(lead, 2 - trailing)) + text.slice(lead);
  if (!text) return;
  const visible = plain(text);
  trailing = /^\n*$/.test(visible) ? Math.min(2, trailing + visible.length) : (/\n*$/.exec(visible)?.[0].length ?? 0);
  if (!tty) { out(text); return; }
  out(`${ESC}?25l\x1b8${text}\x1b7`);
  schedule();
}

export const line = (text: string) => { emit(`${text}\n`); if (tty && busy()) tick(); };

type Format = (text: string) => string;
let format: Format | undefined;
function stream(text: string, fmt: Format, style: Format) {
  if (format !== fmt) { flush(); format = fmt; liveStyle = style; }
  const parts = (live + text.replace(/\t/g, '  ')).split('\n');
  live = parts.pop() ?? '';
  for (const part of parts) emit(fmt(part));
  schedule();
}
function flush() {
  if (!format) return;
  const rest = live ? format(live) : '';
  live = '';
  emit(`${rest}${format === markdownLine ? endMarkdown() : ''}`);
  format = undefined;
  schedule();
}

export function activity(text: string) {
  if (!tty || bar.activity === text) return;
  if (!bar.activity) bar.since = Date.now();
  bar.activity = text;
  tick();
}
function tick() {
  spinner ??= setInterval(() => {
    draw();
    if (!busy()) { clearInterval(spinner); spinner = undefined; }
  }, 90);
}
export function idle() {
  flush();
  bar.activity = '';
  running.clear();
  schedule();
}

export const userMessage = (text: string) => line(`\n${userBg(` ❯ ${text} `)}\n`);

let queue: Promise<unknown> = Promise.resolve();
let asking: AbortController | undefined;
export const cancelQuestions = () => { asking?.abort(); };
// Approval answers ("y", "n"…) are not messages: keep them out of ↑ history.
const forget = (answer: string) => { const h = (rl as unknown as { history?: string[] }).history; if (h?.[0] === answer) h.shift(); };
export function ask(question: string, prompt = 'answer ❯ '): Promise<string> {
  const answer = queue.then(() => new Promise<string>((res) => {
    inputReady();
    asking = new AbortController();
    const { signal } = asking;
    signal.addEventListener('abort', () => { line(dim('  ↳ (cancelled)')); res('n'); }, { once: true });
    line(`${tty ? '\x07' : ''}${question}`);
    notify('harness needs you', question.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' · '));
    rl.question(prompt, { signal }, (a) => { asking = undefined; forget(a); line(dim(`  ↳ ${a.trim() || '(empty)'}`)); res(expandPastes(a).trim()); });
  }));
  queue = answer.catch(() => undefined);
  return answer;
}

const inline = (text: string) => text
  .replace(/`([^`]+)`/g, (_, c) => cyan(c))
  .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => bold(a ?? b))
  .replace(/(^|[^*\w])\*([^*\s][^*]*)\*|(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, (_, p1, a, p2, b) => `${p1 ?? p2}${italic(a ?? b)}`)
  .replace(/~~([^~]+)~~/g, (_, t) => strike(t))
  .replace(/(?<!\x1b)\[([^\]\x1b]+)\]\(([^)\s]+)\)/g, (_, t, u) => `${underline(blue(t))} ${gray(`(${u})`)}`);

let fence: string | undefined;
// Tables stream: column widths come from the header and the first few rows, then every row is
// printed as soon as it arrives; cells wider than their column wrap inside it.
type Table = { pending: string[]; w?: number[]; plain?: boolean };
let table: Table | undefined;
const SAMPLE_ROWS = 4;
const isRule = (row: string) => /^[\s|:-]+$/.test(row);
const cellsOf = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const rule = (w: number[], l: string, m: string, r: string) => `${dim(`${l}${w.map((x) => '─'.repeat(x + 2)).join(m)}${r}`)}\n`;
const plainRow = (row: string) => `${inline(row).replace(/\|/g, dim('│'))}\n`;

function columnWidths(rows: string[][]): number[] | undefined {
  const n = Math.max(...rows.map((r) => r.length));
  const w = Array.from({ length: n }, (_, i) => Math.max(3, ...rows.map((r) => width(inline(r[i] ?? '')))));
  const room = cols() - 2 - (3 * n + 1);
  if (room < 6 * n) return undefined;
  for (let over = w.reduce((a, b) => a + b, 0) - room; over > 0; over--) w[w.indexOf(Math.max(...w))]--;
  return w;
}

function wrapCell(text: string, w: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (word) {
      const room = w - (cur ? width(cur) + 1 : 0);
      if (width(word) <= room) { cur = cur ? `${cur} ${word}` : word; word = ''; }
      else if (cur) { out.push(cur); cur = ''; }
      else { out.push(word.slice(0, w)); word = word.slice(w); }
    }
  }
  return [...out, cur];
}

function tableRow(cells: string[], w: number[], head = false): string {
  const wrapped = w.map((x, i) => wrapCell(cells[i] ?? '', x));
  return Array.from({ length: Math.max(...wrapped.map((c) => c.length)) }, (_, j) =>
    `${dim('│')}${w.map((x, i) => { const t = inline(wrapped[i][j] ?? ''); return ` ${head ? bold(t) : t}${' '.repeat(Math.max(0, x - width(t)))} `; }).join(dim('│'))}${dim('│')}\n`).join('');
}

function startTable(t: Table): string {
  const lines = t.pending;
  t.pending = [];
  const rows = lines.filter((r) => !isRule(r)).map(cellsOf);
  const w = rows.length ? columnWidths(rows) : undefined;
  if (!w) { t.plain = true; return lines.map(plainRow).join(''); }
  t.w = w;
  const [head = [], ...body] = rows;
  return `${rule(w, '┌', '┬', '┐')}${tableRow(head, w, true)}${body.length ? rule(w, '├', '┼', '┤') : ''}${body.map((r) => tableRow(r, w)).join('')}`;
}

function tableLine(text: string): string {
  const t = (table ??= { pending: [] });
  if (t.plain) return plainRow(text);
  if (t.w) return isRule(text) ? '' : tableRow(cellsOf(text), t.w);
  t.pending.push(text);
  return t.pending.filter((r) => !isRule(r)).length > SAMPLE_ROWS ? startTable(t) : '';
}

function endTable(): string {
  const t = table;
  table = undefined;
  if (!t) return '';
  const body = t.pending.length ? startTable(t) : '';
  return `${body}${t.w ? rule(t.w, '└', '┴', '┘') : ''}`;
}
const endMarkdown = () => { fence = undefined; return endTable(); };

function markdownLine(text: string): string {
  if (fence === undefined && /^\s*\|.*\|\s*$/.test(text)) return tableLine(text);
  const flushed = endTable();
  const mark = /^\s*(```|~~~)\s*(\S*)/.exec(text);
  if (mark) {
    const opening = fence === undefined;
    fence = opening ? mark[2] : undefined;
    return `${flushed}${dim(opening ? `╭─${mark[2] ? ` ${mark[2]} ` : ''}${'─'.repeat(Math.max(4, 30 - mark[2].length))}` : `╰${'─'.repeat(33)}`)}\n`;
  }
  if (fence !== undefined) return `${flushed}${dim('│ ')}${cyan(text)}\n`;
  const heading = /^(#{1,6})\s+(.*)$/.exec(text);
  if (heading) {
    const t = inline(heading[2]);
    return `${flushed}\n${heading[1].length === 1 ? bold(underline(magenta(t))) : heading[1].length === 2 ? bold(magenta(t)) : bold(t)}\n`;
  }
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(text)) return `${flushed}${dim('─'.repeat(Math.min(60, cols() - 1)))}\n`;
  return `${flushed}${inline(text
    .replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+/, (_, sp, c) => `${sp}${c === ' ' ? '☐' : green('☑')} `)
    .replace(/^(\s*)[-*+]\s+/, (_, sp) => `${sp}${cyan('•')} `)
    .replace(/^(\s*)(\d+)[.)]\s+/, (_, sp, num) => `${sp}${cyan(`${num}.`)} `)
    .replace(/^(\s*)>\s?/, (_, sp) => `${sp}${gray('▌ ')}`))}\n`;
}
const thought: Format = (text) => (text.trim() ? `${gray(italic(`  ${text}`))}\n` : '');
const thoughtStyle: Format = (text) => gray(italic(`  ${text}`));

export type Part = TextStreamPart<ToolSet>;
export type Handlers = { [K in Part['type']]?: (part: Extract<Part, { type: K }>) => void };
export const handle = (handlers: Handlers, part: Part) => (handlers[part.type] as ((p: Part) => void) | undefined)?.(part);

export const tokens = (n: number | undefined) => (n == null ? '?' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const MAIN_ARG = ['command', 'path', 'url', 'query', 'name', 'task', 'phase', 'id', 'text', 'app_name', 'key'];
function summarize(input: unknown): string {
  if (input == null || typeof input !== 'object') return String(input ?? '');
  const o = input as Record<string, unknown>;
  const main = MAIN_ARG.find((k) => typeof o[k] === 'string' || typeof o[k] === 'number');
  const rest = Object.entries(o).filter(([k]) => k !== main).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return [main ? String(o[main]) : '', ...rest].filter(Boolean).join('  ');
}
export function resultText(output: unknown): string {
  if (typeof output === 'string') return output;
  const content = (output as { content?: { type: string; text?: string }[] } | undefined)?.content;
  if (Array.isArray(content)) return content.map((c) => c.text ?? `[${c.type}]`).join(' ');
  return JSON.stringify(output) ?? '';
}
const resultLine = (output: unknown) => {
  const text = resultText(output);
  const shown = text.split('\n').filter((l) => l.trim()).slice(0, 4).join(' · ') || '(empty)';
  return `${fit(shown, cols() - 24)}${text.length > 200 ? gray(` · ${tokens(text.length)} chars`) : ''}`;
};

export const render: Handlers = {
  'reasoning-delta': (p) => {
    count();
    activity('thinking');
    if (format !== thought) { flush(); line(`\n${gray(italic('✻ thinking'))}`); }
    stream(p.text, thought, thoughtStyle);
  },
  'text-delta': (p) => {
    count();
    activity('writing');
    if (format !== markdownLine) { flush(); line(''); }
    stream(p.text, markdownLine, (s) => s);
  },
  'reasoning-end': () => flush(),
  'text-end': () => flush(),
  'tool-input-start': (p) => activity(`preparing ${p.toolName}`),
  'tool-input-delta': count,
  'tool-call': (p) => {
    flush();
    running.set(p.toolCallId, [p.toolName, summarize(p.input)]);
    activity(`running ${p.toolName}`);
    line(`\n${green('⏺')} ${bold(p.toolName)} ${gray(fit(summarize(p.input), cols() - width(p.toolName) - 6))}`);
  },
  'tool-result': (p) => (running.delete(p.toolCallId), line(`  ${gray('⎿')}  ${dim(resultLine(p.output))}`)),
  'tool-error': (p) => (running.delete(p.toolCallId), line(`  ${red('⎿  ✗')} ${red(fit(String(p.error), cols() - 8))}`)),
  'tool-approval-response': (p) => { if (p.approved) return; running.delete(p.toolCall.toolCallId); line(`  ${red('⎿  ⛔ denied')}${p.reason ? gray(` · ${fit(p.reason, cols() - 20)}`) : ''}`); },
  'finish-step': (p) => { bar.rate = p.performance.outputTokensPerSecond ? ` · ${p.performance.outputTokensPerSecond.toFixed(0)} tok/s` : ''; },
  abort: () => { flush(); running.clear(); line(yellow('■ stopped')); },
};

const agentColor = (id: string) => PALETTE[[...id].reduce((h, c) => h + c.charCodeAt(0), 0) % PALETTE.length];
export const agentTag = (id: string) => agentColor(id.split('·')[0])(`◆ ${id}`);
export const brief = (id: string, onEvent: (e: string) => void): Handlers => ({
  'tool-call': (p) => {
    const e = `${p.toolName} ${fit(summarize(p.input), 80)}`;
    onEvent(`→ ${e}`);
    line(`${agentTag(id)} ${gray(fit(e, cols() - width(id) - 6))}`);
  },
  'tool-error': (p) => line(`${agentTag(id)} ${red(`✗ ${p.toolName}: ${fit(String(p.error), cols() - width(id) - 12)}`)}`),
  'finish-step': () => onEvent('step'),
  'text-delta': count,
  'reasoning-delta': count,
  'tool-input-delta': count,
});
