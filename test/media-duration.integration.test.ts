import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getFfmpegPath,
  measureAudioDuration,
  measureMediaDurationMs,
  runFFmpeg,
} from "../src/ffmpeg/utils.js";

const FFMPEG_TEST_TIMEOUT = 60000;

describe("media duration (integration)", () => {
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "demo-reel-duration-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it(
    "measures a video with the bundled ffmpeg alone",
    async () => {
      const video = join(dir, "video.webm");
      await runFFmpeg(await getFfmpegPath(), [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=320x180:r=25:d=2.5",
        "-c:v",
        "libvpx-vp9",
        video,
      ]);

      expect(await measureMediaDurationMs(video)).toBeCloseTo(2500, -2);
    },
    FFMPEG_TEST_TIMEOUT,
  );

  it(
    "measures an audio buffer",
    async () => {
      const clip = join(dir, "clip.mp3");
      await runFFmpeg(await getFfmpegPath(), [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1.5:sample_rate=48000",
        clip,
      ]);

      expect(await measureAudioDuration(await readFile(clip))).toBeCloseTo(1500, -2);
    },
    FFMPEG_TEST_TIMEOUT,
  );

  it("rejects a file that is not media", async () => {
    const junk = join(dir, "junk.webm");
    await writeFile(junk, "not a video");

    await expect(measureMediaDurationMs(junk)).rejects.toThrow(/Could not read the duration/);
  });
});
