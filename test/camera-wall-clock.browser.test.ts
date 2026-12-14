import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeSession, launchRecordingBrowser } from "../src/browser/launcher.js";
import type { BrowserSession } from "../src/browser/types.js";
import { buildCameraSendcmd } from "../src/ffmpeg/camera-filter.js";
import { measureMediaDurationMs } from "../src/ffmpeg/utils.js";
import { validateConfig } from "../src/index.js";
import { planCameraPath } from "../src/runner/camera-plan.js";
import { runDemo } from "../src/runner/index.js";

const VIEWPORT = { width: 640, height: 360 };
const FIXTURE = `
  <html><body style="margin:0">
    <button id="target" style="position:absolute;left:400px;top:200px;width:120px;height:40px">Go</button>
  </body></html>`;

const config = validateConfig({
  video: { resolution: VIEWPORT, zoom: { mode: "auto", percent: 150 } },
  cursor: "dot",
  motion: "instant",
  typing: "instant",
  timing: "instant",
  steps: [
    { action: "click", selector: { strategy: "id", value: "target" } },
    { action: "wait", ms: 1500 },
  ],
});

const requirePath = (path: string | null): string => {
  if (!path) throw new Error("No video was recorded");
  return path;
};

const requireStart = (startedAt: number | undefined): number => {
  if (startedAt === undefined) throw new Error("Recording start was not stamped");
  return startedAt;
};

// Recordings land in `cwd/.demo-reel-temp`, which other browser test files
// delete between their tests; a private cwd keeps this recording out of reach.
describe("camera events from a real recording", () => {
  let dir: string;
  let originalCwd: string;
  let session: BrowserSession | undefined;

  beforeEach(async () => {
    originalCwd = process.cwd();
    dir = await mkdtemp(join(tmpdir(), "demo-reel-camera-wall-clock-"));
    process.chdir(dir);
  });

  afterEach(async () => {
    if (session && !session.closePromise) await closeSession(session).catch(() => undefined);
    session = undefined;
    process.chdir(originalCwd);
    await rm(dir, { recursive: true, force: true });
  });

  it("stamps every camera event on the wall clock and zooms inside the video", async () => {
    session = await launchRecordingBrowser(config);
    const recordingStartedAt = requireStart(session.recordingStartedAt);
    await session.page.setContent(FIXTURE);

    const before = Date.now();
    const { cameraEvents } = await runDemo(session.page, config);
    const after = Date.now();
    const recordedPath = requirePath(await closeSession(session));

    for (const event of cameraEvents) {
      expect(event.atMs).toBeGreaterThanOrEqual(before);
      expect(event.atMs).toBeLessThanOrEqual(after);
    }
    expect(cameraEvents.some((event) => event.kind === "engage")).toBe(true);

    const durationMs = await measureMediaDurationMs(recordedPath);
    const frames = planCameraPath(cameraEvents, {
      originMs: recordingStartedAt,
      durationMs,
      fps: 25,
      viewport: VIEWPORT,
    });
    expect(frames.some((frame) => frame.zoom > 1)).toBe(true);

    const script = buildCameraSendcmd(frames, {
      trimStartMs: 0,
      captureScale: session.captureScale,
      viewport: VIEWPORT,
    });
    const widths = [...script.matchAll(/scale@cam w (\d+)/g)].map(([, width]) => Number(width));
    expect(Math.max(...widths)).toBeGreaterThan(session.captureScale * VIEWPORT.width);
  }, 60000);
});
