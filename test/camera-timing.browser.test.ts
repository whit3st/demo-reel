import { spawn } from "child_process";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeSession, launchRecordingBrowser } from "../src/browser/launcher.js";
import { getFfmpegPath } from "../src/ffmpeg/utils.js";
import { demoReelConfigSchema } from "../src/schemas.js";
import { processVideoWithAudio } from "../src/video-handler.js";
import type { BrowserSession } from "../src/browser/types.js";

const VIEWPORT = { width: 640, height: 360 };
const TIMELINE = { preRollMs: 700, tailMs: 200 };

const configAt = (fps: number) =>
  demoReelConfigSchema.parse({
    video: { resolution: VIEWPORT, fps, zoom: { mode: "manual" } },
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
  });

const requirePath = (path: string | null): string => {
  if (!path) throw new Error("No video was recorded");
  return path;
};

const requireStart = (startedAt: number | undefined): number => {
  if (startedAt === undefined) throw new Error("Recording start was not stamped");
  return startedAt;
};

/** Red is the only colour here with a strongly positive V chroma. */
const firstRedFrameMs = async (videoPath: string): Promise<number> => {
  const ffmpegPath = await getFfmpegPath();
  const output = await new Promise<string>((resolve, reject) => {
    const proc = spawn(ffmpegPath, [
      "-v",
      "error",
      "-copyts",
      "-i",
      videoPath,
      "-vf",
      "crop=64:64,signalstats,metadata=print:key=lavfi.signalstats.VAVG:file=-",
      "-f",
      "null",
      "-",
    ]);
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    proc.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    proc.on("close", (code) =>
      code === 0 ? resolve(stdout) : reject(new Error(`ffmpeg exited with ${code}: ${stderr}`)),
    );
    proc.on("error", reject);
  });
  const frames = [...output.matchAll(/pts_time:(\S+)\s+lavfi\.signalstats\.VAVG=(\S+)/g)];
  const red = frames.find(([, , vAverage]) => Number(vAverage) > 200);
  if (!red) throw new Error("No red frame in the encoded video");
  return Number(red[1]) * 1000;
};

// Recordings land in `cwd/.demo-reel-temp`, which other browser test files
// delete between their tests; a private cwd keeps this recording out of reach.
describe("camera timing", () => {
  let dir: string;
  let originalCwd: string;
  let session: BrowserSession | undefined;

  beforeEach(async () => {
    originalCwd = process.cwd();
    dir = await mkdtemp(join(tmpdir(), "demo-reel-camera-timing-"));
    process.chdir(dir);
  });

  afterEach(async () => {
    if (session && !session.closePromise) await closeSession(session).catch(() => undefined);
    session = undefined;
    process.chdir(originalCwd);
    await rm(dir, { recursive: true, force: true });
  });

  it.each([25, 60])(
    "shows a change painted at a logged time within one frame of its computed video time at %s fps",
    async (fps) => {
      session = await launchRecordingBrowser(configAt(fps));
      const recordingStartedAt = requireStart(session.recordingStartedAt);
      await session.page.setContent(
        "<html><body style='margin:0;background:#fff;height:100vh'></body></html>",
      );
      await session.page.waitForTimeout(1500);

      const stamp = await session.page.evaluate(
        () =>
          new Promise<number>((resolve) =>
            requestAnimationFrame(() => {
              document.body.style.background = "#f00";
              resolve(Date.now());
            }),
          ),
      );
      await session.page.waitForTimeout(1500);
      const recordedPath = requirePath(await closeSession(session));

      const outputPath = join(dir, "out.mp4");
      await processVideoWithAudio(recordedPath, outputPath, undefined, dir, [], "auto", {
        timeline: TIMELINE,
        span: "scenes",
        camera: {
          events: [
            {
              kind: "engage",
              atMs: stamp - 1000,
              zoom: 1.5,
              rect: null,
              source: "step",
              target: null,
            },
            { kind: "release", atMs: stamp + 500 },
          ],
          recordingStartedAt,
          captureScale: session.captureScale,
          viewport: VIEWPORT,
          fps,
        },
      });

      const expectedMs = stamp - recordingStartedAt - TIMELINE.preRollMs;
      const actualMs = await firstRedFrameMs(outputPath);
      expect(session.captureScale).toBe(2);
      expect(
        Math.abs(actualMs - expectedMs),
        `expected red at ${expectedMs}ms, first red frame at ${actualMs}ms`,
      ).toBeLessThanOrEqual(1000 / fps);
    },
    60000,
  );
});
