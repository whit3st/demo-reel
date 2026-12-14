import { describe, expect, it } from "vitest";
import { demoReelConfigSchema } from "../src/schemas.js";
import type { DemoReelConfigInput } from "../src/schemas.js";
import { captureScaleFor, captureSize } from "../src/browser/capture-scale.js";

const baseFields = (): DemoReelConfigInput =>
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
  }) as DemoReelConfigInput;

const baseConfig = (): DemoReelConfigInput => ({
  ...baseFields(),
  steps: [{ action: "goto", url: "https://example.com" }],
});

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
    const input = baseFields();
    input.scenes = [
      { narration: "one", steps: [{ action: "goto", url: "https://example.com" }] },
      {
        narration: "two",
        zoom: { mode: "auto" },
        steps: [{ action: "goto", url: "https://example.com" }],
      },
    ];
    expect(captureScaleFor(parse(input))).toBe(2);
  });

  it("captures at 1x when scenes only restate mode off", () => {
    const input = baseFields();
    input.scenes = [
      {
        narration: "one",
        zoom: { mode: "off" },
        steps: [{ action: "goto", url: "https://example.com" }],
      },
    ];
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

  it.each([
    ["HD", 2],
    ["FHD", 2],
    ["2K", 1.5],
    ["4K", 1],
  ] as const)("caps the %s camera capture at 3840x2160 (scale %s)", (resolution, scale) => {
    const input = baseConfig();
    input.video = { resolution, zoom: { mode: "auto" } };
    expect(captureScaleFor(parse(input))).toBe(scale);
  });

  it("never captures below 1x for a resolution above 4K", () => {
    const input = baseConfig();
    input.video = { resolution: { width: 5120, height: 2880 }, zoom: { mode: "auto" } };
    expect(captureScaleFor(parse(input))).toBe(1);
  });
});

describe("captureSize", () => {
  it.each([
    [{ width: 1280, height: 720 }, 2, { width: 2560, height: 1440 }],
    [{ width: 1920, height: 1080 }, 2, { width: 3840, height: 2160 }],
    [{ width: 2560, height: 1440 }, 1.5, { width: 3840, height: 2160 }],
    [{ width: 3840, height: 2160 }, 1, { width: 3840, height: 2160 }],
  ])("scales %o by %s to %o", (viewport, scale, expected) => {
    expect(captureSize(viewport, scale)).toEqual(expected);
  });

  it("rounds a fractional capture to whole pixels", () => {
    expect(captureSize({ width: 1001, height: 601 }, 1.5)).toEqual({ width: 1502, height: 902 });
  });
});
