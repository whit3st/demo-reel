import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { mkdir, writeFile, readFile, unlink } from "fs/promises";
import { join, resolve as pathResolve } from "path";
import type { VideoFilter } from "./camera-filter.js";

export interface AudioConfig {
  narration?: string;
  narrationManifest?: string;
  narrationDelay?: number;
  background?: string;
  backgroundVolume?: number;
}

export interface NarrationPlacement {
  sceneIndex: number;
  narration: string;
  clipPath: string;
  startMs: number;
  endMs: number;
}

interface MixAudioConfig extends AudioConfig {
  narrationPlacements?: NarrationPlacement[];
}

/**
 * A cut applied to the recording as it is encoded.
 *
 * Playwright's webm carries very few keyframes — a 6.9s capture measured two,
 * at 0.0s and 5.12s — so a stream copy would snap the cut to whichever is
 * nearest and miss by seconds. Every trim therefore re-encodes: free when it
 * rides along with the audio mix, an extra pass when there is no audio.
 */
export interface VideoTrim {
  startMs: number;
  durationMs: number;
}

export interface MergeOptions {
  videoPath: string;
  outputPath: string;
  audio?: MixAudioConfig;
  trim?: VideoTrim;
  videoFilter?: VideoFilter;
}

export interface ReencodeOptions {
  trim?: VideoTrim;
  videoFilter?: VideoFilter;
}

/** ffmpeg takes seconds; keep it short rather than emitting 3.9000000000000004. */
const toSeconds = (ms: number): string => String(Number((ms / 1000).toFixed(3)));

/**
 * Unique name inside the shared temp directory. `Date.now()` alone collided
 * when two generations probed or converted audio in the same millisecond.
 */
export const tempName = (label: string, extension: string): string =>
  `${label}-${process.pid}-${randomUUID()}${extension}`;

/**
 * Re-encode a video on its own, for runs with no audio to mix, so a cut or a
 * video filter still applies instead of the file being copied through.
 */
export function buildReencodeArgs(
  inputPath: string,
  outputPath: string,
  { trim, videoFilter }: ReencodeOptions,
): string[] {
  // VP9 for webm, H.264 otherwise — matching the container the caller asked
  // for, since the output extension is what decides how the file is played.
  const isWebm = outputPath.toLowerCase().endsWith(".webm");

  return [
    "-y",
    ...(trim ? ["-ss", toSeconds(trim.startMs)] : []),
    "-i",
    inputPath,
    ...(trim ? ["-t", toSeconds(trim.durationMs)] : []),
    ...(videoFilter ? ["-vf", videoFilter.chain] : []),
    "-c:v",
    isWebm ? "libvpx-vp9" : "libx264",
    ...(isWebm ? ["-b:v", "0", "-crf", "31"] : ["-preset", "fast", "-crf", "23"]),
    "-an",
    outputPath,
  ];
}

export async function reencodeVideo(
  inputPath: string,
  outputPath: string,
  options: ReencodeOptions,
): Promise<void> {
  const ffmpegPath = await getFfmpegPath();
  await runFFmpeg(ffmpegPath, buildReencodeArgs(inputPath, outputPath, options));
}

export async function getFfmpegPath(): Promise<string> {
  try {
    const mod: unknown = await import("ffmpeg-static");
    const candidate =
      typeof mod === "string"
        ? mod
        : typeof mod === "object" && mod !== null
          ? (mod as { default?: unknown }).default
          : undefined;
    if (candidate && typeof candidate === "string") {
      const { accessSync } = await import("fs");
      accessSync(candidate);
      return candidate;
    }
  } catch (error) {
    /* ffmpeg-static unavailable or invalid path; fall back to system ffmpeg */
    console.warn(
      `Warning: ffmpeg-static unavailable or invalid; falling back to system ffmpeg: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return "ffmpeg";
}

export function runFFmpeg(ffmpegPath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args);
    let stderr = "";
    proc.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-200)}`));
        return;
      }
      resolve();
    });
    proc.on("error", reject);
  });
}

function readMediaReport(ffmpegPath: string, filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ["-hide_banner", "-i", filePath]);
    let report = "";
    proc.stderr.on("data", (data: Buffer) => {
      report += data.toString();
    });
    proc.on("close", () => resolve(report));
    proc.on("error", reject);
  });
}

const DURATION_PATTERN = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/;

/**
 * Duration of a media file on disk, in milliseconds.
 *
 * Needed because a recorded video's real duration does not equal the sum of the
 * step durations that produced it — the browser records on wall-clock time and
 * runs longer under load — so anything aligning to the recording has to measure
 * it rather than trust the step clock.
 */
export async function measureMediaDurationMs(filePath: string): Promise<number> {
  const report = await readMediaReport(await getFfmpegPath(), filePath);
  const match = DURATION_PATTERN.exec(report);
  if (!match) {
    const reason = report.includes("Duration: N/A")
      ? "the container records no duration"
      : report.trim().split("\n").at(-1) || "ffmpeg printed nothing";
    throw new Error(`Could not read the duration of ${filePath}: ${reason}`);
  }
  const [, hours, minutes, seconds] = match;
  return Math.round((Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000);
}

export async function measureAudioDuration(audioBuffer: Buffer): Promise<number> {
  const tempDir = join(process.cwd(), ".demo-reel-cache", "temp");
  await mkdir(tempDir, { recursive: true });
  const tempPath = join(tempDir, tempName("probe", ".mp3"));
  await writeFile(tempPath, audioBuffer);

  try {
    return await measureMediaDurationMs(tempPath);
  } finally {
    await unlink(tempPath).catch((error: unknown) => {
      console.warn(
        `Warning: failed to remove temp file ${tempPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
}

export async function wavToMp3(wavBuffer: Buffer): Promise<Buffer> {
  const ffmpegPath = await getFfmpegPath();
  const tempDir = join(process.cwd(), ".demo-reel-cache", "temp");
  await mkdir(tempDir, { recursive: true });

  const baseName = tempName("convert", "");
  const wavPath = join(tempDir, `${baseName}.wav`);
  const mp3Path = join(tempDir, `${baseName}.mp3`);

  await writeFile(wavPath, wavBuffer);
  await runFFmpeg(ffmpegPath, [
    "-i",
    wavPath,
    "-codec:a",
    "libmp3lame",
    "-q:a",
    "2",
    "-y",
    mp3Path,
  ]);

  const mp3Buffer = await readFile(mp3Path);
  await unlink(wavPath).catch((error: unknown) => {
    console.warn(
      `Warning: failed to remove temp file ${wavPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  await unlink(mp3Path).catch((error: unknown) => {
    console.warn(
      `Warning: failed to remove temp file ${mp3Path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  return mp3Buffer;
}

export async function generateSilence(
  ffmpegPath: string,
  outputPath: string,
  durationMs: number,
): Promise<void> {
  await runFFmpeg(ffmpegPath, [
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=44100:cl=mono",
    "-t",
    (durationMs / 1000).toString(),
    "-q:a",
    "9",
    "-y",
    outputPath,
  ]);
}

export async function concatenateAudio(
  segments: { audio: Buffer; gapAfterMs: number }[],
): Promise<Buffer> {
  const ffmpegPath = await getFfmpegPath();
  const tempDir = join(process.cwd(), ".demo-reel-cache", "temp");
  await mkdir(tempDir, { recursive: true });

  const inputFiles: string[] = [];
  const filterParts: string[] = [];
  let inputIndex = 0;
  const runId = randomUUID();

  for (let i = 0; i < segments.length; i++) {
    const segPath = join(tempDir, `seg-${runId}-${i}.mp3`);
    await writeFile(segPath, segments[i].audio);
    inputFiles.push(segPath);
    filterParts.push(`[${inputIndex}:a]`);
    inputIndex++;

    if (segments[i].gapAfterMs > 0) {
      const silencePath = join(tempDir, `silence-${runId}-${i}.mp3`);
      await generateSilence(ffmpegPath, silencePath, segments[i].gapAfterMs);
      inputFiles.push(silencePath);
      filterParts.push(`[${inputIndex}:a]`);
      inputIndex++;
    }
  }

  const outputPath = join(tempDir, `concatenated-${runId}.mp3`);
  const args: string[] = [];
  for (const file of inputFiles) args.push("-i", file);
  const concatFilter = `${filterParts.join("")}concat=n=${filterParts.length}:v=0:a=1[out]`;
  args.push("-filter_complex", concatFilter, "-map", "[out]", "-y", outputPath);

  await runFFmpeg(ffmpegPath, args);
  const result = await readFile(outputPath);

  for (const file of inputFiles)
    await unlink(file).catch((error: unknown) => {
      console.warn(
        `Warning: failed to remove temp file ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  await unlink(outputPath).catch((error: unknown) => {
    console.warn(
      `Warning: failed to remove temp file ${outputPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  return result;
}

export async function mergeAudioVideo(options: MergeOptions): Promise<string> {
  const { videoPath, outputPath, audio = {}, trim, videoFilter } = options;
  const hasAudio = Boolean(
    audio.narration || audio.background || audio.narrationPlacements?.length,
  );

  if (!hasAudio && !videoFilter) {
    return videoPath;
  }

  const ffmpegPath = await getFfmpegPath();

  if (!ffmpegPath) {
    throw new Error("FFmpeg binary not found. Please ensure ffmpeg-static is installed correctly.");
  }

  const mp4OutputPath = outputPath.replace(/\.webm$/i, ".mp4");

  const args = buildFfmpegArgs(videoPath, mp4OutputPath, audio, trim, videoFilter);

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";

    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    child.on("close", (code: number | null) => {
      if (code === 0) {
        resolve(mp4OutputPath);
      } else {
        reject(new Error(`FFmpeg failed with code ${code}: ${stderr}`));
      }
    });

    child.on("error", (err: Error) => {
      reject(new Error(`Failed to start FFmpeg: ${err.message}`));
    });
  });
}

interface AudioGraph {
  filter: string;
  output: string;
}

interface AudioMix {
  inputs: string[];
  graph?: AudioGraph;
}

function placementMix(audio: MixAudioConfig, placements: NarrationPlacement[]): AudioMix {
  const inputs = placements.map((placement) => placement.clipPath);
  if (audio.background) inputs.push(audio.background);

  const narrationFilters = placements.map(
    (placement, index) =>
      `[${index + 1}:a]adelay=${placement.startMs}|${placement.startMs},volume=1[n${index}]`,
  );
  const narrationInputs = placements.map((_, index) => `[n${index}]`).join("");
  const narrationMix =
    placements.length === 1
      ? `${narrationInputs}anull[narr]`
      : `${narrationInputs}amix=inputs=${placements.length}:duration=longest:dropout_transition=0:normalize=0[narr]`;

  if (audio.background) {
    const backgroundInputIndex = placements.length + 1;
    const bgVolume = audio.backgroundVolume ?? 0.3;
    return {
      inputs,
      graph: {
        filter: `${narrationFilters.join(";")};${narrationMix};[${backgroundInputIndex}:a]volume=${bgVolume}[bg];[narr][bg]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[out]`,
        output: "[out]",
      },
    };
  }
  return {
    inputs,
    graph: { filter: `${narrationFilters.join(";")};${narrationMix}`, output: "[narr]" },
  };
}

function trackMix(audio: AudioConfig): AudioMix {
  const inputs = [audio.narration, audio.background].filter(
    (input): input is string => input !== undefined,
  );
  const narrationDelay = audio.narrationDelay ?? 0;
  const bgVolume = audio.backgroundVolume ?? 0.3;

  if (audio.narration && audio.background) {
    const narration =
      narrationDelay > 0
        ? `[1:a]adelay=${narrationDelay}|${narrationDelay}[delayed];[delayed]volume=1[narr]`
        : `[1:a]volume=1[narr]`;
    return {
      inputs,
      graph: {
        filter: `${narration};[2:a]volume=${bgVolume}[bg];[narr][bg]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[out]`,
        output: "[out]",
      },
    };
  }
  if (audio.background) {
    return { inputs, graph: { filter: `[1:a]volume=${bgVolume}[aout]`, output: "[aout]" } };
  }
  if (audio.narration && narrationDelay > 0) {
    return {
      inputs,
      graph: { filter: `[1:a]adelay=${narrationDelay}|${narrationDelay}[aout]`, output: "[aout]" },
    };
  }
  return { inputs };
}

export function buildFfmpegArgs(
  videoPath: string,
  outputPath: string,
  audio: MixAudioConfig,
  trim?: VideoTrim,
  videoFilter?: VideoFilter,
): string[] {
  const placements = audio.narrationPlacements ?? [];
  const mix = placements.length > 0 ? placementMix(audio, placements) : trackMix(audio);

  // `-ss` goes before `-i` so the decoder seeks rather than decoding and
  // discarding everything up to the cut. `-t` must follow every input: ffmpeg
  // binds an option to the next file named, so only there does it bound the
  // output. Narration is already placed relative to the trimmed start.
  const args: string[] = [
    "-y",
    ...(trim ? ["-ss", toSeconds(trim.startMs)] : []),
    "-i",
    videoPath,
    ...mix.inputs.flatMap((input) => ["-i", input]),
  ];

  if (mix.graph) {
    const videoGraph = videoFilter ? `[0:v]${videoFilter.chain}[v];` : "";
    args.push(
      "-filter_complex",
      `${videoGraph}${mix.graph.filter}`,
      "-map",
      videoFilter ? "[v]" : "0:v",
      "-map",
      mix.graph.output,
    );
  } else if (videoFilter) {
    args.push("-vf", videoFilter.chain);
  }

  args.push(
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "23",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    ...(trim ? ["-t", toSeconds(trim.durationMs)] : []),
    outputPath,
  );

  return args;
}

export function resolveAudioPaths(
  audio: AudioConfig | undefined,
  configDir: string,
): AudioConfig | undefined {
  if (!audio) return undefined;

  const resolved: AudioConfig = {
    backgroundVolume: audio.backgroundVolume ?? 0.3,
  };

  if (audio.narration) {
    resolved.narration = pathResolve(configDir, audio.narration);
  }
  if (audio.narrationManifest) {
    resolved.narrationManifest = pathResolve(configDir, audio.narrationManifest);
  }
  if (audio.narrationDelay !== undefined) {
    resolved.narrationDelay = audio.narrationDelay;
  }
  if (audio.background) {
    resolved.background = pathResolve(configDir, audio.background);
  }

  return resolved;
}
