import { mkdir, unlink, rmdir, writeFile as fsWriteFile, readFile, copyFile } from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import type { Browser, BrowserContext, Page } from "playwright";
import type { DemoReelConfig, AuthConfig, AuthBehaviorConfig, VideoSpan } from "./schemas.js";
import { runDemo, runSteps, runStepSimple, type SceneTimestamp } from "./runner.js";
import { motionPresets, typingPresets, timingPresets } from "./presets.js";
import {
  mergeAudioVideo,
  resolveAudioPaths,
  type AudioConfig,
  type NarrationPlacement,
} from "./audio-processor.js";
import { narrationManifestSchema } from "./narration-manifest.js";
import {
  measureMediaDurationMs,
  reencodeVideo,
  tempName,
  type ReencodeOptions,
  type VideoTrim,
} from "./ffmpeg/utils.js";
import { buildCameraFilter, buildCameraSendcmd, type VideoFilter } from "./ffmpeg/camera-filter.js";
import { planCameraPath } from "./runner/camera-plan.js";
import type { CameraEvent } from "./runner/camera-events.js";
import type { ViewportSize } from "./runner/camera-math.js";
import {
  loadSession,
  saveSession,
  clearSession,
  clearBrowserSession,
  resolveSessionBaseDir,
  validateSession,
  captureSession,
  restoreSession,
} from "./auth.js";
import {
  placeNarrationClips,
  planVideoTime,
  resolveNarrationOverlaps,
  sceneToVideoMs,
  type RecordingTimeline,
  type VideoTimeMapping,
} from "./narration-placement.js";

export interface VideoResult {
  page: Page;
  context: BrowserContext;
  browser: Browser;
  tempVideoPath: string;
  captureScale: number;
  recordingStartedAt?: number;
  /** Detaches the SIGINT cleanup target opened with this browser. */
  unregisterCleanup?: () => void;
}

// Default behavior settings
const DEFAULT_BEHAVIOR: Required<AuthBehaviorConfig> = {
  autoReauth: true,
  forceReauth: false,
  clearInvalid: true,
};

/**
 * Handle authentication flow - check session, validate, login if needed
 */
export async function handleAuth(
  context: BrowserContext,
  page: Page,
  authConfig: AuthConfig,
  configPath: string,
  verbose?: boolean,
): Promise<boolean> {
  const configDir = resolveSessionBaseDir(configPath);
  const behavior = { ...DEFAULT_BEHAVIOR, ...authConfig.behavior };
  const { storage, validate, loginSteps } = authConfig;

  // Force reauth if requested
  if (behavior.forceReauth) {
    if (verbose) {
      console.log("→ Force re-authentication requested");
    }
    await clearSession(storage.name, configDir);
  }

  // Try to load existing session
  const existingSession = await loadSession(storage.name, configDir);

  if (existingSession && !behavior.forceReauth) {
    if (verbose) {
      console.log("→ Found saved session, validating...");
    }

    // Restore session to browser
    await restoreSession(context, page, existingSession, storage);

    // Validate session by checking protected URL
    const isValid = await validateSession(page, validate, verbose);

    if (isValid) {
      if (verbose) {
        console.log("✓ Session is valid");
      }
      return true;
    }

    // Session is invalid
    if (verbose) {
      console.log("✗ Session is invalid or expired");
    }

    if (behavior.clearInvalid) {
      await clearSession(storage.name, configDir);
      // Clear the BROWSER as well, not just the file. The restored session
      // carries IdP cookies alongside the app's, and they expire separately —
      // leaving a live IdP cookie makes the login steps below complete silently
      // via SSO, so whichever field they wait for never renders.
      await clearBrowserSession(context, page);
      if (verbose) {
        console.log("→ Cleared invalid session (file + browser state)");
      }
    }
  }

  // No valid session - run login steps
  if (verbose) {
    console.log("→ Running login steps...");
  }

  // Run each login step
  for (const step of loginSteps) {
    await runStepSimple(page, step);
  }

  // Validate login was successful
  const loginSuccess = await validateSession(page, validate, verbose);

  if (!loginSuccess) {
    throw new Error("Login failed: could not find success indicator after login steps");
  }

  if (verbose) {
    console.log("✓ Login successful");
  }

  // Capture and save session
  const sessionData = await captureSession(context, storage);
  await saveSession(sessionData, configDir);

  if (verbose) {
    const storageTypes = storage.types.join(", ");
    console.log(`✓ Saved session (${storageTypes})`);
  }

  return true;
}

import {
  launchBrowser as _launchBrowser,
  launchRecordingBrowser as _launchRecordingBrowser,
  closeSession as _closeSession,
} from "./browser/launcher.js";
import { registerSessionCleanup } from "./browser/cleanup.js";
import type { BrowserSession } from "./browser/types.js";

export async function startBrowser(
  config: DemoReelConfig,
  headed: boolean = false,
): Promise<VideoResult> {
  const session = await _launchBrowser(config, headed);

  return {
    page: session.page,
    context: session.context,
    browser: session.browser,
    tempVideoPath: "",
    captureScale: session.captureScale,
    unregisterCleanup: registerSessionCleanup(session),
  };
}

export async function startRecording(
  config: DemoReelConfig,
  headed: boolean = false,
): Promise<VideoResult> {
  const session = await _launchRecordingBrowser(config, headed);

  return {
    page: session.page,
    context: session.context,
    browser: session.browser,
    tempVideoPath: "",
    captureScale: session.captureScale,
    recordingStartedAt: session.recordingStartedAt,
    unregisterCleanup: registerSessionCleanup(session),
  };
}

async function closeVideoResult(result: VideoResult): Promise<void> {
  result.unregisterCleanup?.();
  result.unregisterCleanup = undefined;
  await result.context.close().catch((error: unknown) => {
    console.warn(
      `Warning: failed to close browser context: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  await result.browser.close().catch((error: unknown) => {
    console.warn(
      `Warning: failed to close browser: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

export async function stopRecording(
  result: VideoResult,
  saveSessionFn?: () => Promise<void>,
): Promise<string> {
  result.unregisterCleanup?.();
  result.unregisterCleanup = undefined;

  const session: BrowserSession = {
    page: result.page,
    context: result.context,
    browser: result.browser,
    isRecording: true,
    captureScale: result.captureScale,
  };

  const tempVideoPath = await _closeSession(session, saveSessionFn);

  if (!tempVideoPath) {
    throw new Error("No video was recorded");
  }

  return tempVideoPath;
}

// Re-exported so pipeline context and callers keep one import site.
export type { RecordingTimeline, VideoTimeMapping } from "./narration-placement.js";

export interface CameraTrack {
  events: readonly CameraEvent[];
  recordingStartedAt: number;
  captureScale: number;
  viewport: ViewportSize;
  fps: number;
}

type RecordedDuration = { ms: number } | { error: unknown };

type CameraEncodeOptions = Pick<ReencodeOptions, "videoFilter">;

interface CameraRender {
  videoFilter: VideoFilter;
  scriptPath?: string;
}

interface CameraPlan {
  render?: CameraRender;
  warnings: string[];
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const durationProbe = (videoPath: string): (() => Promise<RecordedDuration>) => {
  let probe: Promise<RecordedDuration> | undefined;
  return () =>
    (probe ??= measureMediaDurationMs(videoPath).then(
      (ms) => ({ ms }),
      (error: unknown) => ({ error }),
    ));
};

const zooms = (camera: CameraTrack): boolean =>
  camera.events.some((event) => event.kind === "engage");

const UPSCALE_WARNING =
  "Camera zoom is upscaled: capture is capped at 3840x2160, so at this resolution zoomed shots look softer";

async function planCameraRender(
  camera: CameraTrack | undefined,
  recordedDuration: () => Promise<RecordedDuration>,
  trimStartMs: number,
): Promise<CameraPlan> {
  if (camera === undefined) return { warnings: [] };
  const { captureScale, viewport } = camera;
  const downscale: CameraRender | undefined =
    captureScale > 1 ? { videoFilter: buildCameraFilter({ captureScale, viewport }) } : undefined;
  if (!zooms(camera)) return { render: downscale, warnings: [] };

  const recorded = await recordedDuration();
  if ("error" in recorded) {
    return {
      render: downscale,
      warnings: [
        `Could not measure recorded video duration, camera zoom not rendered: ${errorMessage(recorded.error)}`,
      ],
    };
  }

  const frames = planCameraPath(camera.events, {
    originMs: camera.recordingStartedAt,
    durationMs: recorded.ms,
    fps: camera.fps,
    viewport,
  });
  const tempDir = join(process.cwd(), ".demo-reel-temp");
  const scriptPath = join(tempDir, tempName("camera", ".txt"));
  await mkdir(tempDir, { recursive: true });
  await fsWriteFile(
    scriptPath,
    buildCameraSendcmd(frames, { trimStartMs, captureScale, viewport }),
    "utf-8",
  );
  return {
    render: {
      videoFilter: buildCameraFilter({ scriptPath, captureScale, viewport }),
      scriptPath,
    },
    warnings: captureScale > 1 ? [] : [UPSCALE_WARNING],
  };
}

const cleanupWarning = (scriptPath: string, error: unknown): string =>
  `Could not remove camera script ${scriptPath}: ${errorMessage(error)}`;

async function encodeWithCamera<T>(
  render: CameraRender | undefined,
  encode: (options: CameraEncodeOptions) => Promise<T>,
): Promise<{ value: T; warnings: string[] }> {
  const scriptPath = render?.scriptPath;
  const options: CameraEncodeOptions = render ? { videoFilter: render.videoFilter } : {};
  if (scriptPath === undefined) return { value: await encode(options), warnings: [] };

  let value: T;
  try {
    value = await encode(options);
  } catch (error) {
    await unlink(scriptPath).catch((cleanupError: unknown) => {
      console.warn(`Warning: ${cleanupWarning(scriptPath, cleanupError)}`);
    });
    throw error;
  }
  try {
    await unlink(scriptPath);
    return { value, warnings: [] };
  } catch (cleanupError) {
    return { value, warnings: [cleanupWarning(scriptPath, cleanupError)] };
  }
}

async function planSilentTrim(
  recordedDuration: () => Promise<RecordedDuration>,
  timeline: RecordingTimeline,
): Promise<{ trim?: VideoTrim; warnings: string[] }> {
  const recorded = await recordedDuration();
  if ("error" in recorded) {
    return {
      warnings: [
        `Could not measure recorded video duration, recording not trimmed: ${errorMessage(recorded.error)}`,
      ],
    };
  }
  const durationMs = recorded.ms - timeline.preRollMs - timeline.tailMs;
  return durationMs > 0
    ? { trim: { startMs: timeline.preRollMs, durationMs }, warnings: [] }
    : { warnings: [] };
}

export async function processVideoWithAudio(
  tempVideoPath: string,
  outputPath: string,
  audio: AudioConfig | undefined,
  configPath: string,
  sceneTimestamps: SceneTimestamp[],
  narrationSyncMode: string = "auto",
  options: { timeline?: RecordingTimeline; span?: VideoSpan; camera?: CameraTrack } = {},
): Promise<{
  finalPath: string;
  narrationPlacements: NarrationPlacement[];
  warnings: string[];
  videoTime: VideoTimeMapping;
}> {
  // Ensure output directory exists
  await mkdir(dirname(outputPath), { recursive: true });
  const warnings: string[] = [];
  const recordedDuration = durationProbe(tempVideoPath);

  let videoTime: VideoTimeMapping = { originMs: 0, scale: 1 };
  // Explicit opt-in rather than a default here: the policy lives in the schema
  // (`video.span`, default "scenes"), and a caller that says nothing should get
  // the recording it handed over. Trimming also needs the scenes to have been
  // located inside the recording — `span` alone cannot say where to cut.
  const trimTimeline = options.span === "scenes" ? options.timeline : undefined;
  const trimming = trimTimeline !== undefined;

  if (!audio || (!audio.narration && !audio.narrationManifest && !audio.background)) {
    // No audio to mix. mergeAudioVideo would return the input untouched here,
    // so a trim has to be its own pass or `span` would silently do nothing for
    // silent runs.
    const trimPlan = trimTimeline
      ? await planSilentTrim(recordedDuration, trimTimeline)
      : { warnings: [] };
    const { trim } = trimPlan;
    const camera = await planCameraRender(options.camera, recordedDuration, trim?.startMs ?? 0);
    warnings.push(...trimPlan.warnings, ...camera.warnings);
    if (!trim && !camera.render) {
      await copyFile(tempVideoPath, outputPath);
      return { finalPath: outputPath, narrationPlacements: [], warnings, videoTime };
    }
    const encoded = await encodeWithCamera(camera.render, (filter) =>
      reencodeVideo(tempVideoPath, outputPath, { ...(trim ? { trim } : {}), ...filter }),
    );
    warnings.push(...encoded.warnings);
    return { finalPath: outputPath, narrationPlacements: [], warnings, videoTime };
  }

  const configDir = dirname(configPath);
  const resolvedAudio = resolveAudioPaths(audio, configDir) ?? {};
  let narrationPlacements: NarrationPlacement[] = [];
  let trim: VideoTrim | undefined;

  if (resolvedAudio.narrationManifest) {
    const manifestPath = resolvedAudio.narrationManifest;
    try {
      const rawManifest = await readFile(manifestPath, "utf-8");
      const manifest = narrationManifestSchema.parse(JSON.parse(rawManifest));

      // Scene timestamps come off the STEP clock — elapsed time the runner
      // measured while driving the page, starting at zero with the first scene.
      // The recording starts earlier than that: `recordVideo` attaches when the
      // context is created, and `handleAuth` then navigates and waits for the
      // app inside it. The two clocks therefore share a UNIT but not an ORIGIN.
      //
      // When the pipeline reports where the scenes sit (`timeline`), place cues
      // at `preRoll + sceneStart` and use what is left over as a genuine scale
      // check. Without it, fall back to the whole-recording ratio — which is
      // the best guess available, but treats a constant head offset as a
      // stretch and so drags early cues ahead of the picture. The arithmetic
      // itself lives in narration-placement.ts so it can be tested without I/O.
      const stepClockMs = sceneTimestamps.reduce((max, scene) => Math.max(max, scene.endMs), 0);
      const recorded = await recordedDuration();

      const timePlan = planVideoTime({
        ...("error" in recorded
          ? { measurementFailed: true, measurementError: recorded.error }
          : { recordedMs: recorded.ms }),
        stepClockMs,
        timeline: options.timeline,
        trimming,
      });
      videoTime = timePlan.mapping;
      trim = timePlan.trim;
      warnings.push(...timePlan.warnings);

      const placed = placeNarrationClips(
        manifest.clips.map((clip) => ({
          sceneIndex: clip.sceneIndex,
          narration: clip.narration,
          clipPath: resolve(dirname(manifestPath), clip.filePath),
          audioDurationMs: clip.audioDurationMs,
        })),
        sceneTimestamps,
        videoTime,
        resolvedAudio.narrationDelay ?? 0,
      );
      narrationPlacements = placed.placements;
      warnings.push(...placed.warnings);
    } catch (error) {
      warnings.push(
        `Failed to load narration manifest: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Outside the try: strict mode must reject the run, not become a warning.
    const overlaps = resolveNarrationOverlaps(narrationPlacements, narrationSyncMode);
    narrationPlacements = overlaps.placements;
    warnings.push(...overlaps.warnings);
  }

  const camera = await planCameraRender(options.camera, recordedDuration, trim?.startMs ?? 0);
  warnings.push(...camera.warnings);
  const encoded = await encodeWithCamera(camera.render, (filter) =>
    mergeAudioVideo({
      ...(trim ? { trim } : {}),
      ...filter,
      videoPath: tempVideoPath,
      outputPath,
      audio: {
        ...resolvedAudio,
        narrationPlacements: narrationPlacements.length > 0 ? narrationPlacements : undefined,
      },
    }),
  );
  warnings.push(...encoded.warnings);
  const finalPath = encoded.value;

  return { finalPath, narrationPlacements, warnings, videoTime };
}

// --- Subtitle and metadata generation ---

export interface SubtitleCue {
  narration: string;
  startMs: number;
  endMs: number;
  isIntro: boolean;
}

/**
 * Build subtitle cues. When audio is present, use the narrationDelay + audio durations
 * so subtitles sync with the voiceover. Otherwise fall back to recording timestamps.
 */
export function buildSubtitleCues(
  sceneTimestamps: SceneTimestamp[],
  config: DemoReelConfig,
): SubtitleCue[] {
  // If we have audio with a timed script, compute subtitle timing from audio offsets
  if (config.audio?.narration && config.scenes) {
    const narrationDelay = config.audio.narrationDelay ?? 0;
    let audioOffset = narrationDelay;

    return sceneTimestamps.map((scene) => {
      // Estimate audio duration from the recording scene duration as fallback
      // The actual audio segment duration would be ideal, but we use the scene gap
      const sceneDurationMs = scene.endMs - scene.startMs;
      const cue: SubtitleCue = {
        narration: scene.narration,
        startMs: audioOffset,
        endMs: audioOffset + sceneDurationMs,
        isIntro: scene.isIntro,
      };
      audioOffset = cue.endMs;
      return cue;
    });
  }

  // No audio — use recording timestamps directly
  return sceneTimestamps.map((scene) => ({
    narration: scene.narration,
    startMs: scene.startMs,
    endMs: scene.endMs,
    isIntro: scene.isIntro,
  }));
}

/**
 * Build subtitle cues from exact narration placement when available.
 */
export function buildSubtitleCuesWithNarrationPlacements(
  sceneTimestamps: SceneTimestamp[],
  config: DemoReelConfig,
  narrationPlacements: NarrationPlacement[],
  videoTime?: VideoTimeMapping,
): SubtitleCue[] {
  if (narrationPlacements.length === 0) {
    return buildSubtitleCues(sceneTimestamps, config);
  }

  const placementByScene = new Map(
    narrationPlacements.map((placement) => [placement.sceneIndex, placement]),
  );
  return sceneTimestamps.map((scene) => {
    const placement = placementByScene.get(scene.sceneIndex);
    if (!placement) {
      // No clip for this scene, so fall back to when it was on screen — which
      // has to be converted, since placements are already on the video's clock
      // and a subtitle file cannot mix the two.
      const toVideo = (ms: number) => (videoTime ? sceneToVideoMs(videoTime, ms) : ms);
      return {
        narration: scene.narration,
        startMs: toVideo(scene.startMs),
        endMs: toVideo(scene.endMs),
        isIntro: scene.isIntro,
      };
    }

    return {
      narration: scene.narration,
      startMs: placement.startMs,
      endMs: placement.endMs,
      isIntro: scene.isIntro,
    };
  });
}

export function formatTimecode(ms: number, separator: string): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const millis = ms % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${separator}${String(millis).padStart(3, "0")}`;
}

export function generateSRT(cues: SubtitleCue[]): string {
  return cues
    .map((cue, i) => {
      const start = formatTimecode(cue.startMs, ",");
      const end = formatTimecode(cue.endMs, ",");
      return `${i + 1}\n${start} --> ${end}\n${cue.narration}\n`;
    })
    .join("\n");
}

export function generateVTT(cues: SubtitleCue[]): string {
  const lines = cues
    .map((cue) => {
      const start = formatTimecode(cue.startMs, ".");
      const end = formatTimecode(cue.endMs, ".");
      return `${start} --> ${end}\n${cue.narration}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${lines}`;
}

export function generateMetadata(
  sceneTimestamps: SceneTimestamp[],
  subtitleCues: SubtitleCue[],
  videoPath: string,
  videoTime?: VideoTimeMapping,
) {
  // Visual times are read as positions in the finished file. On the step clock
  // they are short by however long the recording ran before the first scene, so
  // anything seeking by them lands on the wrong frame.
  const toVideo = (ms: number) => (videoTime ? sceneToVideoMs(videoTime, ms) : ms);

  const scenes = sceneTimestamps.map((t, i) => ({
    index: t.sceneIndex,
    narration: t.narration,
    isIntro: t.isIntro,
    // Visual timing (when things happen on screen)
    visualStartMs: toVideo(t.startMs),
    visualEndMs: toVideo(t.endMs),
    // Audio timing (when narration is heard) — from subtitles, already placed
    // on the video's clock by processVideoWithAudio.
    audioStartMs: subtitleCues[i]?.startMs ?? toVideo(t.startMs),
    audioEndMs: subtitleCues[i]?.endMs ?? toVideo(t.endMs),
  }));

  const introScene = scenes.find((s) => s.isIntro);
  const lastScene = scenes[scenes.length - 1];

  return {
    video: basename(videoPath),
    scenes,
    introEndMs: introScene ? introScene.visualEndMs : null,
    totalDurationMs: lastScene ? lastScene.visualEndMs : 0,
  };
}

function stripDelaysForDryRun(steps: DemoReelConfig["steps"]): DemoReelConfig["steps"] {
  return steps
    .filter((step) => step.action !== "wait")
    .map((step) => {
      const stripped = { ...step } as Record<string, unknown>;
      for (const key of ["delayAfterMs", "delayBeforeMs", "delayMs"]) {
        if (key in stripped) {
          stripped[key] = 0;
        }
      }
      return stripped;
    }) as DemoReelConfig["steps"];
}

export async function runVideoScenario(
  config: DemoReelConfig,
  outputPath: string,
  configPath: string,
  options: {
    verbose?: boolean;
    dryRun?: boolean;
    headed?: boolean;
  } = {},
): Promise<string> {
  const { verbose, dryRun, headed } = options;

  if (dryRun) {
    const dryConfig = {
      ...config,
      motion: motionPresets.instant,
      typing: typingPresets.instant,
      timing: { ...timingPresets.instant, narrationSyncMode: "off" as const },
      steps: stripDelaysForDryRun(config.steps),
      preSteps: config.preSteps ? stripDelaysForDryRun(config.preSteps) : undefined,
      postSteps: config.postSteps ? stripDelaysForDryRun(config.postSteps) : undefined,
    };

    const startTime = Date.now();

    const browser = await startBrowser(dryConfig, headed);

    try {
      if (config.auth) {
        if (verbose) {
          console.log("→ Authenticating...");
        }
        await handleAuth(browser.context, browser.page, config.auth, configPath, verbose);
      }

      if (config.preSteps && config.preSteps.length > 0) {
        if (verbose) {
          console.log("Running pre-steps...");
        }
        await runSteps(browser.page, config.preSteps, {
          tolerant: true,
          verbose,
          label: "setup",
        });
      }

      if (verbose) {
        console.log("Running scenes...\n");
      }

      const { sceneTimestamps } = await runDemo(browser.page, dryConfig);

      if (sceneTimestamps.length > 0) {
        console.log("Scene results:");
        for (const ts of sceneTimestamps) {
          const duration = ((ts.endMs - ts.startMs) / 1000).toFixed(1);
          const label = ts.narration
            ? ts.narration.length > 60
              ? `${ts.narration.slice(0, 60)}...`
              : ts.narration
            : "(no narration)";
          console.log(`  scene ${ts.sceneIndex}: ${duration}s — ${label}`);
        }
      }

      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(`\n✓ All steps passed (${duration}s)`);

      if (config.postSteps && config.postSteps.length > 0) {
        if (verbose) {
          console.log("Running post-steps...");
        }
        await runSteps(browser.page, config.postSteps, {
          tolerant: true,
          verbose,
          label: "post",
        });
        if (verbose) {
          console.log("✓ Post-steps complete");
        }
      }
    } catch (error) {
      console.error(`\n✗ Failed: ${error instanceof Error ? error.message : String(error)}`);

      if (config.postSteps && config.postSteps.length > 0) {
        try {
          if (verbose) {
            console.log("Running post-steps (error cleanup)...");
          }
          await runSteps(browser.page, config.postSteps, {
            tolerant: true,
            verbose,
            label: "post",
          });
        } catch (error) {
          // Ignore post-step errors during error cleanup
          console.warn(
            `Warning: post-steps failed during error cleanup: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      await closeVideoResult(browser);

      throw error;
    }

    await closeVideoResult(browser);

    return outputPath;
  }

  const startTime = Date.now();

  // Run auth + preSteps in a separate browser BEFORE recording starts
  const hasPreWork = config.auth || (config.preSteps && config.preSteps.length > 0);
  if (hasPreWork) {
    if (verbose) {
      console.log("Starting browser for setup (no recording)...");
    }

    const setupBrowser = await startBrowser(config, headed);

    try {
      if (config.auth) {
        await handleAuth(setupBrowser.context, setupBrowser.page, config.auth, configPath, verbose);
      }

      if (config.preSteps && config.preSteps.length > 0) {
        if (verbose) {
          console.log("Running pre-steps...");
        }
        await runSteps(setupBrowser.page, config.preSteps, {
          tolerant: true,
          verbose,
          label: "setup",
        });
      }
    } finally {
      await closeVideoResult(setupBrowser);
    }
  }

  if (verbose) {
    console.log("Starting browser and recording...");
  }

  const recording = await startRecording(config, headed);
  const coverPath = join(
    process.cwd(),
    ".demo-reel-temp",
    `cover-${process.pid}-${Date.now()}.png`,
  );
  let coverCaptured = false;

  try {
    if (config.auth) {
      if (verbose) {
        console.log("Restoring session for recording...");
      }
      await handleAuth(recording.context, recording.page, config.auth, configPath, verbose);
    }

    if (verbose) {
      console.log("Running demo scenario...");
    }

    await mkdir(join(process.cwd(), ".demo-reel-temp"), { recursive: true });
    const demo = await runDemo(recording.page, config, {
      captureCover: async () => {
        if (coverCaptured) throw new Error("Only one cover action is allowed per config");
        coverCaptured = true;
        await recording.page.screenshot({
          path: coverPath,
          animations: "disabled",
          scale: "css",
          caret: "hide",
        });
      },
    });
    const { sceneTimestamps } = demo;

    if (verbose) {
      console.log("Stopping recording...");
      if (sceneTimestamps.length > 0) {
        console.log(`Tracked ${sceneTimestamps.length} scene(s)`);
      }
    }

    // Prepare session save function if auth is configured
    const saveSessionFn = config.auth
      ? async () => {
          const configDir = resolveSessionBaseDir(configPath);
          const sessionData = await captureSession(recording.context, config.auth!.storage);
          await saveSession(sessionData, configDir);
          if (verbose) {
            console.log("✓ Saved session state");
          }
        }
      : undefined;

    const tempVideoPath = await stopRecording(recording, saveSessionFn);
    const camera: CameraTrack | undefined =
      recording.recordingStartedAt === undefined
        ? undefined
        : {
            events: demo.cameraEvents,
            recordingStartedAt: recording.recordingStartedAt,
            captureScale: recording.captureScale,
            viewport: config.video.resolution,
            fps: config.video.fps,
          };

    if (verbose) {
      if (config.audio?.narration || config.audio?.background) {
        console.log("Mixing audio...");
      } else {
        console.log("Finalizing video...");
      }
    }

    const processedVideo = await processVideoWithAudio(
      tempVideoPath,
      outputPath,
      config.audio,
      configPath,
      sceneTimestamps,
      config.timing?.narrationSyncMode ?? "auto",
      { camera },
    );
    const { finalPath, narrationPlacements, warnings } = processedVideo;

    if (coverCaptured) {
      const finalCoverPath = finalPath.replace(/\.[^.]+$/, ".png");
      await copyFile(coverPath, finalCoverPath);
      if (verbose) console.log(`✓ Cover: ${finalCoverPath}`);
    }

    // Clean up temp video file and directory
    try {
      await unlink(tempVideoPath);
      if (coverCaptured) await unlink(coverPath);
      const tempDir = join(process.cwd(), ".demo-reel-temp");
      await rmdir(tempDir).catch((error: unknown) => {
        console.warn(
          `Warning: failed to remove temp directory ${tempDir}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    } catch (error) {
      // Ignore cleanup errors
      console.warn(
        `Warning: failed to clean up temp video files: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    for (const warning of warnings) {
      console.warn(`Warning: ${warning}`);
    }

    // Generate subtitles and metadata if scene timestamps are available
    if (sceneTimestamps.length > 0) {
      const basePath = finalPath.replace(/\.[^.]+$/, "");

      const subtitleCues = buildSubtitleCuesWithNarrationPlacements(
        sceneTimestamps,
        config,
        narrationPlacements,
      );

      const srt = generateSRT(subtitleCues);
      await fsWriteFile(`${basePath}.srt`, srt, "utf-8");

      const vtt = generateVTT(subtitleCues);
      await fsWriteFile(`${basePath}.vtt`, vtt, "utf-8");

      const meta = generateMetadata(sceneTimestamps, subtitleCues, finalPath);
      await fsWriteFile(`${basePath}.meta.json`, JSON.stringify(meta, null, 2), "utf-8");

      if (verbose) {
        console.log(`✓ Subtitles: ${basePath}.srt, ${basePath}.vtt`);
        console.log(`✓ Metadata: ${basePath}.meta.json`);
      }
    }

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);

    console.log(`✓ Video created (${duration}s) → ${finalPath}`);

    // Run post-steps (cleanup) in a fresh browser
    if (config.postSteps && config.postSteps.length > 0) {
      if (verbose) {
        console.log("Running post-steps...");
      }
      const postBrowser = await startBrowser(config, headed);
      try {
        if (config.auth) {
          await handleAuth(postBrowser.context, postBrowser.page, config.auth, configPath, verbose);
        }
        await runSteps(postBrowser.page, config.postSteps, {
          tolerant: true,
          verbose,
          label: "post",
        });
        if (verbose) {
          console.log("✓ Post-steps complete");
        }
      } finally {
        await closeVideoResult(postBrowser);
      }
    }

    return finalPath;
  } catch (error) {
    // Clean up on error — still try to run postSteps for cleanup
    await closeVideoResult(recording);

    if (config.postSteps && config.postSteps.length > 0) {
      try {
        if (verbose) {
          console.log("Running post-steps (error cleanup)...");
        }
        const postBrowser = await startBrowser(config, headed);
        try {
          if (config.auth) {
            await handleAuth(
              postBrowser.context,
              postBrowser.page,
              config.auth,
              configPath,
              verbose,
            );
          }
          await runSteps(postBrowser.page, config.postSteps, {
            tolerant: true,
            verbose,
            label: "post",
          });
        } finally {
          await closeVideoResult(postBrowser);
        }
      } catch (error) {
        // Ignore post-step errors during error cleanup
        console.warn(
          `Warning: post-steps failed during error cleanup: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    throw error;
  }
}
