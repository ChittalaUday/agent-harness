import type { ToolSet } from 'ai';

export const INTERACTIONS = new Set(['click', 'press', 'browser_click', 'browser_press_key']);
const IMPORTANT = new RegExp('\\b(buy|purchase|pay|payment|checkout|check out|place order|order now|subscribe|unsubscribe|delete|remove|destroy|erase|wipe|' +
  'send|transfer|withdraw|publish|post|tweet|share|invite|donate|book now|reserve|confirm|approve|sign (the )?(contract|agreement)|' +
  'deactivate|close (my )?account|cancel (my )?(account|subscription|order|plan|booking)|upgrade|downgrade|refund)\\b', 'i');

export const isImportant = (label: string) => IMPORTANT.test(label);

type Run = (input: unknown, options: unknown) => Promise<unknown>;
const textOf = (result: unknown) =>
  ((result as { content?: { text?: string }[] } | null)?.content ?? []).map((c) => c.text ?? '').join(' ');

export async function elementLabel(toolName: string, input: unknown, tools?: ToolSet): Promise<string | undefined> {
  const { selector, backendNodeId, key, element } = (input ?? {}) as { selector?: string; backendNodeId?: number; key?: string; element?: string };
  if (element) return element;
  if (toolName.startsWith('browser_')) return undefined;
  const call = (name: string, args: object) => (tools?.[name]?.execute as Run | undefined)?.(args, { toolCallId: 'approval-check', messages: [] });
  try {
    if (backendNodeId) return textOf(await call('nodeDetails', { backendNodeId }));
    const target = selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.activeElement';
    const withForm = toolName === 'press' && /enter/i.test(key ?? '');
    const script = `(() => { const e = ${target}; if (!e) return ''; const f = ${withForm} && e.closest('form');
      return [e.innerText, e.value, e.getAttribute('aria-label'), e.title, f && [...f.querySelectorAll('button,[type=submit]')].map((b) => b.innerText || b.value).join(' '), f && f.action]
        .filter(Boolean).join(' | ').slice(0, 300); })()`;
    const label = textOf(await call('evaluate', { script }));
    return label || undefined;
  } catch {
    return undefined;
  }
}
