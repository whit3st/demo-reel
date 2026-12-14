import { beforeEach, describe, expect, it, vi } from "vitest";

const { processVideoWithAudio } = vi.hoisted(() => ({ processVideoWithAudio: vi.fn() }));

vi.mock("../src/video-handler.js", () => ({ processVideoWithAudio }));

import { AudioMixStage } from "../src/stages/audio-mix.js";
import { PipelineContext } from "../src/pipeline/context.js";
import { demoReelConfigSchema, type DemoReelConfigInput } from "../src/schemas.js";
import type { CameraTrack } from "../src/video-handler.js";

const config = demoReelConfigSchema.parse({
  video: { resolution: { width: 1280, height: 720 }, zoom: { mode: "manual" } },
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

const makeCtx = () => {
  const ctx = new PipelineContext({
    config,
    configPath: "/proj/demo.json",
    outputPath: "/out/demo.webm",
    verbose: false,
    dryRun: false,
    headed: false,
    noCache: false,
  });
  ctx.tempVideoPath = "/tmp/video.webm";
  return ctx;
};

describe("AudioMixStage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    processVideoWithAudio.mockResolvedValue({
      finalPath: "/out/demo.webm",
      narrationPlacements: [],
      warnings: [],
      videoTime: { originMs: 0, scale: 1 },
    });
  });

  it("hands the recorded camera track to the final encode", async () => {
    const ctx = makeCtx();
    const cameraTrack: CameraTrack = {
      events: [{ kind: "release", atMs: 1_000_010 }],
      recordingStartedAt: 1_000_000,
      captureScale: 2,
      viewport: { width: 1280, height: 720 },
    };
    ctx.recordingTimeline = { preRollMs: 4000, tailMs: 1500 };
    ctx.cameraTrack = cameraTrack;

    await new AudioMixStage().run(ctx);

    expect(processVideoWithAudio.mock.calls[0][6]).toEqual({
      timeline: { preRollMs: 4000, tailMs: 1500 },
      span: "scenes",
      camera: cameraTrack,
    });
  });
});
