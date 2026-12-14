import { spawn } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCameraFilter, buildCameraSendcmd } from "../src/ffmpeg/camera-filter.js";
import { getFfmpegPath, reencodeVideo, runFFmpeg } from "../src/ffmpeg/utils.js";
import type { CameraFrame } from "../src/runner/camera-events.js";

const VIEWPORT = { width: 1280, height: 720 };
const CAPTURE = { width: 2560, height: 1440 };
const FRAME_MS = 40;
const FFMPEG_TEST_TIMEOUT = 60000;

function captureStdout(command: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let stderr = "";
    proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`Command failed with code ${code}: ${stderr}`));
    });
  });
}

async function resolveUsableFfmpeg(): Promise<string | null> {
  const candidate = await getFfmpegPath();
  try {
    await captureStdout(candidate, ["-version"]);
    return candidate;
  } catch {
    return null;
  }
}

const ffmpegPathOrNull = await resolveUsableFfmpeg();
const describeWithFfmpeg = ffmpegPathOrNull ? describe : describe.skip;

const framesFor = (durationMs: number, at: (timeMs: number) => Omit<CameraFrame, "timeMs">) =>
  Array.from({ length: Math.floor(durationMs / FRAME_MS) }, (_, index) => ({
    timeMs: index * FRAME_MS,
    ...at(index * FRAME_MS),
  }));

describeWithFfmpeg("camera filter (integration)", () => {
  const ffmpegPath = ffmpegPathOrNull ?? "ffmpeg";
  let dir = "";

  /**
   * Red rises with capture x and green with capture y, so the colour of any
   * output pixel says which capture pixel it was sampled from.
   */
  const renderGradient = async (durationS: number): Promise<string> => {
    const still = join(dir, "gradient.png");
    const video = join(dir, `gradient-${durationS}.mp4`);
    await runFFmpeg(ffmpegPath, [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=black:s=${CAPTURE.width}x${CAPTURE.height},format=rgb24,geq=r='X/10':g='Y/6':b=128`,
      "-frames:v",
      "1",
      still,
    ]);
    await runFFmpeg(ffmpegPath, [
      "-y",
      "-loop",
      "1",
      "-framerate",
      "25",
      "-t",
      String(durationS),
      "-i",
      still,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "10",
      "-pix_fmt",
      "yuv420p",
      video,
    ]);
    return video;
  };

  const encodeWithCamera = async (
    source: string,
    frames: CameraFrame[],
    trim?: { startMs: number; durationMs: number },
  ): Promise<string> => {
    const scriptPath = join(dir, `camera-${frames.length}-${trim?.startMs ?? 0}.txt`);
    const output = join(dir, `camera-${frames.length}-${trim?.startMs ?? 0}.mp4`);
    await writeFile(
      scriptPath,
      buildCameraSendcmd(frames, {
        trimStartMs: trim?.startMs ?? 0,
        captureScale: 2,
        viewport: VIEWPORT,
      }),
    );
    await reencodeVideo(source, output, {
      trim,
      videoFilter: buildCameraFilter({ scriptPath, captureScale: 2, viewport: VIEWPORT }),
    });
    return output;
  };

  const frameAt = (video: string, seconds: number) =>
    captureStdout(ffmpegPath, [
      "-ss",
      String(seconds),
      "-i",
      video,
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ]);

  const pixel = (frame: Buffer, x: number, y: number) => {
    const offset = (y * VIEWPORT.width + x) * 3;
    return { r: frame[offset], g: frame[offset + 1] };
  };

  const expectSampledFrom = (frame: Buffer, captureX: number, captureY: number) => {
    const { r, g } = pixel(frame, VIEWPORT.width / 2, VIEWPORT.height / 2);
    expect(Math.abs(r - captureX / 10)).toBeLessThanOrEqual(6);
    expect(Math.abs(g - captureY / 6)).toBeLessThanOrEqual(6);
  };

  const zoomInAt = (switchMs: number) => (timeMs: number) =>
    timeMs < switchMs
      ? { zoom: 1, centre: { x: 640, y: 360 } }
      : { zoom: 2, centre: { x: 320, y: 180 } };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "demo-reel-camera-filter-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it(
    "downscales to the viewport and frames the zoomed region",
    async () => {
      const source = await renderGradient(2);
      const output = await encodeWithCamera(source, framesFor(2000, zoomInAt(1000)));

      const before = await frameAt(output, 0.5);
      const zoomed = await frameAt(output, 1.5);

      expect(zoomed.length).toBe(VIEWPORT.width * VIEWPORT.height * 3);
      expectSampledFrom(before, 1280, 720);
      expectSampledFrom(zoomed, 640, 360);
    },
    FFMPEG_TEST_TIMEOUT,
  );

  it(
    "times the camera from the cut when the recording is trimmed",
    async () => {
      const source = await renderGradient(2.5);
      const output = await encodeWithCamera(source, framesFor(2500, zoomInAt(1000)), {
        startMs: 500,
        durationMs: 1500,
      });

      expectSampledFrom(await frameAt(output, 0.2), 1280, 720);
      expectSampledFrom(await frameAt(output, 0.8), 640, 360);
    },
    FFMPEG_TEST_TIMEOUT,
  );

  it(
    "pans one viewport pixel per frame with steadily advancing crop offsets",
    async () => {
      const source = join(dir, "testsrc.mp4");
      await runFFmpeg(ffmpegPath, [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `testsrc2=s=${CAPTURE.width}x${CAPTURE.height}:r=25:d=0.4`,
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        source,
      ]);
      const frames = framesFor(400, (timeMs) => ({
        zoom: 2,
        centre: { x: 400 + timeMs / FRAME_MS, y: 360 },
      }));

      const script = buildCameraSendcmd(frames, {
        trimStartMs: 0,
        captureScale: 2,
        viewport: VIEWPORT,
      });
      const cropX = [...script.matchAll(/crop@cam x (\d+)/g)].map((match) => Number(match[1]));

      expect(cropX).toHaveLength(10);
      cropX.slice(1).forEach((x, index) => expect(x).toBeGreaterThan(cropX[index]));

      const output = await encodeWithCamera(source, frames);
      const last = await frameAt(output, 0.36);
      expect(last.length).toBe(VIEWPORT.width * VIEWPORT.height * 3);
    },
    FFMPEG_TEST_TIMEOUT,
  );
});
