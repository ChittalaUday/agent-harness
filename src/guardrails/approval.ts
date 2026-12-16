import type { ModelMessage, ToolApprovalStatus, ToolSet } from 'ai';
import { ask, write, red, dim, green } from '../ui.ts';
import { deniedCommand, bashAllowed } from './commands.ts';
import { INTERACTIONS, isImportant, elementLabel } from './clicks.ts';
import { judge, lastUserText } from './judge.ts';

const LOCAL_AUTO = new Set(['read_file', 'write_file', 'edit_file', 'sql_query', 'remember', 'forget', 'spawn_agent', 'agent_status', 'agent_result', 'agent_stop', 'screenshot', 'acceptCookies', 'list_sessions', 'recall_session',
  'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_take_screenshot', 'browser_wait_for', 'browser_console_messages',
  'browser_network_requests', 'browser_tabs', 'browser_hover', 'browser_resize', 'browser_close']);
type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean };

export type Decision = 'approved' | 'ask' | { type: 'denied'; reason: string };

export function policy(toolName: string, input: unknown, tools?: ToolSet): Decision {
  if (toolName === 'bash') {
    const command = String((input as { command?: string }).command ?? '');
    const deny = deniedCommand(command);
    if (deny) return { type: 'denied', reason: `guardrail: ${deny}. Do not retry or work around this; choose another approach or ask the user.` };
    return bashAllowed(command) ? 'approved' : 'ask';
  }
  const hints = (tools?.[toolName] as { metadata?: { annotations?: Annotations } } | undefined)?.metadata?.annotations;
  return LOCAL_AUTO.has(toolName) || hints?.readOnlyHint || hints?.destructiveHint === false ? 'approved' : 'ask';
}

export type ApprovalMode = 'model' | 'ask' | 'auto';
export const approvals: { mode: ApprovalMode; always: Set<string> } = { mode: 'model', always: new Set<string>() };

const alwaysKey = (toolName: string, input: unknown) =>
  toolName === 'bash' ? `bash:${String((input as { command?: string }).command ?? '').trim().split(/\s+/)[0]}` : toolName;

type Call = { toolCall: { toolName: string; input: unknown }; tools?: ToolSet; messages?: ModelMessage[] };

export function approver(label: string) {
  return async ({ toolCall: { toolName, input }, tools, messages }: Call): Promise<ToolApprovalStatus> => {
    const decision = policy(toolName, input, tools);
    if (decision !== 'ask') return decision;
    const key = alwaysKey(toolName, input);
    if (approvals.mode === 'auto' || approvals.always.has(key)) return 'approved';

    const target = INTERACTIONS.has(toolName) ? await elementLabel(toolName, input, tools) : undefined;
    const important = target !== undefined && isImportant(target);
    if (target && !important) return 'approved';

    let why = important ? 'important action' : '';
    if (!important && approvals.mode === 'model') {
      const verdict = await judge(toolName, input, lastUserText(messages), target);
      if (verdict.allow) { write(`\n${green('✓')} ${dim(`[${label}] auto-approved ${toolName}: ${verdict.reason}`)}`); return 'approved'; }
      why = verdict.reason;
    }

    const shown = `${toolName === 'bash' ? String((input as { command?: string }).command) : JSON.stringify(input)}${target ? `  "${target}"` : ''}`;
    const answer = await ask(
      `\n${red('approve?')} [${label}] ${toolName} ${dim(shown.length > 400 ? `${shown.slice(0, 400)}…` : shown)}${why ? `\n  ${red('why:')} ${why}` : ''}\n` +
        `  y = yes, a = always allow ${key}, n = no, or type a reason/instruction to deny > `,
    );
    if (answer === 'y' || answer === 'yes') return 'approved';
    if (answer === 'a') { approvals.always.add(key); return 'approved'; }
    return { type: 'denied', reason: answer && answer !== 'n' ? `user denied: ${answer}` : 'user denied this call' };
  };
}
