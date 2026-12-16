import { createInterface } from 'node:readline';
import { stdin, stdout, env } from 'node:process';
import { streamText, type ModelMessage } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

const { LLM_URL, LLM_MODEL } = env;
if (!LLM_URL || !LLM_MODEL) throw new Error('Set LLM_URL and LLM_MODEL in .env');

const provider = createOpenAICompatible({ name: 'llm', baseURL: LLM_URL });
const model = provider(LLM_MODEL);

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
      const result = streamText({ model, messages, onError: ({ error }) => { failure = error; } });
      for await (const chunk of result.textStream) stdout.write(chunk);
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
