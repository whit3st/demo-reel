import { describe, expect, it } from "vitest";
import {
  DEFAULT_VOICE_CONFIG,
  getVoiceName,
  resolveVoiceConfig,
  voiceConfigSchema,
} from "../src/voice-config.js";

describe("voice-config", () => {
  it("parses default voice config", () => {
    expect(voiceConfigSchema.parse(undefined)).toEqual(DEFAULT_VOICE_CONFIG);
  });

  it("resolves default piper voice settings", () => {
    expect(resolveVoiceConfig()).toEqual(DEFAULT_VOICE_CONFIG);
  });

  it("resolves custom piper voice by name", () => {
    expect(
      resolveVoiceConfig({
        provider: "piper",
        voice: "en_US-amy-medium",
        speed: 1.5,
        pronunciation: { demo: "deh-moh" },
      }),
    ).toEqual({
      provider: "piper",
      voice: "en_US-amy-medium",
      speed: 1.5,
      pronunciation: { demo: "deh-moh" },
    });
  });

  it("resolves piper with custom voice path when voice looks like a path", () => {
    // When voice looks like a path (starts with / or contains .onnx), use voicePath
    expect(
      resolveVoiceConfig({
        provider: "piper",
        voice: "/models/custom.onnx",
        speed: 0.75,
      }),
    ).toEqual({
      provider: "piper",
      voicePath: "/models/custom.onnx",
      speed: 0.75,
    });

    // voicePath takes precedence over voice
    expect(
      resolveVoiceConfig({
        provider: "piper",
        voice: "en_US-amy-medium",
        voicePath: "./voices/custom.onnx",
      }),
    ).toEqual({
      provider: "piper",
      voicePath: "./voices/custom.onnx",
      speed: 1,
    });
  });

  it("resolves openai and elevenlabs defaults", () => {
    expect(resolveVoiceConfig({ provider: "openai" })).toEqual({
      provider: "openai",
      voice: "alloy",
      speed: 1,
    });

    expect(resolveVoiceConfig({ provider: "elevenlabs" })).toEqual({
      provider: "elevenlabs",
      voice: "21m00Tcm4TlvDq8ikWAM",
      speed: 1,
    });
  });

  it("resolves chatterbox default voice", () => {
    expect(resolveVoiceConfig({ provider: "chatterbox" })).toEqual({
      provider: "chatterbox",
      voice: "default",
      speed: 1,
    });
  });

  it("resolves chatterbox with a reference clip to clone", () => {
    expect(
      resolveVoiceConfig({
        provider: "chatterbox",
        voicePath: "./voices/brand.wav",
        speed: 1.25,
      }),
    ).toEqual({
      provider: "chatterbox",
      voicePath: "./voices/brand.wav",
      speed: 1.25,
    });
  });

  it("resolves qwen defaults", () => {
    expect(resolveVoiceConfig({ provider: "qwen" })).toEqual({
      provider: "qwen",
      voice: "Ryan",
      language: "English",
      speed: 1,
    });
  });

  it("resolves qwen with a reference clip and its transcript", () => {
    expect(
      resolveVoiceConfig({
        provider: "qwen",
        voicePath: "./voices/brand.wav",
        referenceText: "Welcome to the show",
        language: "French",
      }),
    ).toEqual({
      provider: "qwen",
      voicePath: "./voices/brand.wav",
      referenceText: "Welcome to the show",
      language: "French",
      speed: 1,
    });
  });

  it.each([
    ["an unknown voice", { voice: "Bryan" }],
    ["an unsupported language", { language: "Turkish" }],
    ["instruct with a cloned voice", { voicePath: "./me.wav", instruct: "Warm" }],
    ["referenceText without a clip", { voice: "Ryan", referenceText: "Hi" }],
  ])("rejects qwen with %s", (_, voice) => {
    expect(voiceConfigSchema.safeParse({ provider: "qwen", ...voice }).success).toBe(false);
    expect(() => resolveVoiceConfig({ provider: "qwen", ...voice })).toThrow();
  });

  it("resolves chatterbox-multilingual with a default language", () => {
    expect(resolveVoiceConfig({ provider: "chatterbox-multilingual" })).toEqual({
      provider: "chatterbox-multilingual",
      voice: "default",
      language: "en",
      speed: 1,
    });
  });

  it("resolves chatterbox-multilingual with an explicit language and clone clip", () => {
    expect(
      resolveVoiceConfig({
        provider: "chatterbox-multilingual",
        voicePath: "./voices/brand.wav",
        language: "nl",
      }),
    ).toEqual({
      provider: "chatterbox-multilingual",
      voicePath: "./voices/brand.wav",
      language: "nl",
      speed: 1,
    });
  });

  it("rejects an unsupported chatterbox language", () => {
    expect(() =>
      resolveVoiceConfig({ provider: "chatterbox-multilingual", language: "xx" }),
    ).toThrow();
  });

  it("returns readable voice name for named and path-based configs", () => {
    expect(getVoiceName(resolveVoiceConfig({ provider: "openai", voice: "nova" }))).toBe("nova");
    expect(
      getVoiceName(resolveVoiceConfig({ provider: "piper", voicePath: "/models/custom.onnx" })),
    ).toBe("/models/custom.onnx");
  });

  it("accepts any voice name string per provider", () => {
    expect(resolveVoiceConfig({ provider: "openai", voice: "custom-voice" })).toEqual({
      provider: "openai",
      voice: "custom-voice",
      speed: 1,
    });
    expect(resolveVoiceConfig({ provider: "elevenlabs", voice: "custom-id" })).toEqual({
      provider: "elevenlabs",
      voice: "custom-id",
      speed: 1,
    });
  });

  it("rejects invalid speed values", () => {
    expect(() => resolveVoiceConfig({ provider: "piper", speed: 3 })).toThrow();
  });
});
