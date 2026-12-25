import { beforeEach, describe, expect, it, vi } from "vitest";

const { shutdownMock } = vi.hoisted(() => ({ shutdownMock: vi.fn() }));

vi.mock("../src/voice/python-worker.js", () => ({
  connectPythonWorker: vi.fn(),
  shutdownPythonWorkers: shutdownMock,
}));
vi.mock("../src/voice/cache.js", () => ({
  cacheKey: vi.fn(() => "key"),
  getCached: vi.fn().mockResolvedValue(null),
  setCache: vi.fn().mockResolvedValue(undefined),
}));

import { generateVoiceSegments, registerTTSProvider } from "../src/script/tts.js";
import { resolveVoiceConfig } from "../src/voice-config.js";

const generate = vi.fn();
const script = {
  title: "Test",
  description: "Test demo",
  url: "https://example.com",
  scenes: [
    { narration: "One", steps: [], stepIndex: 0 },
    { narration: "Two", steps: [], stepIndex: 1 },
  ],
};

// A voice worker keeps a multi-GB model in memory and holds the event loop
// open, so it must go before recording starts and before any CLI can exit.
describe("voice worker release", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerTTSProvider({ name: "chatterbox", generate });
  });

  it("releases the model once, after the last line", async () => {
    generate.mockImplementation(async () => {
      expect(shutdownMock).not.toHaveBeenCalled();
      return { audio: Buffer.from("audio"), durationMs: 1000 };
    });

    await generateVoiceSegments(script, resolveVoiceConfig({ provider: "chatterbox" }));

    expect(generate).toHaveBeenCalledTimes(2);
    expect(shutdownMock).toHaveBeenCalledOnce();
  });

  it("releases the model when a line fails", async () => {
    generate.mockRejectedValue(new Error("TTS engine failure"));

    await expect(
      generateVoiceSegments(script, resolveVoiceConfig({ provider: "chatterbox" })),
    ).rejects.toThrow("TTS engine failure");
    expect(shutdownMock).toHaveBeenCalledOnce();
  });
});
