import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeChildProcess } from "./helpers/fake-child-process.js";
import { resolveVoiceConfig } from "../src/voice-config.js";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock("child_process", () => ({ spawn: spawnMock }));

vi.mock("../src/ffmpeg/utils.js", () => ({
  runFFmpeg: vi.fn().mockResolvedValue(undefined),
  getFfmpegPath: vi.fn().mockResolvedValue("/usr/bin/ffmpeg"),
  measureAudioDuration: vi.fn().mockResolvedValue(1234),
}));

vi.mock("fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue(Buffer.from("mp3-bytes")),
  unlink: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("fs", () => ({ existsSync: vi.fn().mockReturnValue(true) }));

describe("qwen provider", () => {
  let children: FakeChildProcess[];
  const originalMaxListeners = process.getMaxListeners();
  beforeAll(() => process.setMaxListeners(50));
  afterAll(() => process.setMaxListeners(originalMaxListeners));

  const loadProvider = async () => {
    vi.resetModules();
    const { qwenProvider } = await import("../src/voice/qwen.js");
    return qwenProvider;
  };

  const speak = async (
    provider: Awaited<ReturnType<typeof loadProvider>>,
    text: string,
    voice: Parameters<typeof resolveVoiceConfig>[0],
  ) => {
    const promise = provider.generate(text, resolveVoiceConfig({ provider: "qwen", ...voice }));
    const child = children.at(-1);
    if (!child) throw new Error("No worker was started");
    const before = child.requests.length;
    child.emitMessage({ ready: true });
    await vi.waitFor(() => expect(child.requests.length).toBeGreaterThan(before));
    const request = child.requests[before];
    child.emitMessage({ id: request.id, ok: true, path: request.out });
    await expect(promise).resolves.toMatchObject({ durationMs: 1234 });
    return request;
  };

  beforeEach(() => {
    children = [];
    spawnMock.mockReset().mockImplementation(() => {
      const child = new FakeChildProcess();
      children.push(child);
      return child;
    });
  });

  afterEach(async () => {
    const { shutdownPythonWorkers } = await import("../src/voice/python-worker.js");
    shutdownPythonWorkers();
  });

  it("speaks with a built-in voice and its direction", async () => {
    const provider = await loadProvider();
    const request = await speak(provider, "Hello", {
      voice: "Aiden",
      language: "German",
      instruct: "Warm and upbeat",
    });

    expect(request).toMatchObject({
      text: "Hello",
      speaker: "Aiden",
      language: "German",
      instruct: "Warm and upbeat",
      reference_audio: null,
      reference_text: null,
    });
    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      [expect.stringMatching(/qwen_worker\.py$/)],
      expect.objectContaining({ env: expect.objectContaining({ QWEN_TTS_MODEL: "custom-voice" }) }),
    );
  });

  it("clones a voice from a reference clip with the base model", async () => {
    const provider = await loadProvider();
    const request = await speak(provider, "Hello", {
      voicePath: "/voices/me.wav",
      referenceText: "What the clip says",
    });

    expect(request).toMatchObject({
      speaker: null,
      language: "English",
      instruct: null,
      reference_audio: "/voices/me.wav",
      reference_text: "What the clip says",
    });
    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({ env: expect.objectContaining({ QWEN_TTS_MODEL: "base" }) }),
    );
  });

  it("loads the model once for several lines", async () => {
    const provider = await loadProvider();
    await speak(provider, "One", {});
    await speak(provider, "Two", {});

    expect(spawnMock).toHaveBeenCalledOnce();
  });

  it("uses its own Python environment, separate from Chatterbox", async () => {
    const provider = await loadProvider();
    await speak(provider, "Hello", {});

    expect(spawnMock.mock.calls[0][0]).toMatch(/demo-reel-qwen\/venv\/bin\/python$/);
  });

  it("reports the worker's own error", async () => {
    const provider = await loadProvider();
    const promise = provider.generate("Hello", resolveVoiceConfig({ provider: "qwen" }));
    children[0].emitStderr("ModuleNotFoundError: No module named 'qwen_tts'");
    children[0].emitClose(1);

    await expect(promise).rejects.toThrow(/Qwen custom-voice worker exited[\s\S]*qwen_tts/);
  });
});
