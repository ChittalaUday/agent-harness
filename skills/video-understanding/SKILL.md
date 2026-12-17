---
name: video-understanding
description: Understand what happens in a video or screen recording: summarize it, answer questions about it, find a moment, read on-screen text or what is said. Use when the user gives a video file or asks what a recording shows or says.
---

# Video understanding

You cannot watch video. You read it as (1) a transcript of the audio, (2) a handful of frames you look at, (3) timestamps tying them together. Do it in this order and keep every claim tied to a timestamp.

## Steps
1. **Check the tools** with the `ffmpeg` skill (step 0). Missing tools: ask the user before installing anything.
2. **Probe**: duration, resolution, whether there is an audio stream (`ffprobe`, see the `ffmpeg` skill). Work in a folder `media/<name>/` inside the workspace.
3. **Audio first**: if there is speech, extract 16 kHz mono wav and transcribe it with the `audio-transcription` skill (timestamps on). Read the transcript; it usually answers most questions.
4. **Pick frames**, not all of them. Budget: about 12 frames for a question about one scene, 24-40 to summarize a whole video, in contact sheets of 12 when it helps. Choose by:
   - scene changes (`select='gt(scene,0.3)'`) for edited video;
   - one frame every `duration/30` seconds for screen recordings or lectures;
   - the exact seconds a transcript line points to when the user asks about a moment.
   Save with the time in the name (`t0123_5.jpg`) or keep the ffmpeg showinfo times in a notes file.
5. **Look** with `view_image` (at most 4 images per call). After each batch write down, per frame: time, what is on screen, any readable text. Do not guess at details you cannot see; zoom by cropping/scaling the frame (`-vf crop=...`) and look again.
6. **Long videos or many questions**: build an index with the `media-rag` skill (transcript chunks + your frame notes) and search it instead of rereading everything.
7. **Answer** with timestamps (`[01:23]`), separating what was SAID (transcript) from what was SEEN (frames), and say what you did not check (e.g. "sampled 1 frame per 20 s").

## Limits to state honestly
You see sampled stills, not motion: fast actions, short flashes and small text can be missed. Music, tone and non-speech sounds are not understood unless a tool reports them.
