import { createPythonProvider } from "./python-provider.js";
import type { TTSProvider } from "./types.js";

type ChatterboxModel = "turbo" | "multilingual";

function createChatterboxProvider(name: string, model: ChatterboxModel): TTSProvider {
  return createPythonProvider({
    name,
    worker: () => ({
      engine: "Chatterbox",
      label: `Chatterbox ${model}`,
      script: "chatterbox_worker.py",
      venvHome: "demo-reel-tts",
      pythonEnvVar: "DEMO_REEL_CHATTERBOX_PYTHON",
      env: { CHATTERBOX_MODEL: model },
    }),
    request: (options) => ({
      audio_prompt_path: "voicePath" in options ? options.voicePath : null,
      language_id: "language" in options ? options.language : null,
    }),
  });
}

export const chatterboxProvider = createChatterboxProvider("chatterbox", "turbo");

export const chatterboxMultilingualProvider = createChatterboxProvider(
  "chatterbox-multilingual",
  "multilingual",
);
