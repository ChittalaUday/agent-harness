import type { ModelMessage } from 'ai';
import { quickText } from '../config.ts';

const JUDGE = `You are the approval gate for an autonomous QA / testing agent. Decide whether a tool call may run without the user, or needs the user's attention.
ALLOW routine testing work: navigating and clicking ordinary UI (login, menus, tabs, next, search, forms with test data), running local builds/tests/scripts,
installing and driving the app under test on an emulator or test device (adb install, input, am start), reading logs, local dev servers,
requests to localhost / test / staging hosts, killing processes the agent started.
ASK for anything with real-world, external or irreversible effects: payments or purchases, messages/emails to real people, publishing or posting,
deleting or changing real (production) data or accounts, pushing code or releases, entering credentials on real third-party sites,
acting on production hosts or a physical personal device, or anything that does not fit the user's task.
Reply with JSON only: {"decision":"allow"|"ask","reason":"<max 15 words>"}`;

export const lastUserText = (messages: ModelMessage[] = []) => {
  const m = [...messages].reverse().find((x) => x.role === 'user');
  return typeof m?.content === 'string' ? m.content : (m?.content ?? []).flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' ');
};

export async function judge(toolName: string, input: unknown, task: string, label?: string): Promise<{ allow: boolean; reason: string }> {
  try {
    const text = await quickText(
      `User's task: ${task.slice(0, 1500)}\nTool: ${toolName}\nInput: ${JSON.stringify(input).slice(0, 1500)}${label ? `\nTarget element: ${label}` : ''}`,
      { system: JUDGE },
    );
    const decision = /"decision"\s*:\s*"(allow|ask)"/.exec(text)?.[1];
    const reason = /"reason"\s*:\s*"([^"]*)"/.exec(text)?.[1] ?? '';
    return { allow: decision === 'allow', reason: decision ? reason : `unclear judge reply: ${text.slice(0, 80)}` };
  } catch (err) {
    return { allow: false, reason: `judge unavailable: ${(err as Error).message}` };
  }
}
