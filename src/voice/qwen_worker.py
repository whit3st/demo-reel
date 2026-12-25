"""Persistent Qwen3-TTS worker.

Loads the model once, then serves JSON-line requests over stdin/stdout so the
Node provider pays the model load once per run instead of once per line.

QWEN_TTS_MODEL selects the checkpoint: "custom-voice" (built-in speakers, can
follow an instruction) or "base" (clones a reference clip).

stdin  -> {"id":"1","text":"...","out":"/tmp/x.wav","language":"English",
           "speaker":"Ryan","instruct":null,
           "reference_audio":null,"reference_text":null}
stdout -> {"id":"1","ok":true,"path":"/tmp/x.wav","sr":24000}
"""

import contextlib
import json
import os
import sys

CHECKPOINTS = {
    "custom-voice": "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
    "base": "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
}

# Sampling is random; a fixed seed per line keeps the delivery consistent.
SEED = 42


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def load_model(torch):
    from huggingface_hub import snapshot_download
    from qwen_tts import Qwen3TTSModel

    # Loading by repo id makes transformers query huggingface.co on every start,
    # which fails offline even when the model is cached. A local path does not.
    checkpoint = CHECKPOINTS[os.environ.get("QWEN_TTS_MODEL", "custom-voice")]
    device = os.environ.get("QWEN_TTS_DEVICE", "cpu")
    return Qwen3TTSModel.from_pretrained(
        snapshot_download(checkpoint),
        device_map=device,
        dtype=torch.bfloat16 if device.startswith("cuda") else torch.float32,
        attn_implementation="sdpa",
    )


def clone_prompt(model, prompts, req):
    key = (req["reference_audio"], req.get("reference_text"))
    if key not in prompts:
        prompts[key] = model.create_voice_clone_prompt(
            ref_audio=key[0],
            ref_text=key[1],
            # Without a transcript only the speaker's timbre can be used.
            x_vector_only_mode=not key[1],
        )
    return prompts[key]


def synthesize(model, prompts, req):
    if req.get("reference_audio"):
        wavs, sr = model.generate_voice_clone(
            text=req["text"],
            language=req["language"],
            voice_clone_prompt=clone_prompt(model, prompts, req),
        )
    else:
        wavs, sr = model.generate_custom_voice(
            text=req["text"],
            language=req["language"],
            speaker=req["speaker"],
            instruct=req.get("instruct"),
        )
    if len(wavs[0]) == 0:
        raise RuntimeError("Qwen returned no audio")
    return wavs[0], int(sr)


def main():
    # Model load, HF downloads and progress bars all write to stdout; the
    # protocol lives there, so everything noisy gets pushed to stderr.
    with contextlib.redirect_stdout(sys.stderr):
        import soundfile
        import torch

        threads = int(os.environ.get("QWEN_TTS_THREADS", "0")) or (os.cpu_count() or 8)
        torch.set_num_threads(threads)
        model = load_model(torch)

    emit({"ready": True, "threads": threads})
    prompts = {}

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            emit({"ok": False, "error": f"bad request json: {exc}"})
            continue

        if req.get("cmd") == "shutdown":
            break

        try:
            with contextlib.redirect_stdout(sys.stderr):
                torch.manual_seed(SEED)
                samples, sr = synthesize(model, prompts, req)
                soundfile.write(req["out"], samples, sr)
            emit({"id": req.get("id"), "ok": True, "path": req["out"], "sr": sr})
        except Exception as exc:  # noqa: BLE001 - surface every failure to Node
            emit({"id": req.get("id"), "ok": False, "error": f"{type(exc).__name__}: {exc}"})


if __name__ == "__main__":
    main()
