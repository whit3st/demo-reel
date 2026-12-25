import { spawnSync } from "child_process";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const WORKER = resolve("src/voice/qwen_worker.py");

const TORCH_STUB = `
float32 = "float32"
bfloat16 = "bfloat16"
def set_num_threads(count): pass
def manual_seed(seed): pass
`;

const SOUNDFILE_STUB = `
def write(path, samples, rate):
    with open(path, "w") as f:
        f.write(f"{len(samples)}@{rate}")
`;

const HUB_STUB = `
def snapshot_download(repo_id):
    print("Fetching files")
    return "/local/" + repo_id
`;

const QWEN_STUB = `
import json, os
def log(name, args):
    with open(os.environ["CALL_LOG"], "a") as f:
        f.write(json.dumps([name, args]) + "\\n")
class Qwen3TTSModel:
    @classmethod
    def from_pretrained(cls, name, **kwargs):
        print("noise on stdout")
        log("load", {"name": name, **kwargs})
        return cls()
    def generate_custom_voice(self, **kwargs):
        log("custom", kwargs)
        if kwargs["text"] == "boom":
            raise ValueError("bad line")
        return [[] if kwargs["text"] == "silent" else [0.1, 0.2]], 24000
    def create_voice_clone_prompt(self, **kwargs):
        log("prompt", kwargs)
        return ["prompt"]
    def generate_voice_clone(self, **kwargs):
        log("clone", kwargs)
        return [[0.1, 0.2, 0.3]], 24000
`;

describe("qwen_worker.py", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "demo-reel-qwen-"));
    await Promise.all([
      writeFile(join(dir, "torch.py"), TORCH_STUB),
      writeFile(join(dir, "soundfile.py"), SOUNDFILE_STUB),
      writeFile(join(dir, "huggingface_hub.py"), HUB_STUB),
      writeFile(join(dir, "qwen_tts.py"), QWEN_STUB),
      writeFile(join(dir, "calls.log"), ""),
    ]);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (env: Record<string, string>, lines: string[]) => {
    const result = spawnSync("python3", [WORKER], {
      input: `${lines.join("\n")}\n`,
      encoding: "utf-8",
      env: { ...process.env, PYTHONPATH: dir, CALL_LOG: join(dir, "calls.log"), ...env },
    });
    const parse = (text: string) =>
      text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    return {
      status: result.status,
      stderr: result.stderr,
      replies: parse(result.stdout),
      calls: parse(await readFile(join(dir, "calls.log"), "utf-8")),
    };
  };

  const line = (overrides: Record<string, string | null>) =>
    JSON.stringify({
      id: "1",
      text: "Hello",
      out: join(dir, "out.wav"),
      speaker: "Ryan",
      language: "English",
      instruct: null,
      reference_audio: null,
      reference_text: null,
      ...overrides,
    });

  it("renders a built-in voice and keeps library noise off the protocol", async () => {
    const { status, stderr, replies, calls } = await run({ QWEN_TTS_MODEL: "custom-voice" }, [
      line({ instruct: "Warm" }),
      JSON.stringify({ cmd: "shutdown" }),
    ]);

    expect(status, stderr).toBe(0);
    expect(replies).toEqual([
      expect.objectContaining({ ready: true }),
      { id: "1", ok: true, path: join(dir, "out.wav"), sr: 24000 },
    ]);
    expect(calls).toEqual([
      [
        "load",
        {
          name: "/local/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
          device_map: "cpu",
          dtype: "float32",
          attn_implementation: "sdpa",
        },
      ],
      ["custom", { text: "Hello", language: "English", speaker: "Ryan", instruct: "Warm" }],
    ]);
    expect(await readFile(join(dir, "out.wav"), "utf-8")).toBe("2@24000");
  });

  it("clones from a transcribed clip and prepares the clip once", async () => {
    const clip = { speaker: null, reference_audio: "/me.wav", reference_text: "Hi there" };
    const { calls } = await run({ QWEN_TTS_MODEL: "base" }, [
      line(clip),
      line({ ...clip, id: "2", text: "Again" }),
    ]);

    expect(calls.map(([name]) => name)).toEqual(["load", "prompt", "clone", "clone"]);
    expect(calls[0][1].name).toBe("/local/Qwen/Qwen3-TTS-12Hz-1.7B-Base");
    expect(calls[1][1]).toEqual({
      ref_audio: "/me.wav",
      ref_text: "Hi there",
      x_vector_only_mode: false,
    });
    expect(calls[3][1]).toEqual({
      text: "Again",
      language: "English",
      voice_clone_prompt: ["prompt"],
    });
  });

  it("falls back to the speaker embedding when the clip has no transcript", async () => {
    const { calls } = await run({ QWEN_TTS_MODEL: "base" }, [
      line({ speaker: null, reference_audio: "/me.wav" }),
    ]);

    expect(calls[1][1]).toMatchObject({ ref_text: null, x_vector_only_mode: true });
  });

  it("uses bfloat16 on a GPU", async () => {
    const { calls } = await run({ QWEN_TTS_MODEL: "base", QWEN_TTS_DEVICE: "cuda:0" }, []);

    expect(calls[0][1]).toMatchObject({ device_map: "cuda:0", dtype: "bfloat16" });
  });

  it("reports failures per line and keeps serving", async () => {
    const { replies } = await run({ QWEN_TTS_MODEL: "custom-voice" }, [
      "not json",
      line({ text: "boom" }),
      line({ id: "2", text: "silent" }),
      line({ id: "3" }),
    ]);

    expect(replies.slice(1)).toEqual([
      { ok: false, error: expect.stringContaining("bad request json") },
      { id: "1", ok: false, error: "ValueError: bad line" },
      { id: "2", ok: false, error: expect.stringContaining("Qwen returned no audio") },
      expect.objectContaining({ id: "3", ok: true }),
    ]);
  });
});
