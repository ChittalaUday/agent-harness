---
name: media-rag
description: Index transcripts and frame notes of long videos or audio files and search them (RAG) so you can answer questions with timestamps without rereading everything. Use for long recordings, many files, or repeated questions about the same media.
---

# Media RAG

Retrieval over media you already turned into text. No model download, no database: `scripts/rag.mjs` (plain Node, in `${skill dir}/scripts/`) builds a small BM25 index and searches it.

## Inputs (inside one folder, e.g. `media/<name>/`)
- `transcript.srt`, `.vtt` or whisper `transcript.json` (from the `audio-transcription` skill)
- `frames.md` (optional): your notes from looking at frames, one line each: `[mm:ss] what is on screen / text read`

## Commands (run with `node`; harness puts its own Node on PATH)
```
node SKILL_DIR/scripts/rag.mjs index  media/<name>          # writes media/<name>/index.json
node SKILL_DIR/scripts/rag.mjs search media/<name> "question words" 5
```
`search` prints the top chunks as `[mm:ss-mm:ss] text` with the source (transcript or frames). Chunks are ~45 s of speech, so quote the timestamps you answer from.

## How to use it
1. Index once per media folder (re-index after you add frame notes).
2. For a question, search with 2-3 differently worded queries (keywords, not the whole question); read the top hits.
3. If a hit points at a visual moment ("as you can see here"), extract that frame (`ffmpeg skill`) and look at it with `view_image`, then add a line to `frames.md`.
4. Answer with the timestamps; say when nothing relevant was found instead of guessing.

The search is keyword-based: it finds the words, not the meaning. Try synonyms before concluding something is absent.
