import { createHash } from "crypto";
import { mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cacheKey, getCached, setCache } from "../src/voice/cache.js";
import { NARRATION_PROCESSING_VERSION } from "../src/narration-manifest.js";
import { resolveVoiceConfig } from "../src/voice-config.js";

const TEXT = "We enter the username and password, then click the Login button.";

function legacyKey(text: string, provider: string, voice: string, speed: number): string {
  return createHash("sha256")
    .update(`${NARRATION_PROCESSING_VERSION}|${text}|${provider}|${voice}|${speed}`)
    .digest("hex")
    .slice(0, 16);
}

describe("cacheKey", () => {
  it("keeps keys stable for providers without a language", () => {
    // Adding the language segment must not invalidate already-cached audio.
    for (const voice of [
      resolveVoiceConfig({ provider: "piper", voice: "en_US-amy-medium" }),
      resolveVoiceConfig({ provider: "chatterbox" }),
      resolveVoiceConfig({ provider: "openai", voice: "nova" }),
    ]) {
      const voiceName = "voice" in voice ? voice.voice : voice.voicePath;
      expect(cacheKey(TEXT, voice)).toBe(legacyKey(TEXT, voice.provider, voiceName, voice.speed));
    }
  });

  it("produces different keys per language for the multilingual provider", () => {
    const english = resolveVoiceConfig({ provider: "chatterbox-multilingual", language: "en" });
    const dutch = resolveVoiceConfig({ provider: "chatterbox-multilingual", language: "nl" });

    expect(cacheKey(TEXT, english)).not.toBe(cacheKey(TEXT, dutch));
  });

  it("separates qwen narrations by direction and by clip transcript", () => {
    const plain = resolveVoiceConfig({ provider: "qwen" });
    const directed = resolveVoiceConfig({ provider: "qwen", instruct: "Warm" });
    const clip = { provider: "qwen", voicePath: "/missing/me.wav" } as const;
    const cloned = resolveVoiceConfig(clip);
    const transcribed = resolveVoiceConfig({ ...clip, referenceText: "Hi" });
    const keys = [plain, directed, cloned, transcribed].map((voice) => cacheKey(TEXT, voice));

    expect(new Set(keys).size).toBe(4);
  });

  it("separates the two chatterbox checkpoints", () => {
    const turbo = resolveVoiceConfig({ provider: "chatterbox" });
    const multilingual = resolveVoiceConfig({ provider: "chatterbox-multilingual" });

    expect(cacheKey(TEXT, turbo)).not.toBe(cacheKey(TEXT, multilingual));
  });

  it("still varies by text and speed", () => {
    const voice = resolveVoiceConfig({ provider: "chatterbox-multilingual", language: "nl" });

    expect(cacheKey(TEXT, voice)).not.toBe(cacheKey("different text", voice));
    expect(cacheKey(TEXT, voice)).not.toBe(
      cacheKey(
        TEXT,
        resolveVoiceConfig({
          provider: "chatterbox-multilingual",
          language: "nl",
          speed: 1.25,
        }),
      ),
    );
  });

  it("returns the same key for identical inputs", () => {
    const voice = resolveVoiceConfig({ provider: "piper", voice: "en_US-amy-medium" });

    expect(cacheKey(TEXT, voice)).toBe(
      cacheKey(TEXT, resolveVoiceConfig({ provider: "piper", voice: "en_US-amy-medium" })),
    );
  });

  it("changes when the file at the same voicePath changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "demo-reel-voice-key-"));
    try {
      const path = join(dir, "reference.wav");
      const voice = () => resolveVoiceConfig({ provider: "chatterbox", voicePath: path });

      await writeFile(path, "first clip");
      const first = cacheKey(TEXT, voice());
      await writeFile(path, "second clip");

      expect(cacheKey(TEXT, voice())).not.toBe(first);
      await writeFile(path, "first clip");
      expect(cacheKey(TEXT, voice())).toBe(first);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("falls back to the path when the voicePath file cannot be read", () => {
    const missing = join(tmpdir(), `demo-reel-missing-voice-${process.pid}.wav`);
    const voice = resolveVoiceConfig({ provider: "chatterbox", voicePath: missing });

    expect(() => cacheKey(TEXT, voice)).not.toThrow();
    expect(cacheKey(TEXT, voice)).toBe(
      cacheKey(TEXT, resolveVoiceConfig({ provider: "chatterbox", voicePath: missing })),
    );
  });
});

describe("setCache", () => {
  let dir: string;
  let originalCwd: string;

  beforeAll(async () => {
    originalCwd = process.cwd();
    dir = await mkdtemp(join(tmpdir(), "demo-reel-set-cache-"));
    process.chdir(dir);
  });

  afterAll(async () => {
    process.chdir(originalCwd);
    await rm(dir, { recursive: true, force: true });
  });

  it("round-trips audio and leaves no temp files behind", async () => {
    const audio = Buffer.from("atomic mp3 payload");

    await setCache("roundtrip", audio);

    await expect(getCached("roundtrip")).resolves.toEqual(audio);
    const files = await readdir(join(dir, ".demo-reel-cache", "voice"));
    expect(files.filter((file) => file.endsWith(".tmp.mp3"))).toEqual([]);
  });
});
