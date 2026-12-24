import { describe, it, expect, vi, beforeEach } from "vitest";

const { handleAuth, runDemo, captureSession, saveSession } = vi.hoisted(() => ({
  handleAuth: vi.fn(),
  runDemo: vi.fn(),
  captureSession: vi.fn(),
  saveSession: vi.fn(),
}));

vi.mock("../src/video-handler.js", () => ({ handleAuth }));
vi.mock("../src/runner/index.js", () => ({ runDemo }));
vi.mock("../src/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth.js")>()),
  captureSession,
  saveSession,
}));

import { tmpdir } from "os";
import { RecordingStage } from "../src/stages/recording.js";

function makeCtx(dryRun: boolean) {
  const session: Record<string, unknown> = {
    context: { id: "ctx" },
    page: { id: "page" },
    captureScale: 2,
    recordingStartedAt: 1_000_000,
  };
  const acquire = vi.fn().mockResolvedValue(session);
  const release = vi.fn().mockResolvedValue(dryRun ? null : "/tmp/video.webm");
  const ctx = {
    config: {
      auth: { storage: { name: "demo", types: ["cookies"] } },
      video: { resolution: { width: 1280, height: 720 }, fps: 60 },
    },
    configPath: "/proj/.demo.tmp.json",
    verbose: false,
    headed: false,
    dryRun,
    browserPool: { acquire, release },
  } as any;
  return { ctx, session, acquire, release };
}

describe("RecordingStage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runDemo.mockResolvedValue({
      sceneTimestamps: [{ sceneIndex: 0, narration: "hi", startMs: 0, endMs: 1000 }],
      cameraEvents: [],
    });
  });

  it("dry run: drives a non-recording browser, runs scenes, saves no session, produces no video", async () => {
    const { ctx, session, acquire, release } = makeCtx(true);

    await new RecordingStage().run(ctx);

    expect(acquire).toHaveBeenCalledWith(ctx.config, { recording: false, headed: false });
    expect(handleAuth).toHaveBeenCalledTimes(1);
    expect(runDemo).toHaveBeenCalledTimes(1);
    expect(runDemo.mock.calls[0][2]).toEqual({ captureCover: undefined });
    expect(ctx.sceneTimestamps).toHaveLength(1);
    // Released with the session only — no session-save callback, no video.
    expect(release).toHaveBeenCalledWith(session);
    expect(release.mock.calls[0]).toHaveLength(1);
    expect(saveSession).not.toHaveBeenCalled();
    expect(ctx.tempVideoPath).toBeUndefined();
  });

  it("real run: records, and the release is given a session-save callback", async () => {
    const { ctx, acquire, release } = makeCtx(false);

    await new RecordingStage().run(ctx);

    expect(acquire).toHaveBeenCalledWith(ctx.config, { recording: true, headed: false });
    expect(typeof runDemo.mock.calls[0][2].captureCover).toBe("function");
    // release(session, saveSessionFn) — the second arg is the save callback.
    expect(typeof release.mock.calls[0][1]).toBe("function");
    expect(ctx.tempVideoPath).toBe("/tmp/video.webm");
  });

  it("stores the camera track for the recording on the context", async () => {
    const cameraEvents = [{ kind: "release", atMs: 1_000_010 }];
    runDemo.mockResolvedValue({ sceneTimestamps: [], cameraEvents });
    const { ctx } = makeCtx(false);

    await new RecordingStage().run(ctx);

    expect(ctx.cameraTrack).toEqual({
      events: cameraEvents,
      recordingStartedAt: 1_000_000,
      captureScale: 2,
      viewport: { width: 1280, height: 720 },
      fps: 60,
    });
  });

  it("stores no camera track when the recording start was never stamped", async () => {
    const { ctx, session } = makeCtx(false);
    delete session.recordingStartedAt;

    await new RecordingStage().run(ctx);

    expect(ctx.cameraTrack).toBeUndefined();
  });

  // generate() passes the working directory as configPath; the session must be
  // saved inside it, not one level above (where it is neither gitignored nor
  // found by handleAuth on the next run).
  it("saves the session inside configPath when configPath is a directory", async () => {
    const { ctx, release } = makeCtx(false);
    ctx.configPath = tmpdir();
    captureSession.mockResolvedValue({ cookies: [] });

    await new RecordingStage().run(ctx);
    await release.mock.calls[0][1]();

    expect(saveSession).toHaveBeenCalledWith({ cookies: [] }, tmpdir());
  });

  it("saves the session next to configPath when configPath is a file", async () => {
    const { ctx, release } = makeCtx(false);
    captureSession.mockResolvedValue({ cookies: [] });

    await new RecordingStage().run(ctx);
    await release.mock.calls[0][1]();

    expect(saveSession).toHaveBeenCalledWith({ cookies: [] }, "/proj");
  });
});
