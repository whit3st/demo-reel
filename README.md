# Demo Reel

Create professional demo videos from web apps. Code your demos in TypeScript, with automatic voiceover and subtitles.

## Quick Start

```bash
pnpm add -D demo-reel
```

```typescript
// demos/my-feature.demo.ts
import { generate } from "demo-reel";

await generate(
  {
    name: "signup",
    outputDir: "./output",
    video: { resolution: "FHD" },
    cursor: "dot",
    motion: "smooth",
    typing: "humanlike",
    timing: "normal",
    outputFormat: "mp4",

    voice: {
      provider: "piper", // "piper" | "chatterbox" | "chatterbox-multilingual" | "qwen" (local/free) | "openai" | "elevenlabs"
      voice: "en_US-amy-medium", // auto-downloaded on first use
    },

    auth: {
      loginSteps: [
        { action: "goto", url: "https://myapp.com/login" },
        { action: "type", selector: { strategy: "id", value: "email" }, text: "demo@example.com" },
        { action: "type", selector: { strategy: "id", value: "password" }, text: "password" },
        { action: "click", selector: { strategy: "class", value: "btn-primary" } },
      ],
      validate: {
        protectedUrl: "https://myapp.com/dashboard",
        successIndicator: { strategy: "custom", value: "h1:has-text('Dashboard')" },
      },
      storage: { name: "demo-session", types: ["cookies"] },
    },

    setup: [
      // Runs before recording (off-screen) — create test data, navigate
      { action: "goto", url: "https://myapp.com/dashboard" },
    ],

    cleanup: [
      // Runs after recording — delete test data
    ],

    scenes: [
      {
        narration: "Welcome to our app. Let's create a new project.",
        isIntro: true,
        steps: [
          {
            action: "hover",
            selector: { strategy: "testId", value: "new-project" },
            delayAfterMs: 800,
          },
          {
            action: "click",
            selector: { strategy: "testId", value: "new-project" },
            delayAfterMs: 1500,
          },
        ],
      },
      {
        narration: "Fill in the details and click Create.",
        steps: [
          {
            action: "type",
            selector: { strategy: "id", value: "name" },
            text: "My Project",
            delayAfterMs: 500,
          },
          {
            action: "hover",
            selector: { strategy: "custom", value: "button[type='submit']" },
            delayAfterMs: 600,
          },
          {
            action: "click",
            selector: { strategy: "custom", value: "button[type='submit']" },
            delayAfterMs: 2000,
          },
        ],
      },
    ],
  },
  { verbose: true },
);
```

```bash
pnpm build && pnpm exec demo-reel demos/my-feature
```

Output: `output/signup.mp4` + `.srt` + `.vtt` + `.meta.json`

Add a deterministic cover image by placing one `cover` action in the recorded
demo steps. The action waits for a meaningful ready marker instead of relying
on a fixed timestamp:

```typescript
{
  action: "cover",
  selector: { strategy: "testId", value: "dashboard-ready" },
  timeoutMs: 15000,
  settleMs: 300,
}
```

This produces `output/signup.png` beside the video. A config may contain zero
or one cover action; more than one is rejected during validation. The locator
should identify content that is rendered only when the desired scene is ready.

## How It Works

1. **You write a `.demo.ts`** — TypeScript config with steps, scenes, and narration
2. **`generate()` handles everything** — compiles config, generates voiceover, records the video, outputs subtitles and metadata

### Requirements

- **Node.js 18+** — for running your demo scripts
- **Playwright** — `pnpm exec playwright install chromium` (peer dependency)
- **FFmpeg** — for video/audio processing (installed via `ffmpeg-static` or system package)
- **Piper** (optional) — for local TTS voiceover (auto-downloaded on first use, no setup needed)
- **Chatterbox** (optional) — highest-quality local TTS, English or 23 languages; needs a one-time Python env (see [Provider Details](#provider-details))
- **Qwen3-TTS** (optional) — local TTS with built-in voices you can direct, or voice cloning; needs its own one-time Python env (see [Provider Details](#provider-details))
- **API keys** (optional) — `ELEVENLABS_KEY` or `OPENAI_API_KEY` for cloud TTS

## Claude Code Integration

Build demo scripts interactively with Claude Code:

```bash
pnpm demo-reel setup   # shows how to install the /demo-script plugin
```

Then use `/demo-script` in Claude Code:

```
/demo-script https://myapp.com show the signup flow
```

Claude crawls your app, builds the script with you scene by scene, and generates the `.demo.ts`.

## Track CLI

Use `track` when you already know the flow you want to capture and want AI to start from your real interactions instead of re-exploring the app.

```bash
demo-reel track --name=create-template
demo-reel track --name=create-template --url=app.example.com/templates
demo-reel track --name=create-template --session=my-app --url=app.example.com/templates
```

That opens a headed Playwright browser, optionally navigates to the provided URL first, and writes `create-template.track.json` in the current directory when you close the browser or press `q` in the terminal.

If `--url` does not include a scheme, `track` prepends `https://` automatically.

`track` also supports pause/resume controls in the terminal:

- `r` resumes recording
- `p` pauses recording
- `q` stops and writes the track file

For login-heavy flows, use `--session <name>`. That starts `track` paused, restores any previously saved auth state, and enables:

- `s` to save the current browser session into `.demo-reel-sessions/<name>.json`

Recommended auth-safe flow:

1. Run `demo-reel track --name=create-template --session=my-app --url=app.example.com/templates`
2. Log in while recording is paused
3. Press `s` to save the session
4. Press `r` to start recording the real demo flow

The written `.track.json` is normalized for AI consumption before it is saved.

It still reflects your real flow, but it now collapses noisy low-level browser activity:

- scroll bursts become a small number of meaningful scroll events
- typing bursts become final field values instead of one event per keystroke
- duplicate navigation bursts are reduced
- obvious weak selectors like generic buttons are upgraded when possible

See `docs/modules/commands.md` (`track` command) for guidance for AI tools that consume `.track.json` files.

## Configuration

### Voice / TTS

```typescript
voice: {
  provider: "piper",             // "piper" | "chatterbox" | "chatterbox-multilingual" | "qwen" | "openai" | "elevenlabs"
  voice: "en_US-amy-medium",      // any voice name or ID supported by the provider
  speed: 1.0,
  pronunciation: {                // word replacements before TTS
    "template": "template",       // prevent Dutch pronunciation of English words
  },
},
```

Voiceover is auto-generated when `scenes` have `narration` text and `voice` is configured. Cached by content hash — only regenerates when narration changes.

#### Provider Details

**Piper** (local, free) — voice is a model name like `en_US-amy-medium`. Auto-downloaded from HuggingFace on first use. Models are cached in `$PIPER_VOICE_DIR` (defaults to `~/.local/share/piper-voices`). For custom models, use `voicePath` instead of `voice`:

```typescript
voice: {
  provider: "piper",
  voicePath: "/path/to/custom-voice.onnx",
  speed: 1.0,
}
```

#### Chatterbox (local, free, highest quality)

Resemble AI's Chatterbox ships as **two separate checkpoints**, exposed here as two providers. They are different models with different sampling defaults, not one model with a language switch — so picking between them is an explicit choice rather than something inferred from your config:

| Provider                  | Model                   | Languages    | Use when                                             |
| ------------------------- | ----------------------- | ------------ | ---------------------------------------------------- |
| `chatterbox`              | Chatterbox Turbo        | English only | You want the English-tuned checkpoint                |
| `chatterbox-multilingual` | Chatterbox Multilingual | 23           | Anything non-English, or one provider for everything |

Both do zero-shot voice cloning: point `voicePath` at a 7-15s reference clip, or omit it for the built-in voice.

```typescript
voice: {
  provider: "chatterbox-multilingual",
  language: "nl",                         // required for multilingual
  voicePath: "./voices/brand-voice.wav",  // omit to use the built-in voice
  speed: 1.0,
}
```

Supported `language` values: `ar` `da` `de` `el` `en` `es` `fi` `fr` `he` `hi` `it` `ja` `ko` `ms` `nl` `no` `pl` `pt` `ru` `sv` `sw` `tr` `zh`. Anything else is rejected at config-validation time.

Cached audio is keyed on the language too, so switching languages regenerates rather than serving stale audio.

Trade-offs versus Piper: ~3x slower than realtime on CPU (a 3-minute narration takes ~9 minutes to generate, once — results are cached by content hash), a multi-GB one-time model download per checkpoint, and output carries an inaudible Resemble watermark. `speed` is applied with FFmpeg `atempo` since Chatterbox has no native pace control.

Setup (shared by both providers):

```bash
uv venv --python 3.12 ~/.local/share/demo-reel-tts/venv
VIRTUAL_ENV=~/.local/share/demo-reel-tts/venv uv pip install \
  --index-url https://download.pytorch.org/whl/cpu torch==2.6.0 torchaudio==2.6.0
VIRTUAL_ENV=~/.local/share/demo-reel-tts/venv uv pip install chatterbox-tts
```

Both providers look for `~/.local/share/demo-reel-tts/venv/bin/python`, then fall back to `python3`. Override with `DEMO_REEL_CHATTERBOX_PYTHON`. Model weights download on first use and are cached under `~/.cache/huggingface`.

#### Qwen3-TTS (local, free)

Use a built-in voice and say how it should sound:

```typescript
voice: {
  provider: "qwen",
  voice: "Ryan",
  language: "English",
  instruct: "Warm and upbeat, like a product trailer",  // optional
}
```

Or clone a voice from a short clip. Add `referenceText`, the exact words spoken in the clip, for a closer match:

```typescript
voice: {
  provider: "qwen",
  voicePath: "./voices/narrator.wav",
  referenceText: "The exact words spoken in the clip.",
  language: "English",
}
```

`instruct` works only with the built-in voices, and `referenceText` only with `voicePath`; other combinations are rejected at config-validation time.

- **Voices:** `Ryan` and `Aiden` (native English), `Vivian`, `Serena`, `Uncle_Fu`, `Dylan` and `Eric` (native Chinese), `Ono_Anna` (native Japanese), `Sohee` (native Korean). Every voice can speak every language, but sounds best in its own.
- **Languages:** `Chinese` `English` `French` `German` `Italian` `Japanese` `Korean` `Portuguese` `Russian` `Spanish`. For others, such as Turkish or Dutch, use `chatterbox-multilingual`.

Built-in voices and cloning use two different 1.7B models, each a download of about 4 GB on first use, cached under `~/.cache/huggingface`. On a CPU it needs about 9 GB of free memory and is slow: about 7-8 seconds per second of speech on a 20-thread machine, plus about 15 seconds to load the model once per run. Finished lines are cached. `speed` is applied with FFmpeg `atempo`.

Setup (Qwen pins its own library versions, so it needs a separate environment from Chatterbox):

```bash
uv venv --python 3.12 ~/.local/share/demo-reel-qwen/venv
VIRTUAL_ENV=~/.local/share/demo-reel-qwen/venv uv pip install \
  --index-url https://download.pytorch.org/whl/cpu torch==2.8.0 torchaudio==2.8.0
VIRTUAL_ENV=~/.local/share/demo-reel-qwen/venv uv pip install qwen-tts==0.1.1
```

The provider looks for `~/.local/share/demo-reel-qwen/venv/bin/python`, then falls back to `python3`. Override with `DEMO_REEL_QWEN_PYTHON`. For an NVIDIA GPU, install a CUDA build of torch and set `QWEN_TTS_DEVICE=cuda:0`. `QWEN_TTS_THREADS` limits CPU threads.

**OpenAI** — voice is an OpenAI TTS voice name (e.g. `alloy`, `nova`, `shimmer`). Requires `OPENAI_API_KEY` env var.

**ElevenLabs** — voice is an ElevenLabs voice ID string. Requires `ELEVENLABS_KEY` or `ELEVENLABS_API_KEY` env var.

### Setup & Cleanup

```typescript
setup: [
  // Runs in a separate browser BEFORE recording (not visible in video)
  { action: "goto", url: "https://myapp.com/" },
  { action: "click", selector: { strategy: "id", value: "create-workspace" } },
],

cleanup: [
  // Runs AFTER recording (even on failure) — delete test data
  { action: "goto", url: "https://myapp.com/admin" },
  { action: "click", selector: { strategy: "custom", value: "button.delete" } },
],
```

Setup and cleanup run in tolerant mode — failed steps are skipped.

### Scenes & Subtitles

```typescript
scenes: [
  {
    narration: "Welcome to our app.",
    isIntro: true,
    steps: [
      { action: "goto", url: "https://myapp.com" },
      { action: "wait", ms: 1500 },
    ],
  },
  {
    narration: "Let's create something.",
    steps: [
      { action: "click", selector: { strategy: "id", value: "create" } },
    ],
  },
],
```

- `narration` — voiceover text (also used for subtitles)
- `steps` — steps that belong to this scene
- `isIntro` — marks the intro scene (used by presentation systems to skip context)

Generates `.srt`, `.vtt` (subtitles) and `.meta.json` (scene timestamps for interactive players).

> **Legacy compatibility:** You can also use the older format with a single top-level `steps` array and `scenes` referencing `stepIndex`. The two formats cannot be mixed.

### Steps

| Action          | Description                                                          |
| --------------- | -------------------------------------------------------------------- |
| `goto`          | Navigate to URL                                                      |
| `click`         | Click an element                                                     |
| `hover`         | Hover over element                                                   |
| `type`          | Type text into input                                                 |
| `fill`          | Set input value directly, without keystrokes                         |
| `press`         | Press a key                                                          |
| `scroll`        | Scroll element                                                       |
| `select`        | Select dropdown option(s)                                            |
| `check`         | Check/uncheck checkbox                                               |
| `upload`        | Upload files                                                         |
| `drag`          | Drag and drop                                                        |
| `zoom`          | Ease the video camera to a zoom level, optionally on a target        |
| `wait`          | Wait for duration                                                    |
| `waitFor`       | Wait for condition (selector, URL, load state, network, JS function) |
| `cover`         | Wait for a ready locator and capture the deterministic cover image   |
| `confirm`       | Handle the next browser dialog (accept or dismiss)                   |
| `assertText`    | Assert element text matches expected                                 |
| `assertVisible` | Assert element is visible (or hidden)                                |
| `assertUrl`     | Assert the page URL matches expected                                 |
| `assertCount`   | Assert the number of matching elements                               |

### Selectors

```typescript
{ strategy: "testId", value: "submit-button" }     // data-testid
{ strategy: "id", value: "username" }               // id (no #)
{ strategy: "class", value: "btn-primary" }         // class (no .)
{ strategy: "href", value: "/dashboard" }           // link href
{ strategy: "custom", value: "button:has-text('Save')" }  // any CSS selector
{ strategy: "class", value: "card", index: 2 }      // nth match
```

### Presets

```typescript
cursor: "dot" | "arrow" | "none";
motion: "smooth" | "snappy" | "instant";
typing: "humanlike" | "fast" | "instant";
timing: "normal" | "fast" | "instant";
video: {
  resolution: "HD" | "FHD" | "2K" | "4K";
  span: "scenes" | "session";
  fps: number; // 25–60, default 25
}
```

### `video.fps`

Frames per second of the recording and the finished video, a whole number from
25 (default) to 60. `60` makes cursor movement, typing and scrolling smoother
and the files larger. The browser has to paint that fast to benefit: runs that
use the camera capture up to 3840×2160, where a slower machine repeats frames
instead.

### `video.span`

Recording starts when the browser context is created, which is before the first
scene: with `auth` configured, the session restore navigates and the app loads
inside the recording, and teardown runs after the last scene. That footage is
captured but was never asked for, and no step can reach it because it happens
outside the scenes entirely.

- **`"scenes"`** (default) — the video is the span the scenes occupy. The
  pre-roll and tail are measured per run and cut before the audio is mixed.
- **`"session"`** — everything the recorder captured, including the load and the
  teardown. Use it when the approach to the app is itself the subject, or to
  keep the pre-0.12 behaviour.

It is a policy rather than a duration on purpose. The pre-roll is an app cold
start and is not stable — across 15 consecutive runs of one real app it ranged
from 3.7s to 9.5s — so no number written here could be right twice. demo-reel
measures it on each run instead.

### `video.zoom`

The camera frames the video, not the page. demo-reel logs what the run does,
plans a smooth camera path, and applies it as a crop in the final encode, so
the page is never touched: no reflow, no changed layout, and clicks land
exactly where Playwright aims them. Every output format (mp4, webm) inherits
the framing.

Runs that can use the camera record at 2× device scale so the crop stays
sharp, and the final encode takes roughly 6× longer (about 5 s instead of
under 1 s for 10 s of 1440p capture). Output resolution is always
`video.resolution`. The capture is capped at 3840×2160 so the browser keeps up:
2K records at 1.5×, and 4K records at 1×, so a 4K zoom upscales the capture,
looks softer, and the run warns about it.

```ts
video: {
  resolution: "FHD",
  zoom: {
    mode: "auto",     // "off" (default) | "manual" | "auto"
    percent: 150,     // zoom level when engaged (100–200)
    deadZone: 0.3,    // fraction of the viewport the cursor may roam without panning
    leadMs: 250,      // eased zoom-in before an auto-triggered action
    settleMs: 600,    // hold on the target after the action before easing out
  },
},
```

- **`"off"`** never moves the camera on its own; `zoom` steps still run. Runs with no zoom anywhere in the config record at 1× and skip the camera encode.
- **`"manual"`** responds only to explicit `{ action: "zoom" }` steps.
- **`"auto"`** additionally eases onto every click/hover/type/fill/press/
  select/check/drag target, holds on it while the pointer travels in and
  through the action, and eases back out — unless the next targeted step works
  the same element, in which case the shot holds however long the gap, or
  starts before the ease-out would finish, in which case the camera pans
  straight to it. The cursor is followed only once it is inside the zoomed
  frame.

The `zoom` step is author-directed camera work and runs under any mode:

```ts
{ action: "zoom", percent: 200, target: { strategy: "testId", value: "checkout" } },
// ... steps play framed on checkout ...
{ action: "zoom", direction: "out" },
```

Scenes can override camera settings for their span (`scenes[i].zoom`), merged
over `video.zoom`; step parameters win over both. `percent` accepts 100–200 in
all three places (the `zoom` step also accepts 25–100, which means zoom out
when the step has no `target`; with a `target` it is clamped to 100%).
A `zoom` step whose target cannot be found fails the step. Camera motion adds
no wall-clock time to steps, and narration placement is unaffected.

## Modular Video Series

Demo videos are designed as standalone segments that also work as a series:

```
demos/
├── the-internet-login.demo.ts               # login flow (goto, type, click, hover)
├── the-internet-dynamic-controls.demo.ts    # async UI changes (waitFor)
├── the-internet-checkboxes-dropdown.demo.ts # form controls (check, select)
├── the-internet-file-upload.demo.ts         # file input (upload)
├── the-internet-hovers.demo.ts              # hover reveals (hover)
└── the-internet-drag-drop.demo.ts           # column swap (drag)
```

Each video is independently recordable. For apps requiring login, use the `auth` + `setup` blocks to recreate state from scratch.

## CI/CD

```yaml
name: Generate Demo Videos
on: push

jobs:
  demos:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm ci
      - run: pnpm exec playwright install chromium
      - run: pnpm build
      - run: pnpm demo-reel demos/the-internet-login
      - uses: actions/upload-artifact@v4
        with:
          name: demo-videos
          path: ./output/*.mp4
```

Piper binary and voice models download automatically on first run — no secrets needed for the built-in demos. For cloud TTS, add secrets in your repo settings and pass them as env:

```yaml
- run: pnpm demo-reel demos/my-demo
  env:
    ELEVENLABS_KEY: ${{ secrets.ELEVENLABS_KEY }}
    OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

## License

MIT
