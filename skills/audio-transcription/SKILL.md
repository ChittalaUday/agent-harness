---
name: audio-transcription
description: Turn speech in an audio or video file into a timestamped transcript (speech to text) so you can read, search and summarize it. Use for recordings, meetings, podcasts, voice notes, or the sound of a video.
---

# Audio transcription

## 1. Get 16 kHz mono wav
Use the `ffmpeg` skill: `ffmpeg -y -i IN -vn -ac 1 -ar 16000 audio.wav`. Check the duration; for more than ~30 min transcribe in 10-minute pieces (`-ss`/`-t`) so a failure costs little.

## 2. Pick a transcriber, in this order
Check what exists first (`command -v whisper-cli whisper-cpp whisper faster-whisper mlx_whisper`), then:
1. **The model server itself**, if it serves speech (no install): `curl -s -m 600 "$LLM_URL/audio/transcriptions" -F "file=@audio.wav" -F "model=<whisper model id from $LLM_URL/models>" -F response_format=verbose_json`. Use `--form-string` for text values. If it answers 404/400, it does not; go on.
2. **A local tool already installed**:
   - whisper.cpp: `whisper-cli -m MODEL.bin -f audio.wav -osrt -of transcript` (also `-ojf` for JSON with timestamps)
   - openai-whisper: `whisper audio.wav --model base --output_format srt --output_dir .`
   - faster-whisper or mlx-whisper (Apple Silicon): follow `--help`.
3. **Nothing installed**: ASK FIRST. Tell the user the options, sizes and commands and wait for a yes:
   - macOS: `brew install whisper-cpp` (~50 MB) plus a model file, e.g. `ggml-base.en.bin` (~150 MB) or `ggml-small.bin` (~500 MB) from huggingface.co/ggerganov/whisper.cpp, saved in `~/.cache/harness/whisper/`.
   - Anywhere with Python: `python3 -m venv .venv && .venv/bin/pip install faster-whisper` (the model downloads on first use, 150 MB-3 GB).
   - Linux: `sudo` is blocked for you; the user runs any `apt`/`dnf` command themselves.
   Never install or download models silently, never use `sudo`.

## 3. Output
Keep the transcript as `transcript.srt` or `transcript.json` next to the audio, with timestamps. Read it in pieces (`read_file` with offset/limit). Report the model used and the language; if the audio is noisy or the language is not English say how sure you are, and do not invent words for unclear parts (write `[unclear]`).

## 4. Next
Summarize, answer questions, or index it for search with the `media-rag` skill. For video also use `video-understanding`.
