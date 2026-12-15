import { spawn, type ChildProcess } from "child_process";
import { randomUUID } from "crypto";
import { mkdir, readFile, unlink } from "fs/promises";
import { existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { homedir } from "os";
import type { TTSProvider } from "./types.js";
import { measureAudioDuration, runFFmpeg, getFfmpegPath } from "../ffmpeg/utils.js";

const DEFAULT_VENV_PYTHON = join(
  homedir(),
  ".local",
  "share",
  "demo-reel-tts",
  "venv",
  "bin",
  "python",
);

interface PendingRequest {
  resolve: (path: string) => void;
  reject: (error: Error) => void;
}

/** One JSON line from the Python worker. */
interface WorkerMessage {
  ready?: boolean;
  id?: string;
  ok?: boolean;
  path?: string;
  error?: string;
}

interface Worker {
  proc: ChildProcess;
  ready: Promise<void>;
  pending: Map<string, PendingRequest>;
}

type ChatterboxModel = "turbo" | "multilingual";

const workers = new Map<ChatterboxModel, Worker>();
let requestCounter = 0;

function resolvePython(): string {
  const explicit = process.env.DEMO_REEL_CHATTERBOX_PYTHON;
  if (explicit) return explicit;
  if (existsSync(DEFAULT_VENV_PYTHON)) return DEFAULT_VENV_PYTHON;
  return "python3";
}

function resolveWorkerScript(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "chatterbox_worker.py"),
    join(here, "..", "..", "src", "voice", "chatterbox_worker.py"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`chatterbox_worker.py not found. Looked in: ${candidates.join(", ")}`);
}

function startWorker(model: ChatterboxModel): Worker {
  const python = resolvePython();
  const script = resolveWorkerScript();
  const proc = spawn(python, [script], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, CHATTERBOX_MODEL: model },
  });

  const pending = new Map<string, PendingRequest>();
  let stderr = "";
  let buffer = "";

  proc.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });

  const ready = new Promise<void>((resolve, reject) => {
    const failAll = (error: Error) => {
      reject(error);
      for (const [, request] of pending) request.reject(error);
      pending.clear();
      workers.delete(model);
    };

    proc.on("error", (error) => {
      failAll(
        new Error(`Failed to start Chatterbox ${model} worker via "${python}": ${error.message}`),
      );
    });

    // Any exit ends every in-flight request. Failing only on a non-zero code
    // left callers awaiting a reply that could no longer arrive when the worker
    // shut itself down cleanly mid-request, hanging the CLI indefinitely.
    proc.on("close", (code) => {
      failAll(
        new Error(`Chatterbox ${model} worker exited with code ${code}.\n${stderr.slice(-1500)}`),
      );
    });

    proc.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line) continue;

        let message: WorkerMessage;
        try {
          message = JSON.parse(line) as WorkerMessage;
        } catch {
          continue;
        }

        if (message.ready) {
          resolve();
          continue;
        }

        // The worker replies without an id when it could not even parse the
        // request. Such a frame names no request to settle, so treat it as a
        // failure of everything in flight rather than dropping it and leaving
        // the caller waiting for a reply that will never come.
        if (!message.id) {
          if (message.ok === false) {
            const error = new Error(`Chatterbox generation failed: ${message.error}`);
            for (const [, request] of pending) request.reject(error);
            pending.clear();
          }
          continue;
        }

        const request = pending.get(message.id);
        if (!request) continue;
        pending.delete(message.id);
        if (message.ok && typeof message.path === "string") {
          request.resolve(message.path);
        } else {
          request.reject(
            new Error(
              `Chatterbox generation failed: ${message.error ?? "worker returned no path"}`,
            ),
          );
        }
      }
    });
  });

  return { proc, ready, pending };
}

async function ensureWorker(model: ChatterboxModel): Promise<Worker> {
  let worker = workers.get(model);
  if (!worker) {
    worker = startWorker(model);
    workers.set(model, worker);
    process.once("exit", () => shutdownChatterbox());
  }
  await worker.ready;
  return worker;
}

export function shutdownChatterbox(): void {
  for (const [model, worker] of workers) {
    // A worker stopped mid-request must reject in-flight callers; killing the
    // process left their promises pending forever.
    const error = new Error(`Chatterbox ${model} worker shut down`);
    for (const [, request] of worker.pending) request.reject(error);
    worker.pending.clear();

    try {
      worker.proc.stdin?.write(`${JSON.stringify({ cmd: "shutdown" })}\n`);
      worker.proc.kill();
    } catch (error) {
      /* best-effort shutdown; worker may already have exited (closed stdin/dead pid) */
      console.warn(
        `Warning: failed to shut down Chatterbox ${model} worker: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    workers.delete(model);
  }
}

interface SynthesizeOptions {
  text: string;
  outPath: string;
  audioPromptPath?: string;
  languageId?: string;
}

function synthesize(w: Worker, options: SynthesizeOptions) {
  const id = String(++requestCounter);
  return new Promise<string>((resolve, reject) => {
    w.pending.set(id, { resolve, reject });
    w.proc.stdin?.write(
      `${JSON.stringify({
        id,
        text: options.text,
        out: options.outPath,
        audio_prompt_path: options.audioPromptPath ?? null,
        language_id: options.languageId ?? null,
      })}\n`,
    );
  });
}

async function encodeMp3(wavPath: string, speed: number): Promise<Buffer> {
  const ffmpegPath = await getFfmpegPath();
  const mp3Path = wavPath.replace(/\.wav$/, ".mp3");

  const args = ["-i", wavPath];
  // Chatterbox has no pace control, so speed is applied here. atempo accepts
  // 0.5-2.0 in a single pass, which matches the schema's allowed range.
  if (speed !== 1.0) args.push("-filter:a", `atempo=${speed}`);
  args.push("-codec:a", "libmp3lame", "-q:a", "2", "-y", mp3Path);

  await runFFmpeg(ffmpegPath, args);
  const mp3 = await readFile(mp3Path);
  await unlink(mp3Path).catch((error: unknown) => {
    console.warn(
      `Warning: failed to remove temp file ${mp3Path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  return mp3;
}

function createChatterboxProvider(name: string, model: ChatterboxModel): TTSProvider {
  return {
    name,
    generate: async (text, options) => {
      const w = await ensureWorker(model);

      const tempDir = join(process.cwd(), ".demo-reel-cache", "temp");
      await mkdir(tempDir, { recursive: true });
      const wavPath = join(tempDir, `${name}-${process.pid}-${randomUUID()}.wav`);

      await synthesize(w, {
        text,
        outPath: wavPath,
        audioPromptPath: "voicePath" in options ? options.voicePath : undefined,
        languageId: "language" in options ? options.language : undefined,
      });

      const audio = await encodeMp3(wavPath, options.speed);
      await unlink(wavPath).catch((error: unknown) => {
        console.warn(
          `Warning: failed to remove temp file ${wavPath}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      const durationMs = await measureAudioDuration(audio);

      return { audio, durationMs };
    },
  };
}

export const chatterboxProvider = createChatterboxProvider("chatterbox", "turbo");

export const chatterboxMultilingualProvider = createChatterboxProvider(
  "chatterbox-multilingual",
  "multilingual",
);
