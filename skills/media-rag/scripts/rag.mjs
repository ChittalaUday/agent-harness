// BM25 index and search over a media folder's transcript and frame notes. Usage:
//   node rag.mjs index <dir>   |   node rag.mjs search <dir> "<query>" [k]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const secs = (t) => { const p = t.replace(',', '.').split(':').map(Number); return p.reduce((a, v) => a * 60 + v, 0); };
const stamp = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const words = (t) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function cues(dir) {
  for (const f of ['transcript.srt', 'transcript.vtt']) {
    const file = join(dir, f);
    if (!existsSync(file)) continue;
    const out = [];
    for (const block of readFileSync(file, 'utf8').replace(/\r/g, '').split(/\n\n+/)) {
      const m = block.match(/(\d+:\d+:\d+[.,]\d+|\d+:\d+[.,]\d+)\s*-->\s*(\d+:\d+:\d+[.,]\d+|\d+:\d+[.,]\d+)\s*\n([\s\S]*)/);
      if (m) out.push({ start: secs(m[1]), end: secs(m[2]), text: m[3].replace(/\n/g, ' ').replace(/<[^>]+>/g, '').trim(), source: 'transcript' });
    }
    if (out.length) return out;
  }
  const json = join(dir, 'transcript.json');
  if (existsSync(json)) {
    const data = JSON.parse(readFileSync(json, 'utf8'));
    const segs = data.segments ?? data.transcription ?? [];
    return segs.map((s) => ({ start: s.start ?? s.offsets?.from / 1000 ?? 0, end: s.end ?? s.offsets?.to / 1000 ?? 0, text: String(s.text ?? '').trim(), source: 'transcript' }));
  }
  return [];
}

function build(dir) {
  const chunks = [];
  let cur;
  for (const c of cues(dir)) {
    if (!cur || c.end - cur.start > 45) chunks.push((cur = { start: c.start, end: c.end, text: '', source: 'transcript' }));
    cur.text += ` ${c.text}`; cur.end = c.end;
  }
  const notes = join(dir, 'frames.md');
  if (existsSync(notes)) for (const l of readFileSync(notes, 'utf8').split('\n')) {
    const m = l.match(/\[(\d+:\d+(?::\d+)?)\]\s*(.+)/);
    if (m) chunks.push({ start: secs(m[1]), end: secs(m[1]), text: m[2], source: 'frames' });
  }
  return chunks.map((c) => ({ ...c, text: c.text.trim() })).filter((c) => c.text);
}

const [cmd, dir, query = '', k = '5'] = process.argv.slice(2);
if (!cmd || !dir || !['index', 'search'].includes(cmd)) { console.error('usage: rag.mjs index <dir> | search <dir> "<query>" [k]'); process.exit(2); }

if (cmd === 'index') {
  const chunks = build(dir);
  if (!chunks.length) { console.error(`no transcript.srt/.vtt/.json or frames.md found in ${dir}`); process.exit(1); }
  writeFileSync(join(dir, 'index.json'), JSON.stringify(chunks));
  console.log(`indexed ${chunks.length} chunks → ${join(dir, 'index.json')}`);
} else {
  const file = join(dir, 'index.json');
  if (!existsSync(file)) { console.error('no index.json: run index first'); process.exit(1); }
  const chunks = JSON.parse(readFileSync(file, 'utf8'));
  const docs = chunks.map((c) => words(c.text));
  const avg = docs.reduce((a, d) => a + d.length, 0) / docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const q = [...new Set(words(query))];
  const scored = docs.map((d, i) => {
    const tf = new Map(); for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    const score = q.reduce((s, w) => {
      const f = tf.get(w) ?? 0; if (!f) return s;
      const idf = Math.log(1 + (docs.length - df.get(w) + 0.5) / (df.get(w) + 0.5));
      return s + idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.length / avg));
    }, 0);
    return { i, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, Number(k) || 5);
  if (!scored.length) console.log('no matches: try other words or synonyms');
  for (const { i, score } of scored) { const c = chunks[i]; console.log(`[${stamp(c.start)}-${stamp(c.end)}] (${c.source}, ${score.toFixed(1)}) ${c.text}`); }
}
