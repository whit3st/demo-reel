import { join } from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mkdirMock,
  readFileMock,
  writeFileMock,
  unlinkMock,
  copyFileMock,
  measureMediaDurationMsMock,
  mergeAudioVideoMock,
  reencodeVideoMock,
} = vi.hoisted(() => ({
  mkdirMock: vi.fn(),
  readFileMock: vi.fn(),
  writeFileMock: vi.fn(),
  unlinkMock: vi.fn(),
  copyFileMock: vi.fn(),
  measureMediaDurationMsMock: vi.fn(),
  mergeAudioVideoMock: vi.fn(),
  reencodeVideoMock: vi.fn(),
}));

vi.mock("fs/promises", () => ({
  mkdir: mkdirMock,
  readFile: readFileMock,
  writeFile: writeFileMock,
  unlink: unlinkMock,
  rmdir: vi.fn(),
  copyFile: copyFileMock,
  stat: vi.fn(),
}));

vi.mock("../src/audio-processor.js", () => ({
  mergeAudioVideo: mergeAudioVideoMock,
  resolveAudioPaths: (audio: unknown) => audio,
}));

vi.mock("../src/ffmpeg/utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ffmpeg/utils.js")>()),
  measureMediaDurationMs: measureMediaDurationMsMock,
  reencodeVideo: reencodeVideoMock,
}));

vi.mock("playwright", () => ({ chromium: { launch: vi.fn() } }));

import { processVideoWithAudio, type CameraTrack } from "../src/video-handler.js";
import { buildCameraFilter, buildCameraSendcmd } from "../src/ffmpeg/camera-filter.js";
import { planCameraPath } from "../src/runner/camera-plan.js";
import type { AudioConfig } from "../src/audio-processor.js";
import type { CameraEvent } from "../src/runner/camera-events.js";
import type { SceneTimestamp } from "../src/runner/types.js";

const VIEWPORT = { width: 1280, height: 720 };
const STARTED_AT = 1_000_000;
const RECORDED_MS = 10_000;
const TIMELINE = { preRollMs: 3000, tailMs: 1000 };
const SCENES: SceneTimestamp[] = [
  { sceneIndex: 0, narration: "line 0", startMs: 0, endMs: 6000, isIntro: false },
];

const ZOOM_EVENTS: CameraEvent[] = [
  { kind: "engage", atMs: STARTED_AT + 4000, zoom: 1.5, rect: null, source: "step", target: null },
  { kind: "release", atMs: STARTED_AT + 7000 },
];

const track = (overrides: Partial<CameraTrack> = {}): CameraTrack => ({
  events: ZOOM_EVENTS,
  recordingStartedAt: STARTED_AT,
  captureScale: 2,
  viewport: VIEWPORT,
  fps: 25,
  ...overrides,
});

const expectedScript = (camera: CameraTrack, trimStartMs: number) =>
  buildCameraSendcmd(
    planCameraPath(camera.events, {
      originMs: camera.recordingStartedAt,
      durationMs: RECORDED_MS,
      fps: camera.fps,
      viewport: camera.viewport,
    }),
    { trimStartMs, captureScale: camera.captureScale, viewport: camera.viewport },
  );

const writtenScript = () => {
  expect(writeFileMock).toHaveBeenCalledTimes(1);
  const [path, content] = writeFileMock.mock.calls[0];
  return { path: String(path), content: String(content) };
};

const narrationManifest = () =>
  JSON.stringify({
    version: 1,
    processingVersion: "v5-no-volume-normalization",
    audioPath: "out/narration.mp3",
    clips: [
      {
        sceneIndex: 0,
        stepIndex: 0,
        narration: "line 0",
        filePath: "clips/clip-0.mp3",
        audioDurationMs: 500,
        audioOffsetMs: 0,
        gapAfterMs: 0,
      },
    ],
  });

const narration: AudioConfig = { narrationManifest: "/out/m.json" };

const silent = (options: Parameters<typeof processVideoWithAudio>[6]) =>
  processVideoWithAudio(
    "/tmp/temp.webm",
    "/out/demo.webm",
    undefined,
    "/workspace/project",
    SCENES,
    "auto",
    options,
  );

const narrated = (options: Parameters<typeof processVideoWithAudio>[6]) =>
  processVideoWithAudio(
    "/tmp/temp.webm",
    "/out/demo.mp4",
    narration,
    "/workspace/project",
    SCENES,
    "auto",
    options,
  );

describe("processVideoWithAudio camera rendering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mkdirMock.mockResolvedValue(undefined);
    writeFileMock.mockResolvedValue(undefined);
    unlinkMock.mockResolvedValue(undefined);
    readFileMock.mockResolvedValue(narrationManifest());
    measureMediaDurationMsMock.mockResolvedValue(RECORDED_MS);
    reencodeVideoMock.mockResolvedValue(undefined);
    mergeAudioVideoMock.mockResolvedValue("/out/demo.mp4");
  });

  describe("a silent run", () => {
    it("encodes through the camera filter instead of copying the recording", async () => {
      const camera = track();

      await silent({ camera });

      const script = writtenScript();
      expect(script.content).toBe(expectedScript(camera, 0));
      expect(copyFileMock).not.toHaveBeenCalled();
      expect(reencodeVideoMock).toHaveBeenCalledWith("/tmp/temp.webm", "/out/demo.webm", {
        videoFilter: buildCameraFilter({
          scriptPath: script.path,
          captureScale: 2,
          viewport: VIEWPORT,
        }),
      });
    });

    it("plans the camera at the recording's frame rate", async () => {
      const camera = track({ fps: 60 });

      await silent({ camera });

      const { content } = writtenScript();
      expect(content).toBe(expectedScript(camera, 0));
      expect(content).not.toBe(expectedScript(track(), 0));
    });

    it("writes the script into the temp directory and deletes it after the encode", async () => {
      await silent({ camera: track() });

      const script = writtenScript();
      expect(script.path.startsWith(join(process.cwd(), ".demo-reel-temp"))).toBe(true);
      expect(unlinkMock).toHaveBeenCalledWith(script.path);
      expect(unlinkMock.mock.invocationCallOrder[0]).toBeGreaterThan(
        reencodeVideoMock.mock.invocationCallOrder[0],
      );
    });

    it("deletes the script even when the encode fails", async () => {
      reencodeVideoMock.mockRejectedValue(new Error("ffmpeg died"));

      await expect(silent({ camera: track() })).rejects.toThrow("ffmpeg died");

      expect(unlinkMock).toHaveBeenCalledWith(writtenScript().path);
    });

    it("places camera time from the trim start when the pre-roll is cut", async () => {
      const camera = track();

      await silent({ camera, timeline: TIMELINE, span: "scenes" });

      const script = writtenScript();
      expect(script.content).toBe(expectedScript(camera, TIMELINE.preRollMs));
      expect(reencodeVideoMock).toHaveBeenCalledWith("/tmp/temp.webm", "/out/demo.webm", {
        trim: { startMs: 3000, durationMs: 6000 },
        videoFilter: buildCameraFilter({
          scriptPath: script.path,
          captureScale: 2,
          viewport: VIEWPORT,
        }),
      });
    });

    it("still downscales a 2x capture that never zooms, without a script", async () => {
      await silent({ camera: track({ events: [] }) });

      expect(writeFileMock).not.toHaveBeenCalled();
      expect(copyFileMock).not.toHaveBeenCalled();
      expect(reencodeVideoMock).toHaveBeenCalledWith("/tmp/temp.webm", "/out/demo.webm", {
        videoFilter: buildCameraFilter({ captureScale: 2, viewport: VIEWPORT }),
      });
    });

    it("copies the recording exactly as before at 1x with nothing to zoom", async () => {
      await silent({ camera: track({ captureScale: 1, events: [] }) });

      expect(reencodeVideoMock).not.toHaveBeenCalled();
      expect(measureMediaDurationMsMock).not.toHaveBeenCalled();
      expect(writeFileMock).not.toHaveBeenCalled();
      expect(copyFileMock).toHaveBeenCalledWith("/tmp/temp.webm", "/out/demo.webm");
    });

    it("trims exactly as before at 1x with nothing to zoom", async () => {
      await silent({
        camera: track({ captureScale: 1, events: [] }),
        timeline: TIMELINE,
        span: "scenes",
      });

      expect(reencodeVideoMock.mock.calls).toEqual([
        ["/tmp/temp.webm", "/out/demo.webm", { trim: { startMs: 3000, durationMs: 6000 } }],
      ]);
      expect(writeFileMock).not.toHaveBeenCalled();
    });
  });

  describe("recording duration", () => {
    it("probes the recording once on a trimmed silent camera run", async () => {
      await silent({ camera: track(), timeline: TIMELINE, span: "scenes" });

      expect(measureMediaDurationMsMock).toHaveBeenCalledTimes(1);
    });

    it("probes the recording once on a narrated camera run", async () => {
      await narrated({ camera: track(), timeline: TIMELINE, span: "scenes" });

      expect(measureMediaDurationMsMock).toHaveBeenCalledTimes(1);
    });

    it("warns and keeps the untrimmed, unzoomed recording when a silent probe fails", async () => {
      measureMediaDurationMsMock.mockRejectedValue(new Error("ffprobe not found"));

      const result = await silent({ camera: track(), timeline: TIMELINE, span: "scenes" });

      expect(writeFileMock).not.toHaveBeenCalled();
      expect(reencodeVideoMock.mock.calls).toEqual([
        [
          "/tmp/temp.webm",
          "/out/demo.webm",
          { videoFilter: buildCameraFilter({ captureScale: 2, viewport: VIEWPORT }) },
        ],
      ]);
      expect(result.warnings).toEqual([
        expect.stringMatching(/Could not measure recorded video duration.*not trimmed.*ffprobe/),
        expect.stringMatching(/Could not measure recorded video duration.*zoom.*ffprobe/),
      ]);
    });

    it("warns and merges without the zoom when a narrated probe fails", async () => {
      measureMediaDurationMsMock.mockRejectedValue(new Error("ffprobe not found"));

      const result = await narrated({ camera: track(), timeline: TIMELINE, span: "scenes" });

      expect(writeFileMock).not.toHaveBeenCalled();
      expect(mergeAudioVideoMock).toHaveBeenCalledWith(
        expect.objectContaining({
          videoFilter: buildCameraFilter({ captureScale: 2, viewport: VIEWPORT }),
        }),
      );
      expect(result.warnings).toContainEqual(
        expect.stringMatching(/Could not measure recorded video duration.*zoom.*ffprobe/),
      );
    });
  });

  describe("camera script cleanup", () => {
    it("propagates the encode error unchanged when cleanup also fails", async () => {
      const encodeError = new Error("ffmpeg died");
      reencodeVideoMock.mockRejectedValue(encodeError);
      unlinkMock.mockRejectedValue(new Error("EBUSY"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      await expect(silent({ camera: track() })).rejects.toBe(encodeError);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/Could not remove camera script .*EBUSY/),
      );
      warn.mockRestore();
    });

    it("reports a failed cleanup after the encode without discarding the video", async () => {
      unlinkMock.mockRejectedValue(new Error("EBUSY"));

      const result = await silent({ camera: track() });

      expect(result.finalPath).toBe("/out/demo.webm");
      expect(result.warnings).toEqual([
        expect.stringMatching(/Could not remove camera script .*EBUSY/),
      ]);
    });
  });

  describe("a 4K run with the capture capped at 1x", () => {
    it("still renders the zoom and warns that it is upscaled", async () => {
      const camera = track({ captureScale: 1 });

      const result = await silent({ camera });

      expect(writtenScript().content).toBe(expectedScript(camera, 0));
      expect(result.warnings).toEqual([expect.stringContaining("upscaled")]);
    });

    it("warns on a narrated run too", async () => {
      const result = await narrated({ camera: track({ captureScale: 1 }) });

      expect(result.warnings).toContainEqual(expect.stringContaining("upscaled"));
    });

    it("does not warn when the capture has headroom or nothing zooms", async () => {
      expect((await silent({ camera: track() })).warnings).toEqual([]);
      expect((await silent({ camera: track({ captureScale: 1, events: [] }) })).warnings).toEqual(
        [],
      );
    });
  });

  describe("a narrated run", () => {
    it("hands mergeAudioVideo the camera filter, timed from the narration trim", async () => {
      const camera = track();

      await narrated({ camera, timeline: TIMELINE, span: "scenes" });

      const script = writtenScript();
      expect(script.content).toBe(expectedScript(camera, 3000));
      expect(mergeAudioVideoMock).toHaveBeenCalledWith(
        expect.objectContaining({
          trim: { startMs: 3000, durationMs: 6000 },
          videoFilter: buildCameraFilter({
            scriptPath: script.path,
            captureScale: 2,
            viewport: VIEWPORT,
          }),
        }),
      );
      expect(unlinkMock).toHaveBeenCalledWith(script.path);
    });

    it("times the camera from zero when the whole session is kept", async () => {
      const camera = track();

      await narrated({ camera, timeline: TIMELINE, span: "session" });

      expect(writtenScript().content).toBe(expectedScript(camera, 0));
    });

    it("merges exactly as before at 1x with nothing to zoom", async () => {
      await narrated({ timeline: TIMELINE, span: "scenes" });
      const before = mergeAudioVideoMock.mock.calls[0];
      vi.clearAllMocks();
      readFileMock.mockResolvedValue(narrationManifest());
      measureMediaDurationMsMock.mockResolvedValue(RECORDED_MS);
      mergeAudioVideoMock.mockResolvedValue("/out/demo.mp4");

      await narrated({
        camera: track({ captureScale: 1, events: [] }),
        timeline: TIMELINE,
        span: "scenes",
      });

      expect(mergeAudioVideoMock.mock.calls).toEqual([before]);
      expect(Object.keys(before[0])).not.toContain("videoFilter");
      expect(writeFileMock).not.toHaveBeenCalled();
    });
  });
});
