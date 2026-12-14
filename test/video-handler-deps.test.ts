import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mkdirMock,
  readFileMock,
  copyFileMock,
  unlinkMock,
  rmdirMock,
  writeFileMock,
  resolveAudioPathsMock,
  mergeAudioVideoMock,
  narrationManifestSchemaMock,
  loadSessionMock,
  saveSessionMock,
  clearSessionMock,
  clearBrowserSessionMock,
  resolveSessionBaseDirMock,
  validateSessionMock,
  captureSessionMock,
  restoreSessionMock,
  runStepSimpleMock,
  launchMock,
  pageMock,
  contextMock,
  browserMock,
  videoMock,
  reencodeVideoMock,
} = vi.hoisted(() => ({
  mkdirMock: vi.fn(),
  readFileMock: vi.fn(),
  copyFileMock: vi.fn(),
  unlinkMock: vi.fn(),
  rmdirMock: vi.fn(),
  writeFileMock: vi.fn(),
  resolveAudioPathsMock: vi.fn(),
  mergeAudioVideoMock: vi.fn(),
  narrationManifestSchemaMock: vi.fn(),
  loadSessionMock: vi.fn(),
  saveSessionMock: vi.fn(),
  clearSessionMock: vi.fn(),
  clearBrowserSessionMock: vi.fn(),
  // Mirrors the real resolver for these fixtures: the paths here do not exist
  // on disk, and for a non-existent path it falls back to the parent.
  resolveSessionBaseDirMock: vi.fn((p: string) => p.replace(/\/[^/]*$/, "")),
  validateSessionMock: vi.fn(),
  captureSessionMock: vi.fn(),
  restoreSessionMock: vi.fn(),
  runStepSimpleMock: vi.fn(),
  launchMock: vi.fn(),
  pageMock: { close: vi.fn(), video: vi.fn(), goto: vi.fn() },
  contextMock: {
    newPage: vi.fn(),
    newCDPSession: vi.fn(),
    setDefaultTimeout: vi.fn(),
    close: vi.fn(),
  },
  browserMock: {
    newContext: vi.fn(),
    close: vi.fn(),
  },
  videoMock: { path: vi.fn() },
  reencodeVideoMock: vi.fn(),
}));

vi.mock("fs/promises", () => ({
  mkdir: mkdirMock,
  readFile: readFileMock,
  copyFile: copyFileMock,
  unlink: unlinkMock,
  rmdir: rmdirMock,
  writeFile: writeFileMock,
}));

vi.mock("../src/audio-processor.js", () => ({
  resolveAudioPaths: resolveAudioPathsMock,
  mergeAudioVideo: mergeAudioVideoMock,
}));

vi.mock("../src/narration-manifest.js", () => ({
  narrationManifestSchema: { parse: narrationManifestSchemaMock },
}));

vi.mock("../src/auth.js", () => ({
  loadSession: loadSessionMock,
  saveSession: saveSessionMock,
  clearSession: clearSessionMock,
  clearBrowserSession: clearBrowserSessionMock,
  resolveSessionBaseDir: resolveSessionBaseDirMock,
  validateSession: validateSessionMock,
  captureSession: captureSessionMock,
  restoreSession: restoreSessionMock,
}));

vi.mock("../src/runner.js", () => ({
  runStepSimple: runStepSimpleMock,
  runDemo: vi.fn(),
  runSteps: vi.fn(),
}));

import { runDemo as runDemoMock } from "../src/runner.js";

vi.mock("../src/ffmpeg/utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/ffmpeg/utils.js")>();
  return {
    ...actual,
    measureMediaDurationMs: vi.fn(actual.measureMediaDurationMs),
    reencodeVideo: reencodeVideoMock,
  };
});

import { measureMediaDurationMs } from "../src/ffmpeg/utils.js";
import { buildCameraFilter, buildCameraSendcmd } from "../src/ffmpeg/camera-filter.js";
import { planCameraPath } from "../src/runner/camera-plan.js";
import { demoReelConfigSchema, type DemoReelConfigInput } from "../src/schemas.js";
import type { CameraEvent } from "../src/runner/camera-events.js";

vi.mock("playwright", () => ({
  chromium: { launch: launchMock },
}));

import {
  handleAuth,
  processVideoWithAudio,
  startBrowser,
  startRecording,
  stopRecording,
  runVideoScenario,
} from "../src/video-handler.js";
import { cleanupTargetCount } from "../src/process-cleanup.js";

// ── handleAuth ────────────────────────────────────────────────────
describe("handleAuth", () => {
  const context = { close: vi.fn() } as any;
  const page = { goto: vi.fn() } as any;
  const authConfig = {
    storage: { name: "auth", types: ["cookies"] as const },
    validate: { url: "/dashboard" },
    loginSteps: [{ action: "click", selector: "#btn" }],
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns true when saved session is valid", async () => {
    loadSessionMock.mockResolvedValue({ cookies: [] });
    validateSessionMock.mockResolvedValue(true);
    restoreSessionMock.mockResolvedValue(undefined);

    const result = await handleAuth(context, page, authConfig, "/path/config.yaml", false);

    expect(result).toBe(true);
    expect(restoreSessionMock).toHaveBeenCalled();
    expect(validateSessionMock).toHaveBeenCalled();
    expect(runStepSimpleMock).not.toHaveBeenCalled();
  });

  it("clears invalid session and runs login", async () => {
    loadSessionMock.mockResolvedValue({ cookies: [] });
    validateSessionMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    captureSessionMock.mockResolvedValue({ cookies: [] });
    saveSessionMock.mockResolvedValue(undefined);
    restoreSessionMock.mockResolvedValue(undefined);

    const result = await handleAuth(context, page, authConfig, "/path/config.yaml", true);

    expect(result).toBe(true);
    expect(clearSessionMock).toHaveBeenCalledWith("auth", "/path");
    expect(runStepSimpleMock).toHaveBeenCalledWith(page, { action: "click", selector: "#btn" });
    expect(saveSessionMock).toHaveBeenCalled();
  });

  it("throws when login fails", async () => {
    loadSessionMock.mockResolvedValue({ cookies: [] });
    validateSessionMock.mockResolvedValue(false);
    runStepSimpleMock.mockResolvedValue(undefined);
    validateSessionMock.mockResolvedValue(false);

    await expect(handleAuth(context, page, authConfig, "/path/config.yaml")).rejects.toThrow(
      "Login failed",
    );
  });

  it("force reauth clears session first", async () => {
    const forcedConfig = {
      ...authConfig,
      behavior: { forceReauth: true },
    };
    loadSessionMock.mockResolvedValue(null);
    validateSessionMock.mockResolvedValueOnce(true);
    captureSessionMock.mockResolvedValue({ cookies: [] });
    saveSessionMock.mockResolvedValue(undefined);

    const result = await handleAuth(context, page, forcedConfig, "/path/config.yaml", true);

    expect(result).toBe(true);
    expect(clearSessionMock).toHaveBeenCalledWith("auth", "/path");
    expect(runStepSimpleMock).toHaveBeenCalled();
  });

  it("handles no saved session", async () => {
    loadSessionMock.mockResolvedValue(null);
    validateSessionMock.mockResolvedValueOnce(true);
    captureSessionMock.mockResolvedValue({ cookies: [] });
    saveSessionMock.mockResolvedValue(undefined);

    const result = await handleAuth(context, page, authConfig, "/path/config.yaml", false);

    expect(result).toBe(true);
    expect(runStepSimpleMock).toHaveBeenCalled();
  });
});

// ── processVideoWithAudio ─────────────────────────────────────────
describe("processVideoWithAudio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mkdirMock.mockResolvedValue(undefined);
  });

  it("copies video when no audio config", async () => {
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/demo.mp4",
      undefined,
      "/cfg/config.yaml",
      [],
    );

    expect(mkdirMock).toHaveBeenCalledWith("/out", { recursive: true });
    expect(copyFileMock).toHaveBeenCalledWith("/tmp/raw.mp4", "/out/demo.mp4");
    expect(result).toEqual({
      finalPath: "/out/demo.mp4",
      narrationPlacements: [],
      warnings: [],
      // Nothing to place, so the identity mapping — subtitles and metadata
      // still read this and must not get `undefined`.
      videoTime: { originMs: 0, scale: 1 },
    });
  });

  it("copies video when audio has no sources", async () => {
    const audio = {} as any;
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/demo.mp4",
      audio,
      "/cfg/config.yaml",
      [],
    );

    expect(copyFileMock).toHaveBeenCalled();
    expect(result.narrationPlacements).toEqual([]);
  });

  it("merges audio with video when audio present", async () => {
    resolveAudioPathsMock.mockReturnValue({ background: "/music/bg.mp3" });
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const audio = { background: "/music/bg.mp3" } as any;
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/final.mp4",
      audio,
      "/cfg/config.yaml",
      [],
    );

    expect(mergeAudioVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        videoPath: "/tmp/raw.mp4",
        outputPath: "/out/final.mp4",
      }),
    );
    expect(result.finalPath).toBe("/out/final.mp4");
    expect(result.narrationPlacements).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("builds narration placements from manifest", async () => {
    resolveAudioPathsMock.mockReturnValue({
      narrationManifest: "/cfg/narration-manifest.json",
    });
    readFileMock.mockResolvedValue('{"clips":[]}');
    narrationManifestSchemaMock.mockReturnValue({
      clips: [{ sceneIndex: 0, narration: "Hello", filePath: "clip-0.mp3", audioDurationMs: 800 }],
    });
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const timestamps = [
      { sceneIndex: 0, narration: "Hello", startMs: 0, endMs: 1000, isIntro: false },
    ];
    const audio = { narration: "/cfg/voice.mp3" } as any;
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/final.mp4",
      audio,
      "/cfg/config.yaml",
      timestamps,
    );

    expect(result.narrationPlacements).toEqual([
      expect.objectContaining({ sceneIndex: 0, startMs: 0, endMs: 800 }),
    ]);
    expect(mergeAudioVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: expect.objectContaining({
          narrationPlacements: result.narrationPlacements,
        }),
      }),
    );
  });

  it("warns when manifest clip has no matching scene", async () => {
    resolveAudioPathsMock.mockReturnValue({
      narrationManifest: "/cfg/narration-manifest.json",
    });
    readFileMock.mockResolvedValue('{"clips":[]}');
    narrationManifestSchemaMock.mockReturnValue({
      clips: [
        { sceneIndex: 99, narration: "Missing scene", filePath: "clip.mp3", audioDurationMs: 500 },
      ],
    });
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const timestamps = [
      { sceneIndex: 0, narration: "Hello", startMs: 0, endMs: 1000, isIntro: false },
    ];
    const audio = { narration: "v.mp3" } as any;
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/final.mp4",
      audio,
      "/cfg/config.yaml",
      timestamps,
    );

    // Order-independent: the duration probe also warns when it cannot measure
    // the (fake) video path, and which warning lands first is not the contract.
    expect(result.warnings.join("\n")).toContain("No recorded scene timestamp");
    expect(result.narrationPlacements).toEqual([]);
  });

  it("auto-shifts overlapping narration clips forward", async () => {
    resolveAudioPathsMock.mockReturnValue({
      narrationManifest: "/cfg/manifest.json",
    });
    readFileMock.mockResolvedValue('{"clips":[]}');
    narrationManifestSchemaMock.mockReturnValue({
      clips: [
        { sceneIndex: 0, narration: "A", filePath: "a.mp3", audioDurationMs: 1500 },
        { sceneIndex: 1, narration: "B", filePath: "b.mp3", audioDurationMs: 800 },
      ],
    });
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const timestamps = [
      { sceneIndex: 0, narration: "A", startMs: 0, endMs: 1000, isIntro: false },
      { sceneIndex: 1, narration: "B", startMs: 1000, endMs: 2000, isIntro: false },
    ];
    const audio = { narration: "v.mp3" } as any;
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/final.mp4",
      audio,
      "/cfg/config.yaml",
      timestamps,
    );

    expect(result.warnings.some((w) => w.includes("Narration auto-shift"))).toBe(true);
    expect(result.narrationPlacements[1].startMs).toBe(1500);
    expect(result.narrationPlacements[1].endMs).toBe(2300);
  });

  it("throws in strict mode when narrations overlap", async () => {
    resolveAudioPathsMock.mockReturnValue({
      narrationManifest: "/cfg/manifest.json",
    });
    readFileMock.mockResolvedValue('{"clips":[]}');
    narrationManifestSchemaMock.mockReturnValue({
      clips: [
        { sceneIndex: 0, narration: "A", filePath: "a.mp3", audioDurationMs: 1500 },
        { sceneIndex: 1, narration: "B", filePath: "b.mp3", audioDurationMs: 800 },
      ],
    });
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const timestamps = [
      { sceneIndex: 0, narration: "A", startMs: 0, endMs: 1000, isIntro: false },
      { sceneIndex: 1, narration: "B", startMs: 1000, endMs: 2000, isIntro: false },
    ];
    const audio = { narration: "v.mp3" } as any;
    await expect(
      processVideoWithAudio(
        "/tmp/raw.mp4",
        "/out/final.mp4",
        audio,
        "/cfg/config.yaml",
        timestamps,
        "strict",
      ),
    ).rejects.toThrow("Narration overlap");
  });

  it("skips overlap handling in off mode", async () => {
    resolveAudioPathsMock.mockReturnValue({
      narrationManifest: "/cfg/manifest.json",
    });
    readFileMock.mockResolvedValue('{"clips":[]}');
    narrationManifestSchemaMock.mockReturnValue({
      clips: [
        { sceneIndex: 0, narration: "A", filePath: "a.mp3", audioDurationMs: 1500 },
        { sceneIndex: 1, narration: "B", filePath: "b.mp3", audioDurationMs: 800 },
      ],
    });
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const timestamps = [
      { sceneIndex: 0, narration: "A", startMs: 0, endMs: 1000, isIntro: false },
      { sceneIndex: 1, narration: "B", startMs: 1000, endMs: 2000, isIntro: false },
    ];
    const audio = { narration: "v.mp3" } as any;
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/final.mp4",
      audio,
      "/cfg/config.yaml",
      timestamps,
      "off",
    );

    expect(result.narrationPlacements[1].startMs).toBe(1000);
    expect(result.narrationPlacements[1].endMs).toBe(1800);
  });

  it("warns when manifest load fails", async () => {
    resolveAudioPathsMock.mockReturnValue({
      narrationManifest: "/cfg/manifest.json",
    });
    readFileMock.mockRejectedValue(new Error("ENOENT"));
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const audio = { narration: "v.mp3" } as any;
    const result = await processVideoWithAudio(
      "/tmp/raw.mp4",
      "/out/final.mp4",
      audio,
      "/cfg/config.yaml",
      [],
    );

    expect(result.warnings[0]).toContain("Failed to load narration manifest");
    expect(result.warnings[0]).toContain("ENOENT");
  });

  it("passes resolved audio without narrationPlacements when none", async () => {
    resolveAudioPathsMock.mockReturnValue({ background: "/bg.mp3" });
    mergeAudioVideoMock.mockResolvedValue("/out/final.mp4");

    const audio = { background: "/bg.mp3" } as any;
    await processVideoWithAudio("/tmp/raw.mp4", "/out/final.mp4", audio, "/cfg/config.yaml", []);

    expect(mergeAudioVideoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: expect.not.objectContaining({ narrationPlacements: expect.anything() }),
      }),
    );
  });
});

// ── startBrowser ──────────────────────────────────────────────────
describe("startBrowser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    browserMock.newContext.mockResolvedValue(contextMock);
    contextMock.newPage.mockResolvedValue(pageMock);
    launchMock.mockResolvedValue(browserMock);
  });

  it("launches browser and returns video result", async () => {
    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
    } as any;
    const result = await startBrowser(config, false);

    expect(launchMock).toHaveBeenCalledWith({ headless: true });
    expect(browserMock.newContext).toHaveBeenCalledWith({
      viewport: { width: 1920, height: 1080 },
    });
    expect(contextMock.setDefaultTimeout).toHaveBeenCalledWith(5000);
    expect(contextMock.newPage).toHaveBeenCalled();
    expect(result.page).toBe(pageMock);
    expect(result.context).toBe(contextMock);
    expect(result.browser).toBe(browserMock);
  });

  it("launches headed browser", async () => {
    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
    } as any;
    await startBrowser(config, true);

    expect(launchMock).toHaveBeenCalledWith({ headless: false });
  });

  it("registers the session for process-interrupt cleanup", async () => {
    const before = cleanupTargetCount();
    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
    } as any;

    const result = await startBrowser(config, false);

    expect(cleanupTargetCount()).toBe(before + 1);
    result.unregisterCleanup?.();
    expect(cleanupTargetCount()).toBe(before);
  });
});

// ── startRecording ────────────────────────────────────────────────
describe("startRecording", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    browserMock.newContext.mockResolvedValue(contextMock);
    contextMock.newPage.mockResolvedValue(pageMock);
    launchMock.mockResolvedValue(browserMock);
  });

  it("launches with video recording config", async () => {
    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
    } as any;
    const result = await startRecording(config, false);

    expect(launchMock).toHaveBeenCalledWith({ headless: true });
    expect(browserMock.newContext).toHaveBeenCalledWith(
      expect.objectContaining({
        recordVideo: expect.objectContaining({
          size: { width: 1920, height: 1080 },
        }),
      }),
    );
    expect(result.tempVideoPath).toBe("");
  });

  it("launches headed recording", async () => {
    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
    } as any;
    await startRecording(config, true);

    expect(launchMock).toHaveBeenCalledWith({ headless: false });
  });

  it("registers the recording for process-interrupt cleanup", async () => {
    const before = cleanupTargetCount();
    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
    } as any;

    const result = await startRecording(config, false);

    expect(cleanupTargetCount()).toBe(before + 1);
    result.unregisterCleanup?.();
    expect(cleanupTargetCount()).toBe(before);
  });
});

// ── stopRecording ─────────────────────────────────────────────────
describe("stopRecording", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns video path after closing resources", async () => {
    videoMock.path.mockResolvedValue("/tmp/demo-reel-temp/video.webm");
    pageMock.video.mockReturnValue(videoMock);
    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockResolvedValue(undefined);
    browserMock.close.mockResolvedValue(undefined);

    const result = {
      page: pageMock,
      context: contextMock,
      browser: browserMock,
      tempVideoPath: "",
      captureScale: 1,
    };
    const path = await stopRecording(result);

    expect(pageMock.close).toHaveBeenCalled();
    expect(contextMock.close).toHaveBeenCalled();
    expect(browserMock.close).toHaveBeenCalled();
    expect(path).toBe("/tmp/demo-reel-temp/video.webm");
  });

  it("calls saveSessionFn before closing context", async () => {
    videoMock.path.mockResolvedValue("/tmp/video.webm");
    pageMock.video.mockReturnValue(videoMock);
    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockResolvedValue(undefined);
    browserMock.close.mockResolvedValue(undefined);

    const saveFn = vi.fn().mockResolvedValue(undefined);
    const result = {
      page: pageMock,
      context: contextMock,
      browser: browserMock,
      tempVideoPath: "",
      captureScale: 1,
    };
    await stopRecording(result, saveFn);

    expect(saveFn).toHaveBeenCalled();
    expect(saveFn.mock.invocationCallOrder[0]).toBeLessThan(
      contextMock.close.mock.invocationCallOrder[0],
    );
  });

  it("throws when no video recorded", async () => {
    pageMock.video.mockReturnValue(null);
    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockResolvedValue(undefined);
    browserMock.close.mockResolvedValue(undefined);

    const result = {
      page: pageMock,
      context: contextMock,
      browser: browserMock,
      tempVideoPath: "",
      captureScale: 1,
    };
    await expect(stopRecording(result)).rejects.toThrow("No video was recorded");
  });
});

// ── runVideoScenario ──────────────────────────────────────────────
describe("runVideoScenario", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("runs all steps with instant timing in dry-run mode", async () => {
    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      scenes: [
        { narration: "Intro scene", stepIndex: 0 },
        { narration: "Main scene", stepIndex: 1 },
      ],
      steps: [
        { action: "wait", ms: 100 },
        { action: "wait", ms: 100 },
      ],
    } as any;

    browserMock.newContext.mockResolvedValue(contextMock);
    contextMock.newPage.mockResolvedValue(pageMock);
    launchMock.mockResolvedValue(browserMock);
    (runDemoMock as any).mockResolvedValue({
      sceneTimestamps: [
        { sceneIndex: 0, narration: "Intro scene", startMs: 0, endMs: 500, isIntro: true },
        { sceneIndex: 1, narration: "Main scene", startMs: 500, endMs: 1000, isIntro: false },
      ],
      cameraEvents: [],
    });
    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockResolvedValue(undefined);
    browserMock.close.mockResolvedValue(undefined);
    pageMock.video.mockReturnValue(null);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const result = await runVideoScenario(config, "/out/demo.mp4", "/cfg/config.yaml", {
      dryRun: true,
    });

    expect(result).toBe("/out/demo.mp4");
    expect(launchMock).toHaveBeenCalled();
    expect(runDemoMock).toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("All steps passed"));

    const allLogs = logSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(allLogs).toContain("Scene results:");
    expect(allLogs).toContain("Intro scene");
    expect(allLogs).toContain("Main scene");

    logSpy.mockRestore();
  });

  it("handles full recording with post-steps and verbose", async () => {
    browserMock.newContext.mockResolvedValue(contextMock);
    contextMock.newPage.mockResolvedValue(pageMock);
    launchMock.mockResolvedValue(browserMock);
    (runDemoMock as any).mockResolvedValue({ sceneTimestamps: [], cameraEvents: [] });
    videoMock.path.mockResolvedValue("/tmp/video.webm");
    pageMock.video.mockReturnValue(videoMock);
    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockResolvedValue(undefined);
    browserMock.close.mockResolvedValue(undefined);
    mkdirMock.mockResolvedValue(undefined);
    copyFileMock.mockResolvedValue(undefined);
    writeFileMock.mockResolvedValue(undefined);
    unlinkMock.mockResolvedValue(undefined);
    rmdirMock.mockResolvedValue(undefined);

    const { runSteps } = await import("../src/runner.js");
    (runSteps as any).mockResolvedValue(undefined);

    const postBrowserMock = {
      newContext: vi.fn().mockResolvedValue({
        newPage: vi.fn().mockResolvedValue({
          goto: vi.fn(),
          close: vi.fn().mockResolvedValue(undefined),
          video: vi.fn().mockReturnValue(null),
        }),
        setDefaultTimeout: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    launchMock.mockResolvedValueOnce(browserMock).mockResolvedValueOnce(postBrowserMock);

    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
      postSteps: [{ action: "click", selector: "#done" }],
    } as any;

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await runVideoScenario(config, "/out/demo.mp4", "/cfg/config.yaml", {
      verbose: true,
    });

    expect(result).toBe("/out/demo.mp4");
    expect(launchMock).toHaveBeenCalledTimes(2);
    expect(logSpy).toHaveBeenCalledWith("Running post-steps...");
    expect(logSpy).toHaveBeenCalledWith("✓ Post-steps complete");
    logSpy.mockRestore();
  });

  it("handles recording error with post-step cleanup", async () => {
    browserMock.newContext.mockResolvedValue(contextMock);
    contextMock.newPage.mockResolvedValue(pageMock);
    launchMock.mockResolvedValue(browserMock);
    (runDemoMock as any).mockRejectedValue(new Error("recording failed"));
    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockRejectedValue(new Error("already closed"));
    browserMock.close.mockRejectedValue(new Error("already closed"));

    // Post-steps browser
    const postPageMock = { goto: vi.fn() };
    const postContextMock = {
      newPage: vi.fn().mockResolvedValue(postPageMock),
      setDefaultTimeout: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const postBrowserMock = {
      newContext: vi.fn().mockResolvedValue(postContextMock),
      close: vi.fn().mockResolvedValue(undefined),
    };
    launchMock.mockResolvedValueOnce(browserMock).mockResolvedValueOnce(postBrowserMock);

    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
      postSteps: [{ action: "click", selector: "#cleanup" }],
    } as any;

    await expect(runVideoScenario(config, "/out/demo.mp4", "/cfg/config.yaml")).rejects.toThrow(
      "recording failed",
    );
  });

  it("ignores postSteps error during error cleanup", async () => {
    browserMock.newContext.mockResolvedValue(contextMock);
    contextMock.newPage.mockResolvedValue(pageMock);
    launchMock.mockResolvedValue(browserMock);
    (runDemoMock as any).mockRejectedValue(new Error("boom"));

    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockResolvedValue(undefined);
    browserMock.close.mockResolvedValue(undefined);

    const postBrowserMock = {
      newContext: vi.fn().mockRejectedValue(new Error("post browser failed")),
      close: vi.fn().mockResolvedValue(undefined),
    };
    launchMock.mockResolvedValueOnce(browserMock).mockResolvedValueOnce(postBrowserMock);

    const config = {
      video: { resolution: { width: 1920, height: 1080 }, zoom: { mode: "off" } },
      steps: [],
      postSteps: [{ action: "click", selector: "#cleanup" }],
    } as any;

    await expect(runVideoScenario(config, "/out/demo.mp4", "/cfg/config.yaml")).rejects.toThrow(
      "boom",
    );
  });
});

describe("runVideoScenario camera", () => {
  const STARTED_AT = 1_000_000;
  const VIEWPORT = { width: 1280, height: 720 };
  const cameraConfig = demoReelConfigSchema.parse({
    video: { resolution: VIEWPORT, zoom: { mode: "manual" } },
    cursor: {
      start: { x: 100, y: 100 },
      persistPosition: false,
      type: "dot",
      size: 10,
      borderWidth: 2,
      borderColor: "#000",
      shadowColor: "#fff",
    },
    motion: {
      moveDurationMs: 500,
      moveStepsMin: 20,
      stepsPerPx: 10,
      clickDelayMs: 100,
      curve: { offsetRatio: 0.1, offsetMin: 5, offsetMax: 50, easing: "easeInOutCubic" },
    },
    typing: { baseDelayMs: 50, spaceDelayMs: 100, punctuationDelayMs: 150, enterDelayMs: 200 },
    timing: { afterGotoDelayMs: 0, endDelayMs: 0 },
    steps: [{ action: "goto", url: "https://example.com" }],
  } as DemoReelConfigInput);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(STARTED_AT);
    vi.spyOn(console, "log").mockImplementation(() => {});
    launchMock.mockResolvedValue(browserMock);
    browserMock.newContext.mockResolvedValue(contextMock);
    contextMock.newPage.mockResolvedValue(pageMock);
    contextMock.newCDPSession.mockResolvedValue({ send: vi.fn() });
    videoMock.path.mockResolvedValue("/tmp/video.webm");
    pageMock.video.mockReturnValue(videoMock);
    pageMock.close.mockResolvedValue(undefined);
    contextMock.close.mockResolvedValue(undefined);
    browserMock.close.mockResolvedValue(undefined);
    mkdirMock.mockResolvedValue(undefined);
    writeFileMock.mockResolvedValue(undefined);
    unlinkMock.mockResolvedValue(undefined);
    rmdirMock.mockResolvedValue(undefined);
    reencodeVideoMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the logged camera from the recording's own start, untrimmed", async () => {
    const events: CameraEvent[] = [
      { kind: "engage", atMs: STARTED_AT + 1000, zoom: 1.5, rect: null, source: "step" },
      { kind: "release", atMs: STARTED_AT + 3000 },
    ];
    vi.mocked(runDemoMock).mockResolvedValue({ sceneTimestamps: [], cameraEvents: events });
    vi.mocked(measureMediaDurationMs).mockResolvedValue(5000);

    await runVideoScenario(cameraConfig, "/out/demo.webm", "/cfg/config.yaml");

    const [scriptPath, script] = writeFileMock.mock.calls[0];
    expect(script).toBe(
      buildCameraSendcmd(
        planCameraPath(events, {
          originMs: STARTED_AT,
          durationMs: 5000,
          fps: 25,
          viewport: VIEWPORT,
        }),
        { trimStartMs: 0, captureScale: 2, viewport: VIEWPORT },
      ),
    );
    expect(reencodeVideoMock).toHaveBeenCalledWith("/tmp/video.webm", "/out/demo.webm", {
      videoFilter: buildCameraFilter({
        scriptPath: String(scriptPath),
        captureScale: 2,
        viewport: VIEWPORT,
      }),
    });
    expect(copyFileMock).not.toHaveBeenCalled();
  });
});
