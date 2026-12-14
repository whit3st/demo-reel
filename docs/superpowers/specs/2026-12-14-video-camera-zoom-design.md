# Video camera zoom — design

Status: awaiting approval · 2026-12-14 · supersedes `docs/archive/ZOOM_SUPPORT_PLAN.md`

## Intent

`video.zoom` was meant to be a camera: the recording moves in on the action and
follows the cursor, the way screen-recording tools do it. What shipped in 0.14.0
is browser zoom: CSS `zoom` on `document.documentElement`. That re-lays-out the
page as if the window were smaller (at 150% a 1280px viewport behaves like an
853px one), so responsive breakpoints fire, navs collapse, text re-wraps and
`vw`/`vh` and fixed/sticky elements shift — on every frame of the zoom tween.
The app under demo visibly changes because it is being filmed.

The fix is a real camera: the page renders exactly as it would unzoomed and the
**video frame** is cropped and scaled.

## Goals

- Zooming never changes the page: same layout, breakpoints, scroll and DOM as an
  unzoomed run.
- Every allowed zoom level is sharp: `percent` maximum drops from 400 to 200
  (user decision), matching the 2× capture scale. Above FHD the capture is
  capped at 3840×2160, so 2K zooms past 150% and every 4K zoom upscale
  (user decision, 2026-12-14; see Capture).
- Same authoring surface: `video.zoom` (`mode`, `percent`, `deadZone`,
  `leadMs`, `settleMs`), `scenes[i].zoom` overrides, `{ action: "zoom" }` steps
  with `percent` / `target` / `direction`, layered as today.
- Same camera behaviour as specified for 0.14: ease in on a target, anchor at
  rest, dead-zone follow while the pointer moves, hold `settleMs`, ease out;
  chained actions on the same target stay in one shot; auto mode covers
  click/hover/type/fill/press/select/check/drag and never `scroll`.
- Runs with no camera use cost nothing new.

## Non-goals

- Output resolution above `video.resolution`.
- Camera effects beyond zoom/pan (rotation, motion blur, backgrounds, frames).
- Changing how the cursor overlay looks.

## Anti-goals

- Anything that touches the page to zoom: CSS `zoom`, `transform: scale`, CDP
  page scale, scroll manipulation for framing.
- A second camera engine, a flag or a deprecation path. This is a breaking
  change: the CSS-zoom engine is removed (user decision).
- An extra lossy encode generation on top of the existing trim/merge pass.

## Constraints (verified by spike, 2026-12-14)

- Playwright's `recordVideo` and CDP `Page.startScreencast` both emit frames in
  CSS pixels when DPR comes from `newContext({ deviceScaleFactor: 2 })`: a
  2560×1440 recording contains a 1280×720 picture padded with gray.
- Launching Chromium with `--force-device-scale-factor=2`, `--window-size=W,H`,
  `newContext({ viewport: null, recordVideo: { size: 2W×2H } })` records real
  2× pixels (headless): page reports `innerWidth` 1280, `devicePixelRatio` 2,
  `(max-width: 1300px)` matches; a 3× crop of that recording is crisp. Passing
  `viewport: {…}` instead makes Playwright force DPR back to 1.
- CDP `Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 0 })`
  on top of the launch flag also gives exact CSS dimensions with 2× frames; this
  is the candidate for headed mode, where `--window-size` includes browser
  chrome. Not yet verified headed.
- Playwright encodes VP9 at CRF 8 with bitrate scaled by pixel rate, from JPEG
  q90 frames: quality headroom is fine; encode CPU at 2560×1440 rises ~4×.
- Scene timestamps live on the step clock; `planVideoTime` maps them onto the
  recording (pre-roll offset, scale check, trim). Today that mapping is only
  computed when narration exists.
- Chromium's screencast cannot keep up with very large captures: 2× at 2K
  (5120×2880) delivers ~16 fps and 2× at 4K (7680×4320) ~9 fps. The capture
  is therefore capped at 3840×2160 (see Capture). _(User decision,
  2026-12-14.)_

## Approaches

1. **Post-production camera (chosen).** The runner records camera _intent_ as
   timestamped events; after recording, a pure planner turns them into a
   per-frame crop path and FFmpeg crops and scales the 2× recording to
   `video.resolution`. Page untouched; interactions run at native coordinates;
   the planner knows the future, so zoom-in can start before an action without
   the runner waiting. Cost: 2× capture (CPU, disk) and a filter in the final
   encode.
2. **CSS `transform: scale` on the page.** No reflow, but breaks
   `position: fixed` (transform creates a containing block), fights the app's
   scroll, and still modifies the page. Rejected: violates the first goal.
3. **Keep CSS zoom and fix symptoms.** Reflow is the mechanism itself, not a
   bug in it. Rejected.

Decided with the user: approach 1, higher-resolution capture accepted, old
engine removed outright with no flag or deprecation.

## Design

### Capture

- When the camera can be used in a run — `video.zoom.mode !== "off"`, any scene
  override enabling it, or any `zoom` step — the recording browser launches at
  capture scale `min(2, 3840 / width, 2160 / height)` (flag + window size +
  `viewport: null`, exact viewport enforced as in Constraints) and records at
  that scale × `video.resolution`, rounded to whole pixels. HD and FHD capture
  at 2, 2K at 1.5 (3840×2160), 4K at 1. _(User decision, 2026-12-14: replaces
  the fixed scale 2.)_
- When that scale comes out at 1 (4K), the run keeps the normal 1× launch
  route, still renders the camera (the zoom upscales the capture and is
  softer), and the run reports a one-line warning.
- Otherwise recording is exactly as today (scale 1).
- _(Builder's call)_ Headed mode must work too: it is an existing, supported
  way to run. The first task of the plan is a headed spike of the
  `setDeviceMetricsOverride` route. If it fails, stop and report rather than
  silently recording headed runs at 1×.
- Screenshots (cover, step screenshots, error screenshots) keep their current
  pixel size at any capture scale (`scale: "css"`).

### Camera events (runner)

The runner no longer talks to the page about the camera. It appends events to
an in-memory camera log, stamped on the step clock:

- `pointer` — every synthetic pointer position (existing `onPointerMove` feed).
- `engage` — a camera engagement: zoom level, target rect (viewport CSS px,
  from `boundingBox()` when the step starts) or none (hold current centre),
  and whether it was auto or a `zoom` step.
- `action` — the moment the interaction lands on the target (used for
  `settleMs` and chaining).
- `release` — `direction: "out"` steps, mode changes to `off`, scene ends that
  drop the camera.
- `settings` — resolved zoom settings whenever a scene override changes them.

The runner adds no camera waits: `leadMs`/`settleMs` are realised in the
picture by the planner, not by sleeping. Gesture locking, anchor tracking,
re-install after navigation and the cursor overlay's zoom compensation all go
away because nothing in the page changes.

### Planner (pure)

`planCameraPath(events, settings, { fps, viewport }) → CameraFrame[]` where a
frame is `{ timeMs, zoom, centre }` in viewport CSS px. Pure, unit-tested, and
the home of the existing `camera-math.ts` arithmetic (dead zone, pan cap per
frame, easing). Behaviour:

- Ease from current zoom to the engage level over `leadMs`, ending when the
  pointer starts moving to the target (starting earlier in the video, clamped
  at the start of the recording), centring the target rect.
- While the pointer moves, dead-zone follow with capped per-frame pan; at rest,
  hold the anchor.
- An auto shot holds the anchor from its engagement until its `action`, and
  resumes dead-zone follow only once the pointer is inside that shot's zoomed
  crop, so the frame never swings toward where the pointer started (0.14
  behaviour). _(User decision, 2026-12-14.)_
- After `action`, hold `settleMs`, then ease out over `leadMs` (min 200 ms, as
  today) — unless the next engagement targets the same element (chain).
- The crop window is always clamped inside the frame; zoom 1 means full frame.
- _(Builder's call)_ When the next engagement — on any target — begins before
  the current hold-and-ease-out would finish, the camera pans straight to the
  new target at the higher of the two zoom levels instead of easing out and
  back in. This extends 0.14's "no bouncing between back-to-back actions" from
  same-target chains to every close pair. Ease-out happens only when the gap is
  long enough to finish it.
- _(Builder's call)_ Framing is in viewport coordinates, like a physical
  camera over a screen. The target rect is measured after Playwright's
  scroll-into-view, at engagement, and again at `action`; the planner eases
  between the two samples. No continuous per-frame element tracking: content
  that scrolls under a held manual zoom scrolls through the shot.

### Render

- Camera events are stamped with absolute wall-clock time (`Date.now()`) and
  placed in the video as `atMs − recordingStartedAt − trimStartMs`. The
  recorder's own start stamp is the origin, not the narration
  `VideoTimeMapping`: the CLI path (`runVideoScenario`) never computes that
  mapping, and the recording already tracks the wall clock to well under a
  percent. _(Amended 2026-12-14 during planning.)_
- _(Builder's call)_ That clock is accurate enough. An integration test must
  pin it: a visible marker painted at a logged time appears in the encoded
  video within one frame (40 ms at 25 fps) of the computed time. If that
  fails, stop and revisit the time source before building the render pass on
  it.
- The crop/scale filter rides in the existing final FFmpeg invocation
  (`mergeAudioVideo` / `trimVideo`); when neither runs today (no audio, no
  trim) a camera run still gets one encode. Always downscale to
  `video.resolution`.
- Pans must look smooth: no visible stair-stepping on slow pans at 2× capture.

### Removed

`src/runner/camera.ts` page script and `CameraController` page API, CSS zoom
compensation in `cursor.ts`, gesture-suppression plumbing in `steps.ts`, the
CSS-zoom browser tests (`test/camera.browser.test.ts`,
`test/camera-engine.browser.test.ts`) and README/docs text describing
browser-style zoom.

### Breaking changes (CHANGELOG `Changed`)

- Zoom no longer reflows the page; framing is applied to the video.
- Runs with the camera record at up to 2× (capped at 3840×2160) and take
  longer to encode.
- Camera timing no longer adds wall-clock time to steps, so camera runs get
  shorter (narration sync already reconciles against measured time).
- `percent` accepts 100–200 (was 100–400) in `video.zoom`, `scenes[i].zoom`
  and `zoom` steps; configs above 200 fail validation with a clear message.

## Left to the builder

- FFmpeg mechanism for a time-varying crop (`sendcmd` + `crop` + `scale`,
  `zoompan`, or other), chosen by measured smoothness and encode time.
- Module and file layout for the event log and planner, following `src/runner`
  and `src/ffmpeg` conventions.
- How the scale-2 launch is threaded through `launchRecordingBrowser` and the
  browser pool.
- Test split: planner as pure unit tests; one real-browser test pinning the
  capture-scale constraint; one FFmpeg integration test on a short clip.
