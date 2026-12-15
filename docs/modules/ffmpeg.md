# FFmpeg Module

## Purpose

Single, shared FFmpeg wrapper for all audio/video processing. Replaces two duplicate implementations:

- `src/audio-processor.ts` — `getFfmpegPath()`, `mergeAudioVideo()`, `buildFfmpegArgs()`
- `src/script/tts.ts` — `getFFmpegPath()`, `getFFprobePath()`, `runFFmpeg()`, `runFfprobe()`

## Location

`src/ffmpeg/`

## Files

### `utils.ts`

All audio/video FFmpeg functionality: binary resolution, execution, merge, re-encode, probing.

### `camera-filter.ts`

Builds the video-camera crop filter from planned `CameraFrame`s (see `docs/modules/runner.md`).

## API

### Binary Resolution

```ts
export async function getFfmpegPath(): Promise<string | null>;
export async function isFfmpegAvailable(): Promise<boolean>;
```

**Resolution strategy:**

1. Try `ffmpeg-static` npm package (self-contained binary)
2. Verify the binary actually exists on disk
3. Fall back to system `ffmpeg` on PATH

Only `ffmpeg` is needed; `ffprobe` is never used, because `ffmpeg-static` does not ship it.

### Execution

```ts
export function runFFmpeg(args: string[], options?: RunOptions): Promise<void>;

interface RunOptions {
  timeoutMs?: number;
  cwd?: string;
}
```

Runs FFmpeg as a child process. Returns a promise that resolves on success or rejects with stderr on failure.

### Duration

```ts
export async function measureMediaDurationMs(filePath: string): Promise<number>;
export async function measureAudioDuration(audioBuffer: Buffer): Promise<number>;
```

Reads the `Duration:` line `ffmpeg -i` prints for the input. Rejects when there is
none, for example when the file is not media or its container records no duration.

### Audio/Video Merge

```ts
export async function mergeAudioVideo(options: MergeOptions): Promise<string>;

interface MergeOptions {
  videoPath: string;
  outputPath: string;
  audio?: AudioConfig & { narrationPlacements?: NarrationPlacement[] };
  trim?: VideoTrim;
  videoFilter?: VideoFilter;
}
```

**What it does:**

1. If no audio and no `videoFilter` → return the input path (no re-encode)
2. If `narrationPlacements` → use adelay + amix filters for per-scene placement
3. If single narration file → simple adelay filter
4. If background music → volume filter + amix
5. Re-encodes to H.264 + AAC for MP4 compatibility (WebM doesn't support AAC)

**Key FFmpeg arguments:**

```
-y -i video.webm -i narration.mp3 [-i background.mp3]
-filter_complex "[1:a]adelay=300|300,volume=1[narr];[narr]...[out]"
-map 0:v -map [out]
-c:v libx264 -preset fast -crf 23
-c:a aac -b:a 192k
-movflags +faststart
output.mp4
```

### Audio Path Resolution

```ts
export function resolveAudioPaths(audio: AudioConfig, configDir: string): AudioConfig;
```

Resolves relative audio paths against the config file directory.

### Build FFmpeg Arguments

```ts
export function buildFfmpegArgs(
  videoPath: string,
  outputPath: string,
  audio: MixAudioConfig,
  trim?: VideoTrim,
  videoFilter?: VideoFilter,
): string[];
```

Pure function — builds the FFmpeg argument array without executing. Useful for testing and debugging. `MixAudioConfig` is `AudioConfig` plus optional `narrationPlacements`.

### Camera Filter

```ts
export interface VideoFilter {
  chain: string;
  scriptPath?: string;
}

export const buildCameraSendcmd = (frames: CameraFrame[], options: SendcmdOptions): string;
export const buildCameraFilter = (options: CameraFilterOptions): VideoFilter;
```

`buildCameraSendcmd()` emits a `sendcmd` script with one line per planned
frame whose framing changed (the first frame always gets a line), setting the
`scale@cam` size and `crop@cam` origin; a held camera costs no commands. `buildCameraFilter()`
returns the chain `sendcmd → scale@cam → crop@cam → scale=W:H:flags=lanczos`,
where `W:H` is the output viewport; with no script path (camera capture but no
zoom) it is only the Lanczos downscale from the scaled capture. The filter runs
inside the single final encode, never as an extra pass. Encoding with the
camera is roughly 6× slower (5.3 s vs 0.8 s for 10 s of 1440p capture).

### Trimming and Re-encoding

```ts
export interface VideoTrim {
  startMs: number;
  durationMs: number;
}

export interface ReencodeOptions {
  trim?: VideoTrim;
  videoFilter?: VideoFilter;
}

export async function reencodeVideo(
  inputPath: string,
  outputPath: string,
  options: ReencodeOptions,
): Promise<void>;
```

`video.span: "scenes"` cuts the recording down to the scenes. When there is
audio the cut and the `videoFilter` ride along with the mix — `-ss` before the
input so the decoder seeks, `-t` after it to bound the result — because that
pass already re-encodes. `reencodeVideo()` exists for runs with no audio,
where `mergeAudioVideo()` would otherwise return the input untouched and the
cut or camera would never be applied. `buildReencodeArgs()` builds its
arguments (VP9 for `.webm`, H.264 otherwise).

Trimming always re-encodes. Playwright's webm carries very few keyframes — a
6.9s capture measured two, at 0.0s and 5.12s — so a stream copy would snap the
cut to whichever is nearest and miss by seconds.

## Narration Placement

The key audio feature is **replay-mode** narration placement:

```ts
interface NarrationPlacement {
  sceneIndex: number;
  narration: string;
  clipPath: string; // Path to individual scene MP3
  startMs: number; // When to start this clip
  endMs: number; // When it ends
}
```

Instead of a single narration track, per-scene clips are placed at precise timestamps using FFmpeg's `adelay` filter:

```
[1:a]adelay=1500|1500,volume=1[n0]    // Scene 0 starts at 1500ms
[2:a]adelay=4200|4200,volume=1[n1]    // Scene 1 starts at 4200ms
[n0][n1]amix=inputs=2:duration=longest[narr]
```

This avoids re-encoding the entire narration track when only step timing changes.

## Overlap Detection

The module detects and warns about narration overlaps:

```ts
for (let i = 1; i < narrationPlacements.length; i++) {
  if (current.startMs < previous.endMs) {
    warnings.push(`Narration overlap: scene ${current.sceneIndex} ...`);
  }
}
```

Overlaps can happen when narration sync mode is `"off"` or when multiple fast scenes have long narrations.

## Duplicate Code Eliminated

| Function              | `audio-processor.ts`          | `script/tts.ts`         | `ffmpeg/utils.ts`       |
| --------------------- | ----------------------------- | ----------------------- | ----------------------- |
| `getFfmpegPath()`     | `async getFfmpegPath()`       | `async getFFmpegPath()` | `async getFfmpegPath()` |
| `runFFmpeg()`         | inline in `mergeAudioVideo()` | `runFFmpeg()`           | `runFFmpeg()`           |
| `mergeAudioVideo()`   | `mergeAudioVideo()`           | N/A                     | `mergeAudioVideo()`     |
| `buildFfmpegArgs()`   | `buildFfmpegArgs()`           | N/A                     | `buildFfmpegArgs()`     |
| `isFfmpegAvailable()` | `isFfmpegAvailable()`         | N/A                     | `isFfmpegAvailable()`   |
| `resolveAudioPaths()` | `resolveAudioPaths()`         | N/A                     | `resolveAudioPaths()`   |
