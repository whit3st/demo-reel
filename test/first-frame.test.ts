import type { Page } from "playwright";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchFirstFrame } from "../src/browser/first-frame.js";

type OnFrame = (frame: { timestamp: number }) => void;

const createScreencastPage = () => {
  let onFrame: OnFrame = () => undefined;
  const start = vi.fn(async (options: { onFrame: OnFrame }) => {
    onFrame = options.onFrame;
  });
  const stop = vi.fn().mockResolvedValue(undefined);
  return {
    page: { screencast: { start, stop } } as object as Page,
    stop,
    paint: (timestamp: number) => onFrame({ timestamp }),
  };
};

describe("watchFirstFrame", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the first frame's timestamp and ignores later frames", async () => {
    const { page, paint, stop } = createScreencastPage();
    const firstFrameAt = await watchFirstFrame(page, 1000);
    paint(5000.4);
    paint(5016.7);

    await expect(firstFrameAt()).resolves.toBe(5000);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("waits for a frame that has not been painted yet", async () => {
    const { page, paint } = createScreencastPage();
    const firstFrameAt = await watchFirstFrame(page, 1000);
    const result = firstFrameAt();
    paint(7000);

    await expect(result).resolves.toBe(7000);
  });

  it("fails and stops watching when no frame arrives in time", async () => {
    const { page, stop } = createScreencastPage();
    const firstFrameAt = await watchFirstFrame(page, 1000);
    const result = expect(firstFrameAt()).rejects.toThrow(
      "The browser did not capture a recording frame within 1000ms",
    );
    await vi.advanceTimersByTimeAsync(1000);

    await result;
    expect(stop).toHaveBeenCalledOnce();
  });
});
