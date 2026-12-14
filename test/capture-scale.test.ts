import { describe, expect, it } from "vitest";
import { demoReelConfigSchema } from "../src/schemas.js";
import type { DemoReelConfigInput } from "../src/schemas.js";
import { captureScaleFor } from "../src/browser/capture-scale.js";

const baseConfig = (): DemoReelConfigInput =>
  ({
    video: { resolution: { width: 1280, height: 720 } },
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
  }) as DemoReelConfigInput;

const parse = (input: DemoReelConfigInput) => demoReelConfigSchema.parse(input);

describe("captureScaleFor", () => {
  it("captures at 1x for a default config", () => {
    expect(captureScaleFor(parse(baseConfig()))).toBe(1);
  });

  it.each(["manual", "auto"] as const)("captures at 2x when video.zoom.mode is %s", (mode) => {
    const input = baseConfig();
    input.video = { ...input.video, zoom: { mode } };
    expect(captureScaleFor(parse(input))).toBe(2);
  });

  it("captures at 2x when a scene enables the camera", () => {
    const input = baseConfig();
    input.scenes = [
      { narration: "one", steps: [{ action: "goto", url: "https://example.com" }] },
      {
        narration: "two",
        zoom: { mode: "auto" },
        steps: [{ action: "goto", url: "https://example.com" }],
      },
    ];
    delete (input as { steps?: unknown }).steps;
    expect(captureScaleFor(parse(input))).toBe(2);
  });

  it("captures at 1x when scenes only restate mode off", () => {
    const input = baseConfig();
    input.scenes = [
      {
        narration: "one",
        zoom: { mode: "off" },
        steps: [{ action: "goto", url: "https://example.com" }],
      },
    ];
    delete (input as { steps?: unknown }).steps;
    expect(captureScaleFor(parse(input))).toBe(1);
  });

  it("captures at 2x when mode is off but a step is a zoom action", () => {
    const input = baseConfig();
    input.steps = [
      { action: "goto", url: "https://example.com" },
      { action: "zoom", direction: "in" },
    ];
    expect(captureScaleFor(parse(input))).toBe(2);
  });
});
