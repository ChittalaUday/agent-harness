---
name: ffmpeg
description: Inspect, convert, trim, extract frames or audio from video and audio files with ffmpeg/ffprobe. Use for any request about a video or audio file (mp4, mov, mkv, webm, mp3, wav, m4a), screen recordings, or turning media into frames, thumbnails, GIFs or transcripts input.
---

# ffmpeg

## 0. Is it installed? Ask before installing
Run `command -v ffmpeg ffprobe` (Windows: `where ffmpeg`). If both exist, go to step 1.

If missing, do NOT install silently. Tell the user in your reply: what is missing, why you need it, the size (~80 MB), and the exact command; then stop and wait for a yes.
- macOS: `brew install ffmpeg` (harness asks the user to approve it).
- Linux: `sudo` is blocked for you. Give the user `sudo apt install ffmpeg` (or `dnf install ffmpeg`) to run themselves, then continue after they say it is done. Without sudo, with their yes, download a static build into `~/.cache/harness/bin/` (https://johnvansickle.com/ffmpeg/) and call it by full path.
- Windows: `winget install Gyan.FFmpeg` (asks the user).
Never run an installer, download a binary or use `pip`/`npm -g` for this without that yes.

## 1. Look before you act
`ffprobe -v error -show_entries format=duration,size:stream=index,codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels -of json "FILE"`
Check the duration first: long media (over ~10 min) must be sampled, not processed whole.

## 2. Recipes (write outputs inside the workspace or /tmp, never next to the user's original)
- Audio for transcription (16 kHz mono wav): `ffmpeg -y -i IN -vn -ac 1 -ar 16000 out.wav`
- One frame every N seconds: `ffmpeg -y -i IN -vf "fps=1/N,scale=768:-2" frames/f_%04d.jpg`
- Frames at scene changes: `ffmpeg -y -i IN -vf "select='gt(scene,0.3)',scale=768:-2,showinfo" -vsync vfr frames/s_%04d.jpg` (timestamps are in the `pts_time` values of the showinfo log, which goes to stderr)
- One frame at a time: `ffmpeg -y -ss 00:01:23.5 -i IN -frames:v 1 -vf scale=1024:-2 frame.jpg` (put -ss before -i: fast)
- Contact sheet of many frames in one image: `ffmpeg -y -i IN -vf "fps=1/10,scale=320:-2,tile=4x3" sheet.jpg`
- Trim without re-encoding: `ffmpeg -y -ss START -to END -i IN -c copy out.mp4`
- Convert: `ffmpeg -y -i IN -c:v libx264 -crf 23 -c:a aac out.mp4`; to mp3: `-vn -b:a 192k out.mp3`
- Short GIF: `ffmpeg -y -ss S -t 5 -i IN -vf "fps=12,scale=480:-1" out.gif`
- Speed up / silence detect: `-af silencedetect=noise=-30dB:d=0.5` (the log lists silence start/end)

## 3. Rules
- Always quote paths; always pass `-y` and `-hide_banner -loglevel error` to keep output small (omit loglevel when you need the showinfo/silencedetect log).
- Do not read huge ffmpeg output into context: redirect it to a file and grep it.
- To LOOK at frames use the `view_image` tool (max 4 per call). To understand a whole video follow the `video-understanding` skill; for speech use `audio-transcription`.
