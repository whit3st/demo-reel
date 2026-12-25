# demo-reel Architecture

## Overview

demo-reel is a CLI tool that creates professional demo videos from web applications. Users write scripts in TypeScript (`.demo.ts` files), the tool uses Playwright to automate a browser, records the video, generates voiceover narration via TTS, and outputs MP4 videos + SRT/VTT subtitles + scene metadata.

## High-Level Architecture

```mermaid
graph TD
    subgraph CLI["CLI Layer"]
        CLI_ENTRY["cli.ts - Entry point"]
        PARSER["parseArgs() - Argument parser"]
        REGISTRY["CommandRegistry - Command discovery"]
    end

    subgraph COMMANDS["Command Pattern"]
        INIT["InitCommand"]
        RUN_SINGLE["RunSingleCommand"]
        RUN_ALL["RunAllCommand"]
        RUN_DEFAULT["RunDefaultCommand"]
        TRACK["TrackCommand"]
        SCRIPT["ScriptRouterCommand"]
    end

    subgraph PIPELINE["Pipeline Orchestrator"]
        ORCH["orchestrator.ts - runPipeline()"]
        CTX["PipelineContext - Shared state"]
        STAGE_IFACE["Stage interface"]
    end

    subgraph STAGES["Pipeline Stages"]
        TTS["TTSStage"]
        AUTH["AuthStage"]
        PRE["PreStepsStage"]
        RECORDING["RecordingStage"]
        AUDIO_MIX["AudioMixStage"]
        OUTPUT["OutputStage"]
        POST["PostStepsStage"]
    end

    subgraph CORE["Core Modules"]
        SCHEMAS["schemas.ts - Zod validation"]
        CONFIG_LOADER["config-loader.ts"]
        RUNNER["runner/* - Step execution"]
        BROWSER["browser/* - Browser lifecycle"]
        FFMPEG["ffmpeg/utils.ts"]
        VOICE["voice/* - TTS providers"]
        NAR_SYNC_MOD["narration-sync.ts"]
        AUTH_MOD["auth.ts"]
    end

    subgraph SCRIPT["Script Generation Pipeline"]
        CRAWLER["crawler.ts"]
        GENERATOR["generator.ts"]
        EXPLORE["explore.ts"]
        TIMING["timing.ts"]
        ASSEMBLER["assembler.ts"]
    end

    subgraph OUTPUT_FILES["Output Artifacts"]
        MP4["MP4 video"]
        SRT["SRT subtitles"]
        VTT["VTT subtitles"]
        META["metadata JSON"]
    end

    CLI_ENTRY --> PARSER
    PARSER --> REGISTRY
    REGISTRY --> COMMANDS
    RUN_SINGLE --> PIPELINE
    RUN_ALL --> PIPELINE
    RUN_DEFAULT --> PIPELINE
    PIPELINE --> STAGES
    STAGES --> CORE
    SCRIPT --> VOICE
    TTS --> VOICE
    RECORDING --> BROWSER
    RECORDING --> RUNNER
    AUDIO_MIX --> FFMPEG
    OUTPUT --> OUTPUT_FILES
```

## Directory Structure

```
src/
├── pipeline/              # Pipeline orchestration (NEW)
│   ├── context.ts         # PipelineContext — mutable bag shared across stages
│   ├── types.ts           # Stage interface
│   └── orchestrator.ts    # runPipeline() — composes and runs stages
│
├── stages/                # Pipeline stage implementations (NEW)
│   ├── tts.ts             # Generate voiceover audio
│   ├── sync.ts            # Optional: align step timing via estimates
│   ├── auth.ts            # Login + session management
│   ├── pre-steps.ts       # Run pre-steps in setup browser
│   ├── recording.ts       # Launch browser, run demo, record video
│   ├── audio-mix.ts       # FFmpeg merge audio+video, auto-shift overlaps
│   ├── output.ts          # Write subtitles, metadata, finalize
│   └── post-steps.ts      # Run cleanup steps
│
├── browser/               # Browser lifecycle management (NEW)
│   ├── pool.ts            # BrowserPool — manages browser lifecycle
│   ├── launcher.ts        # Launch/stop recording
│   ├── capture-scale.ts   # captureScaleFor(): up to 2x capture when the camera is used
│   └── types.ts           # BrowserSession
│
├── ffmpeg/                # Single FFmpeg wrapper (NEW)
│   ├── utils.ts           # Merge audio-processor + script/tts.ts wrappers, reencodeVideo()
│   └── camera-filter.ts   # buildCameraSendcmd/buildCameraFilter: crop chain for the final encode
│
├── runner/                # Step execution (extracted from runner.ts)
│   ├── index.ts           # runDemo(), runSteps(), runScenarioForTest()
│   ├── cursor.ts          # Cursor overlay DOM injection
│   ├── camera.ts          # CameraRecorder: logs camera intent during the run
│   ├── camera-events.ts   # CameraEvent / CameraFrame types
│   ├── camera-shots.ts    # Events to zoom/centre timeline
│   ├── camera-plan.ts     # planCameraPath(): pure per-frame camera path
│   ├── camera-math.ts     # Pure camera motion math (easing, pan caps)
│   ├── motion.ts          # Bezier mouse movement
│   ├── typing.ts          # Human-like typing
│   ├── steps.ts           # runStep() — all 17 action types
│   ├── step-simple.ts     # runStepSimple() — fast no-cursor version
│   ├── assertions.ts      # All assert* actions
│   ├── selectors.ts       # resolveLocator, resolveLocatorAll
│   ├── scene-tracking.ts  # Scene boundaries + timestamp building
│   ├── utils.ts           # Shared step helpers (clamp, jitter, timeouts)
│   └── types.ts           # MouseState, Point, SceneTimestamp
│
├── voice/                 # TTS provider system (extracted from script/tts.ts)
│   ├── index.ts           # TTSProvider interface + registry
│   ├── piper.ts           # Piper provider (moved from src/piper.ts)
│   ├── openai.ts          # OpenAI provider
│   ├── elevenlabs.ts      # ElevenLabs provider
│   ├── chatterbox.ts      # Chatterbox providers (turbo + multilingual)
│   ├── chatterbox_worker.py # Chatterbox inference worker (JSON-lines)
│   ├── qwen.ts            # Qwen3-TTS provider (built-in voices + cloning)
│   ├── qwen_worker.py     # Qwen inference worker (JSON-lines)
│   ├── python-provider.ts # Shared provider flow for Python engines
│   ├── python-worker.ts   # Persistent Python worker lifecycle + protocol
│   ├── cache.ts           # Voice caching
│   └── types.ts           # VoiceSegment, etc.
│
├── commands/              # Command pattern CLI
│   ├── index.ts           # Re-exports
│   ├── types.ts           # Command, CommandContext, GlobalOptions
│   ├── registry.ts        # CommandRegistry
│   ├── init.ts            # InitCommand
│   ├── track.ts           # TrackCommand
│   └── run/               # Run commands
│       ├── single.ts      # RunSingleCommand
│       ├── all.ts         # RunAllCommand
│       └── default.ts     # RunDefaultCommand
│
├── script/                # AI script generation pipeline (unchanged)
│   ├── index.ts           # Re-exports
│   ├── crawler.ts         # Web crawler for selector discovery
│   ├── generator.ts       # AI-powered script generation
│   ├── explore.ts         # App exploration via Playwright
│   ├── timing.ts          # Step duration estimation
│   ├── assembler.ts       # Build .demo.ts from script
│   ├── tts.ts             # TTS generation (uses voice/ providers)
│   └── types.ts           # DemoScript, TimedScene, etc.
│
├── index.ts               # Thin: exports + defineConfig + generate()
├── cli.ts                 # Thin: parse args → registry dispatch
├── schemas.ts             # Barrel re-export → src/schemas/
├── schemas/               # Zod validation schemas (split from monolithic schemas.ts)
├── config-loader.ts       # Config loading (.ts/.json)
├── narration-manifest.ts  # Narration manifest data format
├── narration-plan.ts      # One owner of the “generate narration?” predicate
├── narration-placement.ts # Pure video-clock mapping + clip placement/overlap rules
├── narration-sync.ts      # Audio-first step timing sync
├── process-cleanup.ts     # SIGINT/SIGTERM teardown registry
├── step-duration.ts       # One pure step-duration estimator for all engines
├── auth.ts                # Session capture/restore/validate
├── audio-processor.ts     # FFmpeg audio/video merging (→ ffmpeg/)
├── voice-config.ts        # Voice config resolution
├── presets.ts             # Motion/typing/cursor/timing presets
├── random.ts              # Seeded random number generator
├── interfaces.ts          # WriteFile interface
└── types.ts               # Public type re-exports
```

## Layer Boundaries

```
┌──────────────────────────────────────────┐
│              CLI Entry Layer              │
│  cli.ts, parseArgs(), runCli()           │
│  → Dispatches to CommandRegistry          │
├──────────────────────────────────────────┤
│            Command Pattern Layer          │
│  RunSingle, RunAll, RunDefault, Init,     │
│  Track, ScriptRouter                      │
│  → Orchestrate pipeline composition       │
├──────────────────────────────────────────┤
│          Pipeline Orchestrator Layer      │
│  PipelineContext, Stage, runPipeline()    │
│  → Sequential stage execution             │
├──────────────────────────────────────────┤
│           Pipeline Stages Layer           │
│  TTS → Auth → PreSteps → Recording        │
│  → AudioMix → Output → PostSteps          │
│  → Each stage reads/writes PipelineContext │
├──────────────────────────────────────────┤
│            Core Domain Layer              │
│  schemas, runner/*, browser/*, ffmpeg/*,  │
│  voice/*, auth, narration-sync            │
│  → Pure logic, no orchestration           │
├──────────────────────────────────────────┤
│          Infrastructure Layer             │
│  config-loader, narration-manifest,       │
│  presets, random, voice-config            │
│  → Cross-cutting utilities                │
└──────────────────────────────────────────┘
```

## Dependency Flow

```mermaid
flowchart LR
    subgraph Entry
        CLI[cli.ts]
    end

    subgraph Orchestration
        GENERATE[index.ts :: generate()]
        PIPELINE[pipeline/orchestrator.ts]
    end

    subgraph Stages
        S1[TTSStage]
        S2[AuthStage]
        S3[PreStepsStage]
        S4[RecordingStage]
        S5[AudioMixStage]
        S6[OutputStage]
        S7[PostStepsStage]
    end

    subgraph Core
        VOICE_MOD[voice/*]
        SYNC_MOD[narration-sync.ts (optional)]
        AUTH_MOD[auth.ts]
        RUNNER_MOD[runner/*]
        BROWSER_MOD[browser/*]
        FFMPEG_MOD[ffmpeg/*]
    end

    CLI --> GENERATE
    GENERATE --> PIPELINE
    PIPELINE --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7

    S1 --> VOICE_MOD
    S2 --> AUTH_MOD
    S3 --> RUNNER_MOD
    S3 --> BROWSER_MOD
    S4 --> BROWSER_MOD
    S4 --> RUNNER_MOD
    S5 --> FFMPEG_MOD
    S6 -.-> OUTPUT[(Output Files)]

    style PIPELINE fill:#e1f5fe
    style GENERATE fill:#fff3e0
```

## Key Design Decisions

### 1. Pipeline Context (shared mutable bag)

All stages communicate through a single `PipelineContext` object — no temp files, no global state, no side-channel communication between stages. Each stage reads what it needs from context and writes back its results.

### 2. Stage interface as boundary

```ts
interface Stage {
  readonly name: string;
  run(ctx: PipelineContext): Promise<void> | void;
}
```

Every stage is independently testable — just provide a mock `PipelineContext` with the fields that stage needs.

### 3. Command registry for CLI dispatch

CLI entry point parses args, finds a command in the registry, and calls `execute()`. Commands own their pipeline composition. The registry is the single source of truth for available operations.

### 4. Single FFmpeg wrapper

Both `audio-processor.ts` and `script/tts.ts` had their own `getFfmpegPath()` / `runFFmpeg()` / `runFfprobe()` implementations. One shared `ffmpeg/utils.ts` eliminates the duplication.

### 5. Runner split by concern

The 1392-line `runner.ts` splits into focused files: cursor overlay, bezier motion, typing simulation, step execution (with and without cursor), assertions, selectors, and scene tracking. Each file has one clear responsibility.

### 6. Pure narration core and one lifecycle owner

Timing and placement arithmetic — step-duration estimates, video-clock mapping, clip ordering, overlap shifting, scene-boundary bookkeeping — is pure and lives in `step-duration.ts`, `narration-placement.ts`, `narration-sync.ts` and `runner/scene-tracking.ts`. The stages and `processVideoWithAudio` only measure, read files and call those functions.

Process teardown has one owner too: `process-cleanup.ts`. The CLI installs the signal handlers once, `BrowserPool` registers each session, and the legacy launcher path registers through the same API. Nothing else holds a module-level browser reference.

CI enforces the seams that prose used to: `scripts/check-architecture.mjs` rejects `any`, shell imports in pure modules, duplicated duration constants, `process.exit` outside the CLI/registry, suppression comments (`@ts-ignore`, lint-disable), `as unknown as` double casts, silent catches (empty, comment-only, or empty promise handlers must log the error before continuing), `ffprobe` references (durations come from the bundled ffmpeg), non-strict config schemas (unknown keys must be rejected, not stripped), and `process.env` reads outside allowlisted boundary modules. Pipeline teardown is structural rather than conventional: stages declare `phase: "teardown"` and the orchestrator always runs them, with the primary error winning over teardown failures. Signal handlers are installed by the cleanup registry on first registration, so library callers get Ctrl-C cleanup without CLI wiring. `formal/ChatterboxWorker.tla` model-checks the persistent voice worker lifecycle, including a negative config that must fail.

### 7. Camera as post-production

Zoom never touches the page. `CameraRecorder` (`runner/camera.ts`) logs timestamped events during `runDemo`; the pure `planCameraPath` (`runner/camera-plan.ts`) turns them into 25 fps `CameraFrame`s; `buildCameraSendcmd` / `buildCameraFilter` (`ffmpeg/camera-filter.ts`) turn those into an FFmpeg crop chain. `processVideoWithAudio` (`video-handler.ts`) applies the chain inside the one final encode (`reencodeVideo` for silent runs, `mergeAudioVideo` when there is audio). `captureScaleFor` (`browser/capture-scale.ts`) makes camera runs record at up to 2×, capped at 3840×2160, so the crop stays sharp.
