# Video Camera Zoom Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the CSS-zoom camera with a post-production camera: the runner logs camera intent, a pure planner turns it into a per-frame crop path, and FFmpeg crops a 2× recording down to `video.resolution`.

**Architecture:** Capture at device scale 2 via a Chromium launch flag. `CameraRecorder` (runner) appends timestamped `CameraEvent`s; `planCameraPath` (pure) produces `CameraFrame[]`; `buildCameraFilter` (pure) turns frames into an FFmpeg `sendcmd` script plus a `crop,scale` chain that rides in the existing final encode inside `processVideoWithAudio`, which both recording paths (pipeline `RecordingStage` + `AudioMixStage`, and CLI `runVideoScenario`) already call.

**Tech Stack:** TypeScript, Playwright 1.65 (Chromium), ffmpeg-static, Zod v4, Vitest, oxlint/oxfmt, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-14-video-camera-zoom-design.md`

## Global Constraints

- No page mutation for camera purposes: no CSS `zoom`, `transform`, page scale, or scroll for framing.
- No flag, no deprecation, no second engine: the CSS-zoom engine is deleted.
- `percent` range 100–200 in `video.zoom` and `scenes[i].zoom`; `zoom` step `percent` 25–200 (≤100 still means out).
- Capture scale is exactly 2 when the camera can be used in a run, otherwise 1 and unchanged from today.
- Output video is always `video.resolution`.
- No extra encode generation: the camera filter rides in the one final FFmpeg pass.
- Project rules: no code comments unless needed; Zod for runtime shapes; tests mirror `src/` under `test/` with `.test.ts`; pnpm only; CHANGELOG `[Unreleased]` entries in the same change.
- Verification per task: `pnpm lint`, `pnpm build`, `pnpm test` (relevant files), then commit with a focused message.

## Review Focus

1. **Silent run with no trim** (no audio, `span: "full"`): today the file is copied; with the camera it must be encoded (downscaled and cropped). Pinned in Task 6.
2. **Camera mode `off` but a manual `zoom` step exists**: capture scale must still be 2 and the step must render. Pinned in Task 1 and Task 4.
3. **Pointer moving while not zoomed**: no camera motion at all (follow only applies when zoom > 1). Pinned in Task 3.
4. **Target near a frame edge or larger than the crop**: crop is clamped inside the frame and never shows outside pixels. Pinned in Task 3.
5. **Recording shorter than the last event's hold** (demo ends mid-hold): frames stop at the recording duration without error. Pinned in Task 3.

---

### Task 1: Capture at device scale 2

**Files:**

- Create: `src/browser/capture-scale.ts`
- Modify: `src/browser/launcher.ts` (`launchRecordingBrowser`), `src/browser/types.ts` (`BrowserSession`)
- Modify: `src/stages/recording.ts`, `src/video-handler.ts` (cover screenshots: add `scale: "css"`)
- Test: `test/capture-scale.test.ts`, `test/capture-scale.browser.test.ts`

**Interfaces:**

- Produces: `captureScaleFor(config: DemoReelConfig): 1 | 2`; `BrowserSession.captureScale: 1 | 2`

- [ ] **Step 1: Unit tests for `captureScaleFor`**: returns 1 for default config; 2 when `video.zoom.mode` is `"manual"` or `"auto"`; 2 when any scene's `zoom.mode` is not `"off"`; 2 when `mode: "off"` but any step has `action: "zoom"`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm test test/capture-scale.test.ts`.
- [ ] **Step 3: Implement `captureScaleFor`** in `src/browser/capture-scale.ts`.
- [ ] **Step 4: Browser test** `test/capture-scale.browser.test.ts`: `launchRecordingBrowser` with a zoom-enabled 1280×720 config; assert `page.evaluate` gives `[1280, 720, 2]` for `[innerWidth, innerHeight, devicePixelRatio]`, `matchMedia("(max-width: 1300px)").matches === true`, and after `closeSession` the recorded webm probes as 2560×1440. A second case with a default config asserts DPR 1 and 1280×720 video.
- [ ] **Step 5: Implement in `launchRecordingBrowser`** for scale 2: `chromium.launch` args add `--force-device-scale-factor=2` and `--window-size=W,H`; `newContext({ viewport: null, recordVideo: { size: { width: 2W, height: 2H } } })`; then a CDP session on the page sends `Emulation.setDeviceMetricsOverride({ width: W, height: H, deviceScaleFactor: 0, mobile: false })`. Do not pass `viewport: {…}`: Playwright then forces DPR 1 (verified in spike). Scale 1 keeps today's code path exactly. Set `session.captureScale`.
- [ ] **Step 6: Headed gate.** Run the browser test once with `headed: true` (WSLg `DISPLAY=:0` is available). If `innerWidth`/`innerHeight` are not exactly W×H or the video is not 2W×2H, **stop and report to the user** (spec stop-point).
- [ ] **Step 7: Cover screenshots** in `src/stages/recording.ts` and `src/video-handler.ts` pass `scale: "css"` so cover PNGs keep `video.resolution`.
- [ ] **Step 8: Run tests, lint, build; expect PASS.**
- [ ] **Step 9: Commit** `feat(browser): record at device scale 2 when the camera is used`.

### Task 2: Zoom percent capped at 200

**Files:**

- Modify: `src/schemas/config.ts` (`zoomConfigSchema.percent`, `zoomOverrideSchema.percent`), `src/schemas/steps.ts` (`zoomStepSchema.percent`)
- Test: `test/zoom-config.test.ts`

- [ ] **Step 1: Tests**: `video.zoom.percent: 201` rejected; `200` accepted; scene override `percent: 250` rejected; zoom step `percent: 201` rejected, `25` accepted. Error message for 201 mentions `200`. Update the existing "rejects absurd percentages" case to the new bound.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Change `.max(400)` to `.max(200)`** in the three schemas; update `.describe()` text to say 100–200.
- [ ] **Step 4: Run, expect PASS; lint, build.**
- [ ] **Step 5: Commit** `feat(schemas)!: cap zoom percent at 200`.

### Task 3: Pure camera planner

**Files:**

- Create: `src/runner/camera-events.ts` (types only), `src/runner/camera-plan.ts`
- Modify: `src/runner/camera-math.ts` (drop `visualToLocal`, the "serialised by source" comments and constraints, `MAX_PAN_PX_PER_FRAME`; add `MAX_PAN_PX_PER_SECOND = 1800`)
- Test: `test/camera-plan.test.ts`, `test/camera-math.test.ts` (remove `visualToLocal` cases)

**Interfaces:**

- Produces (in `camera-events.ts`):
  ```ts
  export type Rect = { x: number; y: number; width: number; height: number };
  export type CameraEvent =
    | { kind: "settings"; atMs: number; settings: ZoomSettings }
    | { kind: "pointer"; atMs: number; point: Point }
    | { kind: "engage"; atMs: number; zoom: number; rect: Rect | null }
    | { kind: "action"; atMs: number; rect: Rect | null }
    | { kind: "release"; atMs: number };
  export type CameraFrame = { timeMs: number; zoom: number; centre: Point };
  ```
  `atMs` is absolute wall-clock ms; `timeMs` is ms since `originMs`. `centre` and `rect` are viewport CSS px. `zoom` is a factor (1–2).
- Produces (in `camera-plan.ts`):
  `planCameraPath(events: readonly CameraEvent[], options: { originMs: number; durationMs: number; fps: number; viewport: ViewportSize }): CameraFrame[]`: one frame per `1000/fps` ms from 0 up to `durationMs`.

Behaviour (each line is a test in `test/camera-plan.test.ts`, 1280×720, fps 25, settings `{ leadMs: 250, settleMs: 600, deadZone: 0.3 }` unless stated):

- [ ] **Step 1: Write the failing tests**
  - `no events → every frame zoom 1, centre (640,360)`.
  - `engage zoom 1.5 at T with rect centred (900,500)`: frame at `T−250` zoom 1; frame at `T` zoom 1.5 and centre `(900,500)`; zoom strictly increasing between, eased with `easeInOutCubicAt`.
  - `lead clamps at the origin`: engage at `originMs + 100` → frame 0 zoom > 1 is allowed, no negative-time frames, frame at 100 ms has zoom 1.5.
  - `centre clamps inside the frame`: zoom 2, rect at (0,0,10,10) → centre `(320,180)`; rect at (1270,710,10,10) → `(960,540)`.
  - `hold then ease out`: action at `A` → zoom 1.5 through `A+600`; zoom 1 at `A+850`; centre back to `(640,360)` at `A+850`.
  - `ease out has a 200 ms floor`: `leadMs: 0` → zoom 1 at `A+800`, not `A+600`.
  - `close engagements pan instead of bouncing`: action at `A`, next engage at `A+700` zoom 1.5 on another rect → every frame between `A` and `A+700` has zoom ≥ 1.5; centre at `A+700` equals the new target centre.
  - `distant engagements ease out in between`: next engage at `A+2000` → some frame between has zoom 1.
  - `higher zoom wins when panning between shots`: first 1.5, next 2.0 within the window → zoom reaches 2.0 by the second engage.
  - `pointer follow only when zoomed`: pointer events across the frame with no engage → centre stays `(640,360)`.
  - `dead-zone follow`: zoom 2, pointer at the crop's right edge → centre moves right by at most `MAX_PAN_PX_PER_SECOND / fps` per frame; pointer inside the dead zone → no motion.
  - `action rect re-centres`: engage rect centred (900,500), action rect centred (900,300) → centre eases to (900,300) by the action time (≤ `leadMs`).
  - `release eases out over max(leadMs, 200)`.
  - `settings with mode "off" releases`: zoom 1 within `max(leadMs,200)` of the settings event.
  - `settings change mid-run applies to later shots only`: `settleMs` changed to 0 before the second action → second hold ends at its action time.
  - `recording ends mid-hold`: `durationMs` shorter than the hold → last frame time < `durationMs`, no throw.
  - `null rect engage keeps the current centre`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm test test/camera-plan.test.ts`.
- [ ] **Step 3: Implement `planCameraPath`.** Two phases. (a) Build a list of shots from events (`engage` → shot start; `action` → hold until `+settleMs`; `release`/mode-off → end), merging consecutive shots whose ease-out would overlap the next lead-in into one continuous shot at `max(zoom)`. (b) Step frame by frame: zoom from the tween curves; centre = target centre (eased over the tween) when at rest, dead-zone follow from the latest pointer at or before the frame time while the pointer moved since the previous frame, capped per frame; finally clamp the centre so the crop `viewport/zoom` stays inside the viewport.
- [ ] **Step 4: Run, expect PASS; lint, build.**
- [ ] **Step 5: Commit** `feat(runner): pure camera path planner`.

### Task 4: Runner logs camera intent instead of driving the page

**Files:**

- Rewrite: `src/runner/camera.ts` → `CameraRecorder` only (delete the page script, `CameraController`, `ensureCameraOverlay`)
- Modify: `src/runner/steps.ts` (replace `CameraController` use, delete `runPointerGesture` and the `ensureInstalled` calls), `src/runner/index.ts` (`runDemo`), `src/runner/step-simple.ts` (zoom step becomes a no-op outside a recording, with the reason), `src/runner/cursor.ts` (delete zoom compensation and the `__dsh_camera_zoom` listener), `src/runner.ts` barrel, `src/stages/recording.ts`, `src/video-handler.ts` (`runDemo` callers)
- Delete: `test/camera.browser.test.ts`, `test/camera-engine.browser.test.ts`
- Test: rewrite `test/camera-runner.test.ts`; add `test/camera-recorder.test.ts`; update `test/zoom-config.test.ts` (`chainsToNextTarget` cases go: chaining now lives in the planner)

**Interfaces:**

- Consumes: `CameraEvent`, `Rect` (Task 3)
- Produces:

  ```ts
  export class CameraRecorder {
    constructor(settings: ZoomSettings, now?: () => number);
    get auto(): boolean;
    get settings(): ZoomSettings;
    get events(): readonly CameraEvent[];
    updateSettings(settings: ZoomSettings): void;
    pointer(point: Point): void;
    engage(rect: Rect | null, percent?: number): void;
    action(rect: Rect | null): void;
    release(): void;
  }
  export interface RunDemoResult { sceneTimestamps: SceneTimestamp[]; cameraEvents: readonly CameraEvent[] }
  export const runDemo: (page, config, options?) => Promise<RunDemoResult>;
  export const measureRect: (locator: Locator) => Promise<Rect | null>; // prepareLocator + boundingBox
  ```

  `CameraRunContext` becomes `{ camera: CameraRecorder }` (no `nextStep`).

- [ ] **Step 1: `test/camera-recorder.test.ts`** with an injected clock: `updateSettings` logs a `settings` event; `pointer` logs a `pointer` event only when the resolved mode is not `"off"` or a manual engagement is active; `engage(rect, 180)` logs zoom 1.8 and with no percent uses `settings.percent / 100`; `engage` with percent ≤ 100 logs `release`; `auto` is true only for mode `"auto"`.
- [ ] **Step 2: `test/camera-runner.test.ts`** (fake page): an auto-mode click logs `engage` before the first pointer event and `action` after mouse up; a `type` step logs `action` after the last keystroke; `scroll` logs nothing; a `zoom` step with `direction: "out"` logs `release`; a `zoom` step with target logs `engage` with that target's rect; mode `"manual"` click logs no `engage`; **no step calls `page.waitForTimeout` with `leadMs` or `settleMs`**; `runDemo` returns `cameraEvents` and logs a `settings` event at each scene boundary.
- [ ] **Step 3: Run, expect FAIL.**
- [ ] **Step 4: Implement** `CameraRecorder`, `measureRect`, and the runner wiring: `runDemo` creates one recorder, wires `mouseState.onPointerMove = (p) => camera.pointer(p)`, calls `updateSettings(resolveZoom(global, scene.zoom))` at each boundary, and returns `RunDemoResult`. Each auto site in `steps.ts` becomes `if (camera?.auto) camera.engage(await measureRect(target))` before the gesture and `camera?.action(await measureRect(target))` after the interaction. Drag engages on the source. `runStepSimple` zoom: no-op (setup/cleanup browsers are not recorded). Update both `runDemo` callers to read `.sceneTimestamps` and keep `.cameraEvents` for Task 6.
- [ ] **Step 5: Run the full suite, lint, build; expect PASS.** `rg -n "style.zoom|__dsh_camera|ensureCameraOverlay|runGesture" src test` returns nothing.
- [ ] **Step 6: Commit** `refactor(runner)!: log camera intent instead of zooming the page`.

### Task 5: FFmpeg camera filter and one re-encode entry point

**Files:**

- Create: `src/ffmpeg/camera-filter.ts`
- Modify: `src/ffmpeg/utils.ts` (`trimVideo` → `reencodeVideo`; `MergeOptions` and `buildFfmpegArgs` gain `videoFilter`; `mergeAudioVideo` encodes when a `videoFilter` is present even without audio)
- Test: `test/camera-filter.test.ts`, `test/audio-processor.test.ts` (args), `test/camera-filter.integration.test.ts`

**Interfaces:**

- Consumes: `CameraFrame` (Task 3)
- Produces:

  ```ts
  export interface VideoFilter { chain: string; scriptPath?: string }
  export const buildCameraSendcmd: (frames: CameraFrame[], o: { trimStartMs: number; captureScale: 1 | 2; viewport: ViewportSize }) => string;
  export const buildCameraFilter: (o: { scriptPath: string; captureScale: 1 | 2; viewport: ViewportSize }) => VideoFilter;
  export function reencodeVideo(input: string, output: string, o: { trim?: VideoTrim; videoFilter?: VideoFilter }): Promise<void>;
  ```

  Chain: `sendcmd=f=<script>,crop=w=<2W>:h=<2H>:x=0:y=0,scale=<W>:<H>:flags=lanczos` (initial crop = full frame). For scale 1 with no events the chain is `scale=W:H`.

- [ ] **Step 1: Unit tests**: `buildCameraSendcmd` emits one line per frame at or after `trimStartMs`, with time `(timeMs − trimStartMs)/1000` to 3 decimals, of the form `t crop w <cw>, crop h <ch>, crop x <cx>, crop y <cy>;`; values in capture pixels, even integers, `cw = round(2W/zoom)`, with the crop inside `[0, 2W] × [0, 2H]`; frames before the trim are dropped except the last one, which is re-emitted at `0.000`. `buildFfmpegArgs` with a `videoFilter` and narration puts `[0:v]<chain>[v]` into `-filter_complex` and maps `[v]`; without audio it uses `-vf <chain>`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Rename `trimVideo` to `reencodeVideo` and update its call site and tests.
- [ ] **Step 4: Integration test (real ffmpeg)**: generate a 2 s 2560×1440 `testsrc2` clip, apply frames zoom 1 → 2 centred at (320,180) from t=1 s, assert the output is 1280×720 and the pixel at output centre at t=1.5 s matches the source pixel at (640,360) (capture px) within tolerance. Run 10 frames of a slow pan (1 px/frame); assert `crop x` values are monotonic and the encode succeeds.
- [ ] **Step 5: Smoothness check (manual, record result in the task report):** render a 3 s slow pan and zoom and watch it. Stair-stepping visible → stop and report before Task 6.
- [ ] **Step 6: Run, lint, build; commit** `feat(ffmpeg): camera crop filter rendered in the final encode`.

### Task 6: Render the camera in `processVideoWithAudio`

**Files:**

- Modify: `src/video-handler.ts` (`processVideoWithAudio` options; `runVideoScenario` passes the camera track; `VideoResult` carries `recordingStartedAt` and `captureScale` from the session), `src/stages/audio-mix.ts`, `src/stages/recording.ts`, `src/pipeline/context.ts` (`cameraTrack?: CameraTrack`)
- Test: `test/video-handler.test.ts`, `test/stages-recording.test.ts`, `test/camera-timing.browser.test.ts`

**Interfaces:**

- Consumes: `planCameraPath` (Task 3), `RunDemoResult.cameraEvents` (Task 4), `buildCameraSendcmd`/`buildCameraFilter`/`reencodeVideo` (Task 5), `BrowserSession.captureScale` (Task 1)
- Produces: `export interface CameraTrack { events: readonly CameraEvent[]; recordingStartedAt: number; captureScale: 1 | 2; viewport: ViewportSize }`; `processVideoWithAudio(..., options: { timeline?; span?; camera?: CameraTrack })`.

- [ ] **Step 1: Tests (mocked ffmpeg):** with `camera` set and no audio and no trim, `reencodeVideo` is called with a `videoFilter` (no `copyFile`); with a trim, the sendcmd uses `trimStartMs = timeline.preRollMs` (silent) or `timePlan.trim.startMs` (narrated); with narration, `mergeAudioVideo` receives the same filter; with `captureScale: 1` and no events, behaviour is byte-for-byte today's (copy / trim / merge args unchanged).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Plan with `originMs = recordingStartedAt`, `durationMs` = measured recording duration, `fps` 25; write the sendcmd script to `.demo-reel-temp` and delete it afterwards. Both callers build the `CameraTrack`: `RecordingStage` stores it on the context, `AudioMixStage` passes it, and `runVideoScenario` builds it inline.
- [ ] **Step 4: Timing gate, `test/camera-timing.browser.test.ts`:** record a scale-2 page that turns fully red at a moment stamped with `Date.now()`, render through `processVideoWithAudio` with a camera track, and find the first red frame in the output with ffmpeg. Assert `|frameTime − (stamp − recordingStartedAt − trimStartMs)| ≤ 40 ms`. Run it 5 times. Any failure → **stop and report to the user** (spec stop-point).
- [ ] **Step 5: Full suite, lint, build; commit** `feat: render the video camera in the final encode`.

### Task 7: Docs and changelog

**Files:** `README.md` (`video.zoom` section, steps table row), `docs/modules/runner.md`, `docs/modules/ffmpeg.md`, `docs/architecture.md`, `CHANGELOG.md`

- [ ] **Step 1: README:** describe the camera as framing applied to the video, with the page untouched; percent 100–200; 2× capture cost; remove "browser-style" text.
- [ ] **Step 2: Module docs:** replace the `camera.ts` section with `CameraRecorder` → `planCameraPath` → `buildCameraFilter`; add `camera-plan.ts`, `camera-events.ts`, `camera-filter.ts`, `capture-scale.ts` to the file tables.
- [ ] **Step 3: CHANGELOG `[Unreleased]` → `### Changed`:** four concise entries matching the spec's breaking-change list.
- [ ] **Step 4: `pnpm format`, lint; commit** `docs: video camera zoom`.

### Task 8: Before/after comparison video (deliverable, not shipped)

Everything lives in `/tmp/claude-0/s/197387132707/scratchpad/compare/`. Nothing in the repo changes.

- [ ] **Step 1: Fixture site** `site/index.html`: a product-style page with a top nav that collapses to a hamburger below 1000 px, a three-column card grid that drops to one column below 1000 px, a sticky header and a form. At 1280 px with 150% CSS zoom (853 px effective) the old engine crosses both breakpoints; the new one must not. Serve it with `python3 -m http.server`.
- [ ] **Step 2: Demo config** `compare.demo.ts`: 1280×720, `video.zoom: { mode: "auto", percent: 150 }`, scenes: hover the nav, click a card, type into the form, click submit. No narration.
- [ ] **Step 3: "Before" build:** `git -C /root/projects/demo-reel archive main | tar -x -C before/`, then `pnpm install --frozen-lockfile && pnpm build` there, and run its CLI on the config → `before.mp4`.
- [ ] **Step 4: "After" build:** `pnpm build` in the worktree, run its CLI on the same config → `after.mp4`.
- [ ] **Step 5: Side-by-side:** ffmpeg `hstack` (scaled to 960×540 each) with "Before: page zoom" and "After: camera zoom" labels via `drawtext` → `before-after.mp4`. Also keep both originals.
- [ ] **Step 6: Watch it** (extract frames at each zoom moment and look). Confirm that "before" shows the layout changing and "after" shows the same layout magnified. Report the file paths.
