import { describe, it, expect } from "vitest";
import { demoReelConfigSchema } from "../src/schemas.js";

const baseConfig = {
  video: { resolution: "FHD" },
  cursor: "dot",
  motion: "smooth",
  typing: "humanlike",
  timing: "normal",
  steps: [{ action: "goto", url: "https://example.com" }],
};

describe("Strict user-facing schemas", () => {
  it("accepts a minimal valid config", () => {
    const result = demoReelConfigSchema.safeParse(baseConfig);
    expect(result.success).toBe(true);
  });

  it("rejects an unknown top-level key", () => {
    const result = demoReelConfigSchema.safeParse({ ...baseConfig, narratoin: "typo" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) =>
            issue.code === "unrecognized_keys" &&
            "keys" in issue &&
            issue.keys.includes("narratoin"),
        ),
      ).toBe(true);
    }
  });

  it("rejects an unknown nested key under video", () => {
    const result = demoReelConfigSchema.safeParse({
      ...baseConfig,
      video: { ...baseConfig.video, widht: 1280 },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) =>
            issue.code === "unrecognized_keys" && "keys" in issue && issue.keys.includes("widht"),
        ),
      ).toBe(true);
    }
  });

  it("rejects an unknown key on a step", () => {
    const result = demoReelConfigSchema.safeParse({
      ...baseConfig,
      steps: [{ action: "goto", url: "https://example.com", urll: "https://example.org" }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) =>
            issue.code === "unrecognized_keys" && "keys" in issue && issue.keys.includes("urll"),
        ),
      ).toBe(true);
    }
  });

  it("rejects odd custom resolution dimensions and accepts even ones", () => {
    const odd = demoReelConfigSchema.safeParse({
      ...baseConfig,
      video: { resolution: { width: 1279, height: 719 } },
    });
    expect(odd.success).toBe(false);
    if (!odd.success) {
      expect(odd.error.issues.some((issue) => issue.message.includes("must be even"))).toBe(true);
    }

    const even = demoReelConfigSchema.safeParse({
      ...baseConfig,
      video: { resolution: { width: 1280, height: 720 } },
    });
    expect(even.success).toBe(true);
  });
});
