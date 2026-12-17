import type { ModelMessage, ToolApprovalStatus, ToolSet } from 'ai';
import { ask, line, red, dim, green, gray, bold, yellow, agentTag, fit } from '../ui.ts';
import { bashDecision } from './commands.ts';
import { isRead } from '../tools/sql.ts';
import { config } from '../config.ts';
import { remember } from '../settings.ts';
import { INTERACTIONS, isImportant, elementLabel, axLabel } from './clicks.ts';
import { judge, lastUserText } from './judge.ts';
import { blockedHost } from './blocked.ts';
import { envFile, grantEnvFile } from './paths.ts';

const LOCAL_AUTO = new Set(['read_file', 'view_image', 'write_file', 'edit_file', 'remember', 'forget', 'spawn_agent', 'agent_status', 'agent_result', 'agent_stop', 'screenshot', 'acceptCookies', 'list_sessions', 'recall_session', 'tool_graph', 'open_tools', 'run_phase', 'skill',
  'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_take_screenshot', 'browser_wait_for', 'browser_console_messages',
  'browser_network_requests', 'browser_tabs', 'browser_hover', 'browser_resize', 'browser_close']);
type Meta = { alwaysAsk?: boolean; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } };
const AX_CLICKS = /^computer_(click|double_click|right_click)$/;

export type Decision = 'approved' | 'ask' | 'secret' | { type: 'denied'; reason: string };

export function policy(toolName: string, input: unknown, tools?: ToolSet): Decision {
  const host = blockedHost(JSON.stringify(input ?? ''));
  if (host) return { type: 'denied', reason: `guardrail: ${host} is a blocked (Chinese) host. harness never connects to Chinese sites or services. Do not retry or work around this; use another source.` };
  if (toolName === 'bash') return bashDecision(String((input as { command?: string }).command ?? ''));
  if (toolName === 'sql_query') return isRead(String((input as { query?: string }).query ?? '')) ? 'approved' : 'ask';
  if (/^(read_file|write_file|edit_file)$/.test(toolName) && envFile(input)) return 'secret';
  const meta = (tools?.[toolName] as { metadata?: Meta } | undefined)?.metadata;
  if (meta?.alwaysAsk) return 'ask';
  const hints = meta?.annotations;
  return LOCAL_AUTO.has(toolName) || hints?.readOnlyHint || hints?.destructiveHint === false ? 'approved' : 'ask';
}

export type ApprovalMode = 'model' | 'ask' | 'auto';
const savedAlways = (process.env.HARNESS_ALWAYS_ALLOW ?? '').split(',').map((k) => k.trim()).filter(Boolean);
export const approvals: { mode: ApprovalMode; always: Set<string> } = { mode: config.approvalMode, always: new Set(savedAlways) };

/** Approval mode and "always allow" answers are kept between sessions in ~/.harness/.env. */
export function setApprovalMode(mode: ApprovalMode) { approvals.mode = mode; remember({ HARNESS_APPROVALS: mode }); }
export function allowAlways(key?: string) {
  if (key) approvals.always.add(key); else approvals.always.clear();
  remember({ HARNESS_ALWAYS_ALLOW: [...approvals.always].join(',') });
}

const alwaysKey = (toolName: string, input: unknown) =>
  toolName === 'bash' ? `bash:${String((input as { command?: string }).command ?? '').trim().split(/\s+/)[0]}` : toolName;

type Call = { toolCall: { toolName: string; input: unknown }; tools?: ToolSet; messages?: ModelMessage[] };

export function approver(label: string) {
  return async ({ toolCall: { toolName, input }, tools, messages }: Call): Promise<ToolApprovalStatus> => {
    const decision = policy(toolName, input, tools);
    if (decision === 'secret') {
      // Always the user, never auto mode, "always allow" or the model judge.
      const shown = toolName === 'bash' ? String((input as { command?: string }).command) : JSON.stringify(input);
      const answer = await ask(
        `\n${red(bold('🔒 .env access'))}${label !== 'main' ? ` ${agentTag(label)}` : ''}\n  ${bold(toolName)} ${dim(fit(shown, 400))}\n` +
          `  ${dim('The file may hold passwords and keys; what it contains becomes visible to the model.')}\n  ${bold('y')} allow once · ${bold('n')} no`,
        'allow? ❯ ',
      );
      if (answer !== 'y' && answer !== 'yes') return { type: 'denied', reason: 'user denied access to the .env file' };
      const full = envFile(input);
      if (full) grantEnvFile(full);
      return 'approved';
    }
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
    if (answer === 'a') { allowAlways(key); return 'approved'; }
    return { type: 'denied', reason: answer && answer !== 'n' ? `user denied: ${answer}` : 'user denied this call' };
  };
}
