import { spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

/** A Python TTS worker: one process per `label`, reused for every line. */
export interface PythonWorkerSpec {
  engine: string;
  label: string;
  script: string;
  /** Directory under `~/.local/share` holding the engine's `venv`. */
  venvHome: string;
  /** Environment variable that overrides the interpreter. */
  pythonEnvVar: string;
  env: Record<string, string>;
}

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

const workers = new Map<string, Worker>();
let requestCounter = 0;

function resolvePython({ venvHome, pythonEnvVar }: PythonWorkerSpec): string {
  const explicit = process.env[pythonEnvVar];
  if (explicit) return explicit;
  const venvPython = join(homedir(), ".local", "share", venvHome, "venv", "bin", "python");
  return existsSync(venvPython) ? venvPython : "python3";
}

function resolveScript(script: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, script), join(here, "..", "..", "src", "voice", script)];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${script} not found. Looked in: ${candidates.join(", ")}`);
}

function startWorker(spec: PythonWorkerSpec): Worker {
  const { engine, label } = spec;
  const python = resolvePython(spec);
  const proc = spawn(python, [resolveScript(spec.script)], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...spec.env },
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
      workers.delete(label);
    };

    proc.on("error", (error) => {
      failAll(new Error(`Failed to start ${label} worker via "${python}": ${error.message}`));
    });

    // Any exit ends every in-flight request. Failing only on a non-zero code
    // left callers awaiting a reply that could no longer arrive when the worker
    // shut itself down cleanly mid-request, hanging the CLI indefinitely.
    proc.on("close", (code) => {
      failAll(new Error(`${label} worker exited with code ${code}.\n${stderr.slice(-1500)}`));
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
            const error = new Error(`${engine} generation failed: ${message.error}`);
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
            new Error(`${engine} generation failed: ${message.error ?? "worker returned no path"}`),
          );
        }
      }
    });
  });

  return { proc, ready, pending };
}

async function ensureWorker(spec: PythonWorkerSpec): Promise<Worker> {
  let worker = workers.get(spec.label);
  if (!worker) {
    worker = startWorker(spec);
    workers.set(spec.label, worker);
    process.once("exit", () => shutdownPythonWorkers());
  }
  await worker.ready;
  return worker;
}

export type SpeechRequest = (payload: Record<string, string | null>) => Promise<string>;

export async function connectPythonWorker(spec: PythonWorkerSpec): Promise<SpeechRequest> {
  const worker = await ensureWorker(spec);
  return (payload) => {
    const id = String(++requestCounter);
    return new Promise<string>((resolve, reject) => {
      worker.pending.set(id, { resolve, reject });
      worker.proc.stdin?.write(`${JSON.stringify({ id, ...payload })}\n`);
    });
  };
}

export function shutdownPythonWorkers(): void {
  for (const [label, worker] of workers) {
    // A worker stopped mid-request must reject in-flight callers; killing the
    // process left their promises pending forever.
    const error = new Error(`${label} worker shut down`);
    for (const [, request] of worker.pending) request.reject(error);
    worker.pending.clear();

    try {
      worker.proc.stdin?.write(`${JSON.stringify({ cmd: "shutdown" })}\n`);
      worker.proc.kill();
    } catch (error) {
      /* best-effort shutdown; worker may already have exited (closed stdin/dead pid) */
      console.warn(
        `Warning: failed to shut down ${label} worker: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    workers.delete(label);
  }
}
