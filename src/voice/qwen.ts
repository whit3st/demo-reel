import type { VoiceConfig } from "../voice-config.js";
import { createPythonProvider } from "./python-provider.js";

type QwenModel = "custom-voice" | "base";
type QwenVoice = Extract<VoiceConfig, { provider: "qwen" }>;

export const qwenProvider = createPythonProvider({
  name: "qwen",
  worker: (options) => {
    const model: QwenModel = "voicePath" in options ? "base" : "custom-voice";
    return {
      engine: "Qwen",
      label: `Qwen ${model}`,
      script: "qwen_worker.py",
      venvHome: "demo-reel-qwen",
      pythonEnvVar: "DEMO_REEL_QWEN_PYTHON",
      env: { QWEN_TTS_MODEL: model },
    };
  },
  request: (options) => {
    const voice = options as QwenVoice;
    const cloned = "voicePath" in voice;
    return {
      language: voice.language,
      speaker: cloned ? null : voice.voice,
      instruct: cloned ? null : (voice.instruct ?? null),
      reference_audio: cloned ? voice.voicePath : null,
      reference_text: cloned ? (voice.referenceText ?? null) : null,
    };
  },
});
