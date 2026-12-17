import type { ToolSet } from 'ai';
import { resultText } from '../ui.ts';

export const INTERACTIONS = new Set(['click', 'press', 'browser_click', 'browser_press_key']);
const IMPORTANT = new RegExp('\\b(buy|purchase|pay|payment|checkout|check out|place order|order now|subscribe|unsubscribe|delete|remove|destroy|erase|wipe|' +
  'send|transfer|withdraw|publish|post|tweet|share|invite|donate|book now|reserve|confirm|approve|sign (the )?(contract|agreement)|' +
  'deactivate|close (my )?account|cancel (my )?(account|subscription|order|plan|booking)|upgrade|downgrade|refund)\\b', 'i');

export const isImportant = (label: string) => IMPORTANT.test(label);

const snapshots = new Map<string, string>();
export function rememberSnapshot(id: string, tree: string) {
  snapshots.set(id, tree);
  if (snapshots.size > 30) snapshots.delete(snapshots.keys().next().value as string);
}

export function axLabel(input: unknown): string | undefined {
  const { element_index: index, snapshot_id: id } = (input ?? {}) as { element_index?: number; snapshot_id?: string };
  const tree = id ? snapshots.get(id) : undefined;
  if (typeof index !== 'number' || !tree) return undefined;
  return new RegExp(`\\[${index}\\] AX[^\\n]*`).exec(tree)?.[0].slice(0, 200);
}

type Run = (input: unknown, options: unknown) => Promise<unknown>;

export async function elementLabel(toolName: string, input: unknown, tools?: ToolSet): Promise<string | undefined> {
  const { selector, backendNodeId, key, element } = (input ?? {}) as { selector?: string; backendNodeId?: number; key?: string; element?: string };
  if (element) return element;
  if (toolName.startsWith('browser_')) return undefined;
  const call = (name: string, args: object) => (tools?.[name]?.execute as Run | undefined)?.(args, { toolCallId: 'approval-check', messages: [] });
  try {
    if (backendNodeId) return resultText(await call('nodeDetails', { backendNodeId }));
    const target = selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.activeElement';
    const withForm = toolName === 'press' && /enter/i.test(key ?? '');
    const script = `(() => { const e = ${target}; if (!e) return ''; const f = ${withForm} && e.closest('form');
      return [e.innerText, e.value, e.getAttribute('aria-label'), e.title, f && [...f.querySelectorAll('button,[type=submit]')].map((b) => b.innerText || b.value).join(' '), f && f.action]
        .filter(Boolean).join(' | ').slice(0, 300); })()`;
    const label = resultText(await call('evaluate', { script }));
    return label || undefined;
  } catch {
    return undefined;
  }
}
