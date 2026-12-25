# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

## Project Overview

demo-reel is a CLI tool (MIT) for creating professional demo videos from web applications. Users write demo scripts in TypeScript (`.demo.ts` files), and the tool uses Playwright to automate a browser, records the video, generates voiceover narration via TTS, and outputs MP4 videos + SRT/VTT subtitles + scene metadata.

## Build / Test / Lint Commands

```bash
pnpm install          # install dependencies
pnpm build            # build with tsgo (native TypeScript compiler)
pnpm build:tsc        # build with tsc (fallback)
pnpm dev              # watch mode (tsc)
pnpm test             # run all tests (vitest)
pnpm test:coverage    # test with v8 coverage
pnpm test:watch       # test in watch mode
pnpm lint             # lint with oxlint
pnpm format           # format with oxfmt
pnpm exec demo-reel   # run CLI from dist (via bin)
```

## Tech Stack

- **Runtime:** Node.js 18+, TypeScript, pnpm
- **Build:** tsgo (default), tsc (fallback)
- **Testing:** Vitest with v8 coverage
- **Lint/Format:** oxlint + oxfmt (Oxc Rust-based tools, not ESLint/Prettier)
- **Browser Automation:** Playwright (peer dependency)
- **Audio/Video:** FFmpeg (via ffmpeg-static)
- **Validation:** Zod v4
- **Optional peers:** @anthropic-ai/sdk (Claude API), openai (OpenAI TTS)

## Architecture

### Command Pattern CLI (`src/commands/`)

Every CLI operation is implemented as a class implementing the `Command` interface (`{ name, validate(), execute() }`). A `CommandRegistry` handles discovery. `CommandContext` provides dependency injection for filesystem and console, making commands testable.

### Zod-First Validation (`src/schemas/` barrel)

All config flows through two Zod schema phases:

1. **Input schema** — accepts preset strings (e.g., `cursor: "dot"`)
2. **Output schema** — normalized/resolved objects (presets expanded)

Scene-owned steps (`scenes[].steps[]`) are normalized into the runtime format (flat `steps[]` + `scenes[]` with `stepIndex`). Legacy format (top-level `steps[]` + `scenes[].stepIndex`) is still supported but mixed formats are rejected.

### Execution Flow (`src/index.ts`)

`generate()` composes stages via `runPipeline()`:

1. Validate and normalize config
2. Generate voiceover via local TTS (Piper, Chatterbox, Chatterbox Multilingual, Qwen, OpenAI, or ElevenLabs)
3. Narration auto-sync to audio timing
4. Execute recording via Playwright locally

### Key Source Files

| File                         | Purpose                                                               |
| ---------------------------- | --------------------------------------------------------------------- |
| `src/index.ts`               | Main entry: `generate()`, `defineConfig()`                            |
| `src/cli.ts`                 | CLI parser and entry point                                            |
| `src/schemas/`               | Zod schemas barrel: primitives/selector/config/steps/scenes/transform |
| `src/runner/`                | Playwright step execution barrel: cursor/camera/steps/scene-tracking  |
| `src/video-handler.ts`       | Browser launch, auth, recording orchestration                         |
| `src/config-loader.ts`       | Load `.ts`/`.json` config files                                       |
| `src/narration-sync.ts`      | Audio-first step timing sync                                          |
| `src/audio-processor.ts`     | FFmpeg audio/video merging                                            |
| `src/voice/python-worker.ts` | Python voice workers: lifecycle + JSON-lines protocol                 |
| `src/script/`                | AI script generation pipeline (crawler, generator, TTS, assembler)    |
| `src/commands/`              | Command pattern CLI implementation                                    |

### TTS Provider Abstraction

Six providers with pluggable interface: **Piper** (local/free, default), **Chatterbox** (local/free, English), **Chatterbox Multilingual** (local/free, 23 languages), **Qwen** (local/free, 10 languages), **OpenAI**, **ElevenLabs**. Audio is cached by content hash.

The two Chatterbox providers are deliberately separate rather than one provider with a language switch — they are different checkpoints (`ResembleAI/chatterbox-turbo` vs `ResembleAI/chatterbox`) with different sampling defaults, and the multilingual `generate()` takes `language_id` as a required positional argument while turbo has no such parameter.

Both are driven by the same persistent Python worker (`src/voice/chatterbox_worker.py`) over a JSON-lines stdin/stdout protocol, selected via the `CHATTERBOX_MODEL` env var. The worker is spawned per checkpoint and reused for every line, so the model load is paid once rather than per narration line. Chatterbox has no native pace control, so `speed` is applied via FFmpeg `atempo` in `src/voice/python-provider.ts`.

Qwen uses the same worker module with its own script (`src/voice/qwen_worker.py`) and its own Python environment, because `qwen-tts` pins exact library versions. `voice` loads the CustomVoice checkpoint and `voicePath` the Base (cloning) checkpoint, selected via `QWEN_TTS_MODEL`. Tests must never run the real models; they use a fake process or stub Python modules.

`cacheKey()` appends `language`, `instruct` and `referenceText` only when the config has them, keeping keys byte-identical for providers that don't — adding the multilingual provider does not invalidate existing cached audio.

### Narration Auto-Sync (`src/narration-sync.ts`)

Audio-first timing engine with three modes: `auto` (pads delays, warns), `strict` (fails on overflow), `off` (disabled).

### Changelog Discipline

- Every user-visible feature, fix, or behavior change must include a concise entry under `## [Unreleased]` in `CHANGELOG.md`.
- Update the changelog in the same change as the implementation; do not wait for the release commit.
- Group entries under the appropriate Keep a Changelog heading (`Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, or `Security`).
- Release tooling moves the `[Unreleased]` entries into the versioned release section, so leave them there until a release is cut.

## Coding Conventions

- **No comments** unless explicitly asked — keep code self-documenting
- Use existing patterns from surrounding files when adding new code
- Prefer Zod schemas over TypeScript interfaces for runtime behavior
- Use the Command pattern for new CLI operations (`src/commands/`)
- Inject dependencies via `CommandContext` for testability
- Selector priority: `testId` > `id` > `href` > `class` > `custom`
- Test files mirror source structure under `test/` with `.test.ts` suffix
- Never edit `package.json` to add dependencies — always use `pnpm add`
