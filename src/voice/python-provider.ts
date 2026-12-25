import { randomUUID } from "crypto";
import { mkdir, readFile, unlink } from "fs/promises";
import { join } from "path";
import type { VoiceConfig } from "../voice-config.js";
import { getFfmpegPath, measureAudioDuration, runFFmpeg } from "../ffmpeg/utils.js";
import { connectPythonWorker, type PythonWorkerSpec } from "./python-worker.js";
import type { TTSProvider } from "./types.js";

interface PythonProviderDefinition {
  name: string;
  worker: (options: VoiceConfig) => PythonWorkerSpec;
  request: (options: VoiceConfig) => Record<string, string | null>;
}

async function removeTempFile(path: string): Promise<void> {
  await unlink(path).catch((error: unknown) => {
    console.warn(
      `Warning: failed to remove temp file ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

async function encodeMp3(wavPath: string, speed: number): Promise<Buffer> {
  const ffmpegPath = await getFfmpegPath();
  const mp3Path = wavPath.replace(/\.wav$/, ".mp3");

  const args = ["-i", wavPath];
  // These engines have no pace control, so speed is applied here. atempo
  // accepts 0.5-2.0 in a single pass, which matches the schema's allowed range.
  if (speed !== 1.0) args.push("-filter:a", `atempo=${speed}`);
  args.push("-codec:a", "libmp3lame", "-q:a", "2", "-y", mp3Path);

  await runFFmpeg(ffmpegPath, args);
  const mp3 = await readFile(mp3Path);
  await removeTempFile(mp3Path);
  return mp3;
}

export function createPythonProvider({
  name,
  worker,
  request,
}: PythonProviderDefinition): TTSProvider {
  return {
    name,
    generate: async (text, options) => {
      const requestSpeech = await connectPythonWorker(worker(options));

      const tempDir = join(process.cwd(), ".demo-reel-cache", "temp");
      await mkdir(tempDir, { recursive: true });
      const wavPath = join(tempDir, `${name}-${process.pid}-${randomUUID()}.wav`);

      await requestSpeech({ text, out: wavPath, ...request(options) });

      const audio = await encodeMp3(wavPath, options.speed);
      await removeTempFile(wavPath);
      const durationMs = await measureAudioDuration(audio);

      return { audio, durationMs };
    },
  };
}
