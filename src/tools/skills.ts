import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tool } from 'ai';
import { config, quickText } from '../config.ts';
import { schema } from './graph.ts';

const { skillsDir } = config;

const field = (head: string, key: string) => {
  const raw = head.match(new RegExp(`^${key}:\\s*(.*)$`, 'm'))?.[1].trim() ?? '';
  if (raw.startsWith('"')) { try { return JSON.parse(raw) as string; } catch { return raw.replace(/^"(.*)"(\s+#.*)?$/, '$1'); } }
  return raw.replace(/^'(.*)'$/, '$1');
};

export function parseSkill(text: string) {
  const [, head = '', body = text] = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/) ?? [];
  return { name: field(head, 'name'), description: field(head, 'description'), body: body.trim() };
}

export const skills = existsSync(skillsDir)
  ? readdirSync(skillsDir).filter((d) => existsSync(join(skillsDir, d, 'SKILL.md'))).map((dir) => {
    const path = join(skillsDir, dir);
    const { name, description, body } = parseSkill(readFileSync(join(path, 'SKILL.md'), 'utf8'));
    const files = readdirSync(path, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== 'SKILL.md').map((f) => join(f.parentPath, f.name));
    return { name: name || dir, description, body, files, dir: path };
  })
  : [];

export const skillsOverview = () => skills.map((s) => `- ${s.name}: ${s.description}`).join('\n');

export async function suggestSkills(request: string, signal?: AbortSignal): Promise<string[]> {
  if (!skills.length) return [];
  try {
    const text = await quickText(
      `An agent got this request:\n<request>\n${request.slice(0, 3000)}\n</request>\n\nWhich of the skills listed above would help with this request? Include a skill when its description covers the request even partly; anything about how a page or UI looks, reads or feels counts as UI design. Reply with only a JSON array of skill names, most relevant first, at most 3, or [] for small talk, quick facts, or plain tasks no skill covers.`,
      { system: `Skills (playbooks) an agent can load:\n${skillsOverview()}`, maxOutputTokens: 100, timeoutMs: 20_000, signal },
    );
    const names = new Set(skills.map((k) => k.name));
    return [...new Set(text.match(/[a-z0-9-]+/g) ?? [])].filter((n) => names.has(n)).slice(0, 3);
  } catch {
    return [];
  }
}

export const skillHint = (names: string[]) =>
  names.length ? `\n\n(Skill check: ${names.join(', ')} may fit this. If one does, call skill with its name first and follow it.)` : '';

export const skillTools = skills.length ? {
  skill: tool({
    description: 'Load a skill: expert step-by-step instructions for a kind of task. Call it with the skill name before starting work the skill fits, then follow it.',
    inputSchema: schema<{ name: string }>({ name: { type: 'string', enum: skills.map((s) => s.name) } }, ['name']),
    execute: async ({ name }) => {
      const s = skills.find((k) => k.name === name);
      if (!s) return `No skill "${name}". Available: ${skills.map((k) => k.name).join(', ')}`;
      const { files, body } = s;
      return `Skill "${s.name}". Its base directory is ${s.dir}: resolve relative paths in it (reference/..., scripts/..., .agents/skills/${s.name}/...) there. Follow these instructions now. ` +
        'Where they mention a slash command or another skill (e.g. /tdd), load that skill with this tool. ' +
        'Where they mention background agents or sub-agents, use spawn_agent / run_phase if you have them, otherwise do that part yourself. Where they ask the user something, ask in your reply. If a script or command it names fails, follow its fallback instead of retrying.\n' +
        `${files.length ? `Supporting files (read with read_file when the instructions point to them):\n${files.map((f) => `- ${f}`).join('\n')}\n` : ''}\n${body}`;
    },
  }),
} : {};
