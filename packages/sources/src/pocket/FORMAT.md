# Pocket recordings

The recorder keeps one folder per recording under `Recordings` in its app data folder. Its settings can move it.

| File | Holds |
| --- | --- |
| `transcript.json` | `durationMs`, `segments[]` of `startMs`, `endMs`, `speaker` (`Speaker 1`, ...) and `text`; also `words[]`, `createdAt`, `engine`, `model`, `language`, `version` |
| `meta.json` | optional: `name`, the title |
| `notes.md` | optional: the person's notes |
| `audio.mp3` | not read |

`transcript.partial.json` is a transcription in progress and is not read.

## The folder name

`YYYYMMDDHHMMSS`, or `PHYYMMDDHHMMSS` for a recording copied off the device. It is the **local** time recording began, so it is read in this machine's time zone. Known limit: the folder records no zone, so a recording made while travelling, or imported after moving, is shifted by the difference. `createdAt` is not used: it is when the transcript was made, and changes when a recording is transcribed again.

## What is yielded

A meeting whose id is the folder name, with one part per segment that has text, named by its position in the file, in time order. A segment that cannot be read fails alone; a blank one is counted as `skipped:blank-segment`. `notes.md` becomes a note linked to it, `<folder>:notes`, split at the body limit. The app passes the file's modification time.

A recording with no speech is still a meeting, so its notes have something to link to.

## Transcribed again

The whole recording is yielded every time, with parts named by position. When a new transcription has fewer segments, the database hides the parts that are no longer in it and does not delete them.
