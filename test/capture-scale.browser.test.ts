import { spawn } from "child_process";
import { afterEach, describe, expect, it } from "vitest";
import { rm } from "fs/promises";
import { join } from "path";
import { launchRecordingBrowser, closeSession } from "../src/browser/launcher.js";
import { getFfmpegPath } from "../src/ffmpeg/utils.js";
import { demoReelConfigSchema } from "../src/schemas.js";
import type { DemoReelConfig, DemoReelConfigInput } from "../src/schemas.js";
import type { BrowserSession } from "../src/browser/types.js";

const configWith = (
  zoomMode: "off" | "manual",
  resolution: DemoReelConfigInput["video"]["resolution"] = { width: 1280, height: 720 },
  fps?: number,
): DemoReelConfig =>
  demoReelConfigSchema.parse({
    video: { resolution, fps, zoom: { mode: zoomMode } },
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

const probeVideo = async (path: string): Promise<{ size: string; fps: number }> => {
  const ffmpegPath = await getFfmpegPath();
  const report = await new Promise<string>((resolve, reject) => {
    const proc = spawn(ffmpegPath, ["-hide_banner", "-i", path]);
    let stderr = "";
    proc.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    proc.on("close", () => resolve(stderr));
    proc.on("error", reject);
  });
  const stream = /Video: .*?, (\d+x\d+).*?, ([\d.]+) fps/.exec(report);
  if (!stream) throw new Error(`No video stream in ${path}: ${report}`);
  return { size: stream[1], fps: Number(stream[2]) };
};

const requirePath = (path: string | null): string => {
  if (!path) throw new Error("No video was recorded");
  return path;
};

const headed = process.env.CAPTURE_SCALE_HEADED === "1";

describe("recording browser capture scale", () => {
  let videoPath: string | null = null;
  let session: BrowserSession | undefined;

  afterEach(async () => {
    if (session && !session.closePromise) await closeSession(session).catch(() => undefined);
    session = undefined;
    if (videoPath) await rm(videoPath, { force: true });
    videoPath = null;
    await rm(join(process.cwd(), ".demo-reel-temp"), { recursive: true, force: true });
  });

  it("lays out at CSS size while recording 2x pixels when the camera is enabled", async () => {
    session = await launchRecordingBrowser(configWith("manual"), headed);
    await session.page.setContent("<body>hello</body>");

    const metrics = await session.page.evaluate(() => [
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio,
    ]);
    const matchesWide = await session.page.evaluate(
      () => window.matchMedia("(max-width: 1300px)").matches,
    );
    await session.page.waitForTimeout(500);
    videoPath = await closeSession(session);

    expect(session.captureScale).toBe(2);
    expect(metrics).toEqual([1280, 720, 2]);
    expect(matchesWide).toBe(true);
    expect(await probeVideo(requirePath(videoPath))).toEqual({ size: "2560x1440", fps: 25 });
  }, 30000);

  it("caps a 2K camera capture at 3840x2160", async () => {
    session = await launchRecordingBrowser(configWith("manual", "2K"), headed);
    await session.page.setContent("<body>hello</body>");

    const metrics = await session.page.evaluate(() => [
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio,
    ]);
    await session.page.waitForTimeout(500);
    videoPath = await closeSession(session);

    expect(session.captureScale).toBe(1.5);
    expect(metrics).toEqual([2560, 1440, 1.5]);
    expect(await probeVideo(requirePath(videoPath))).toEqual({ size: "3840x2160", fps: 25 });
  }, 30000);

  it("keeps the 1x path for a default config", async () => {
    session = await launchRecordingBrowser(configWith("off"), headed);
    await session.page.setContent("<body>hello</body>");

    const metrics = await session.page.evaluate(() => [
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio,
    ]);
    await session.page.waitForTimeout(500);
    videoPath = await closeSession(session);

    expect(session.captureScale).toBe(1);
    expect(metrics).toEqual([1280, 720, 1]);
    expect(await probeVideo(requirePath(videoPath))).toEqual({ size: "1280x720", fps: 25 });
  }, 30000);

  it.each(["off", "manual"] as const)(
    "records at the configured frame rate with zoom %s",
    async (zoomMode) => {
      session = await launchRecordingBrowser(configWith(zoomMode, undefined, 60), headed);
      await session.page.setContent("<body>hello</body>");
      await session.page.waitForTimeout(500);
      videoPath = await closeSession(session);

      expect((await probeVideo(requirePath(videoPath))).fps).toBe(60);
    },
    30000,
  );
});
