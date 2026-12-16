import { createInterface } from 'node:readline';
import { stdin, stdout, env } from 'node:process';
import { streamText, isStepCount, type ModelMessage, type TextStreamPart, type ToolSet } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { loadTools } from './tools/index.ts';

const ansi = (code: number) => (t: string) => `\x1b[${code}m${t}\x1b[0m`;
const [dim, red, green, cyan] = [2, 31, 32, 36].map(ansi);

const { tools, close: closeTools } = await loadTools();
stdout.write(dim(`tools (${Object.keys(tools).length}): ${Object.keys(tools).join(', ')}\n`));
const system = `Today is ${new Date().toDateString()}. You control a real headless web browser through tools (search, goto, markdown, click, fill, evaluate, ...). Use it for anything current or factual you are unsure of: search, open pages, interact with them as needed, then answer concisely and cite the URLs you used.`;

const { LLM_URL, LLM_MODEL } = env;
if (!LLM_URL || !LLM_MODEL) throw new Error('Set LLM_URL and LLM_MODEL in .env');

const provider = createOpenAICompatible({ name: 'llm', baseURL: LLM_URL, includeUsage: true });
const model = provider(LLM_MODEL);

// Live terminal view of the stream: one handler per part type; unlisted types are ignored.
type Part = TextStreamPart<ToolSet>;
type Handlers = { [K in Part['type']]?: (part: Extract<Part, { type: K }>) => void };
let mode = '';
const enter = (m: string, label = '') => { if (mode !== m) { stdout.write(`\n${label}`); mode = m; } };
const preview = (v: unknown) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return `${s.length} chars: ${s.slice(0, 120).replace(/\s+/g, ' ')}…`; };
const render: Handlers = {
  'reasoning-delta': (p) => { enter('think', dim('thinking: ')); stdout.write(dim(p.text)); },
  'text-delta': (p) => { enter('text'); stdout.write(p.text); },
  'tool-call': (p) => { mode = ''; stdout.write(`\n${cyan(`→ ${p.toolName}`)} ${dim(JSON.stringify(p.input))}`); },
  'tool-result': (p) => stdout.write(`\n${green('←')} ${dim(preview(p.output))}`),
  'tool-error': (p) => stdout.write(`\n${red('✗ tool error:')} ${String(p.error)}`),
  'finish-step': (p) => { mode = ''; stdout.write(`\n${dim(`[step: ${p.finishReason}, in ${p.usage.inputTokens ?? '?'} / out ${p.usage.outputTokens ?? '?'} tok, ${p.performance.outputTokensPerSecond?.toFixed(1) ?? '?'} tok/s]`)}`); },
  finish: (p) => stdout.write(`\n${dim(`[done: ${p.totalUsage.inputTokens ?? '?'} in / ${p.totalUsage.outputTokens ?? '?'} out tokens total]`)}`),
};

const rl = createInterface({ input: stdin, output: stdout });
const messages: ModelMessage[] = [];

stdout.write('YOU > ');
for await (const line of rl) {
  const input = line.trim();
  if (input === '/exit') break;
  if (input) {
    messages.push({ role: 'user', content: input });
    try {
      let failure: unknown;
      const result = streamText({ model, system, messages, tools, stopWhen: isStepCount(25), onError: ({ error }) => { failure = error; } });
      for await (const part of result.fullStream) (render[part.type] as ((p: Part) => void) | undefined)?.(part);
      if (failure) throw failure;
      stdout.write('\n');
      messages.push(...(await result.responseMessages));
    } catch (err) {
      messages.pop(); // drop the failed turn
      const msg = (err as Error).message;
      console.error('error:', msg, msg.includes('Cannot connect') ? `\n(is ${LLM_URL} reachable? for dgx_spark run \`pnpm tunnel\`)` : '');
    }
  }
  stdout.write('> ');
}
rl.close();
await closeTools();
