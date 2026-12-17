import type { ModelMessage, ToolApprovalStatus, ToolSet } from 'ai';
import { ask, line, red, dim, green, gray, bold, yellow, agentTag, fit } from '../ui.ts';
import { bashDecision } from './commands.ts';
import { isRead } from '../tools/sql.ts';
import { config } from '../config.ts';
import { INTERACTIONS, isImportant, elementLabel, axLabel } from './clicks.ts';
import { judge, lastUserText } from './judge.ts';

const LOCAL_AUTO = new Set(['read_file', 'write_file', 'edit_file', 'remember', 'forget', 'spawn_agent', 'agent_status', 'agent_result', 'agent_stop', 'screenshot', 'acceptCookies', 'list_sessions', 'recall_session', 'tool_graph', 'open_tools', 'run_phase', 'skill',
  'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_take_screenshot', 'browser_wait_for', 'browser_console_messages',
  'browser_network_requests', 'browser_tabs', 'browser_hover', 'browser_resize', 'browser_close']);
type Meta = { alwaysAsk?: boolean; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } };
const AX_CLICKS = /^computer_(click|double_click|right_click)$/;

export type Decision = 'approved' | 'ask' | { type: 'denied'; reason: string };

export function policy(toolName: string, input: unknown, tools?: ToolSet): Decision {
  if (toolName === 'bash') return bashDecision(String((input as { command?: string }).command ?? ''));
  if (toolName === 'sql_query') return isRead(String((input as { query?: string }).query ?? '')) ? 'approved' : 'ask';
  const meta = (tools?.[toolName] as { metadata?: Meta } | undefined)?.metadata;
  if (meta?.alwaysAsk) return 'ask';
  const hints = meta?.annotations;
  return LOCAL_AUTO.has(toolName) || hints?.readOnlyHint || hints?.destructiveHint === false ? 'approved' : 'ask';
}

export type ApprovalMode = 'model' | 'ask' | 'auto';
export const approvals: { mode: ApprovalMode; always: Set<string> } = { mode: config.approvalMode, always: new Set<string>() };

const alwaysKey = (toolName: string, input: unknown) =>
  toolName === 'bash' ? `bash:${String((input as { command?: string }).command ?? '').trim().split(/\s+/)[0]}` : toolName;

type Call = { toolCall: { toolName: string; input: unknown }; tools?: ToolSet; messages?: ModelMessage[] };

export function approver(label: string) {
  return async ({ toolCall: { toolName, input }, tools, messages }: Call): Promise<ToolApprovalStatus> => {
    const decision = policy(toolName, input, tools);
    if (decision !== 'ask') return decision;
    const key = alwaysKey(toolName, input);
    if (approvals.mode === 'auto' || approvals.always.has(key)) return 'approved';

    const target = INTERACTIONS.has(toolName) ? await elementLabel(toolName, input, tools) : AX_CLICKS.test(toolName) ? axLabel(input) : undefined;
    const important = target !== undefined && isImportant(target);
    if (target && !important) return 'approved';

    let why = important ? 'important action' : '';
    if (!important && approvals.mode === 'model') {
      const verdict = await judge(toolName, input, lastUserText(messages), target);
      if (verdict.allow) { line(`  ${green('✓')} ${gray(`auto-approved ${toolName}${label !== 'main' ? ` for ${label}` : ''}: ${verdict.reason}`)}`); return 'approved'; }
      why = verdict.reason;
    }

    const shown = `${toolName === 'bash' ? String((input as { command?: string }).command) : JSON.stringify(input)}${target ? `  "${target}"` : ''}`;
    const answer = await ask(
      `\n${yellow(bold('⚠ approval needed'))}${label !== 'main' ? ` ${agentTag(label)}` : ''}\n` +
        `  ${bold(toolName)} ${dim(fit(shown, 400))}\n` +
        `${why ? `  ${red('why:')} ${why}\n` : ''}` +
        `  ${bold('y')} yes · ${bold('a')} always allow ${key} · ${bold('n')} no · or type what to do instead`,
      'approve? ❯ ',
    );
    if (answer === 'y' || answer === 'yes') return 'approved';
    if (answer === 'a') { approvals.always.add(key); return 'approved'; }
    return { type: 'denied', reason: answer && answer !== 'n' ? `user denied: ${answer}` : 'user denied this call' };
  };
}
