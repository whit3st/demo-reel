import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("playwright", () => ({ chromium: { launch: vi.fn() } }));

import { humanScroll } from "../src/runner/motion.js";
import { createFakePage, asPage, type FakePage } from "./helpers/fake-page.js";
import type { MotionConfig } from "../src/schemas.js";

const motion = {} as MotionConfig;

const wheelDeltas = (page: FakePage) =>
  page.mouse.wheel.mock.calls.map(([x, y]) => ({ x: x as number, y: y as number }));

const sumDeltas = (page: FakePage) =>
  wheelDeltas(page).reduce((acc, d) => ({ x: acc.x + d.x, y: acc.y + d.y }), { x: 0, y: 0 });

/**
 * humanScroll eases a scroll across several mouse.wheel calls. Each call sends
 * the *difference* between the eased target and what has been scrolled so far,
 * which is the only way to avoid rounding drift accumulating across frames — and
 * exactly where an off-by-one in the loop bounds would silently under-scroll,
 * leaving the page a few pixels short with nothing failing.
 */
describe("humanScroll", () => {
  let page: FakePage;

  const elapse = (ms: number) => vi.setSystemTime(Date.now() + ms);

  const durationOf = async (dx: number, dy: number) => {
    const startedAt = Date.now();
    await humanScroll(asPage(page), dx, dy, motion);
    return Date.now() - startedAt;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    page = createFakePage();
    page.waitForTimeout.mockImplementation(async (ms: number) => {
      elapse(ms);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("total distance", () => {
    it.each([
      [0, 500],
      [0, 1000],
      [0, 137],
      [250, 0],
      [-400, 0],
      [0, -640],
      [300, 300],
      [-120, 480],
    ])("scrolls exactly (%s, %s) in total", async (dx, dy) => {
      await humanScroll(asPage(page), dx, dy, motion);

      expect(sumDeltas(page)).toEqual({ x: dx, y: dy });
    });

    // easeInOutCubic(steps/steps) must be exactly 1, otherwise the final
    // position falls short of the requested delta.
    it("lands exactly on target for a delta that does not divide evenly across frames", async () => {
      await humanScroll(asPage(page), 0, 999, motion);

      expect(sumDeltas(page).y).toBe(999);
    });
  });

  describe("duration", () => {
    it("takes 0.4ms per pixel", async () => {
      expect(await durationOf(0, 1000)).toBe(400);
    });

    it("is sized by the dominant axis", async () => {
      expect(await durationOf(-1000, 40)).toBe(400);
    });

    it("never drops below 100ms, so a short scroll still eases", async () => {
      const duration = await durationOf(0, 10);

      expect(duration).toBeGreaterThanOrEqual(100);
      expect(duration).toBeLessThan(110);
    });

    it("does not grow when each wheel event is slow", async () => {
      page.mouse.wheel.mockImplementation(async () => {
        elapse(30);
      });

      expect(await durationOf(0, 1000)).toBeLessThanOrEqual(430);
      expect(sumDeltas(page).y).toBe(1000);
    });
  });

  describe("smoothness", () => {
    it("moves the page at least once per frame of a 60 fps recording", async () => {
      const duration = await durationOf(0, 1400);

      expect(page.mouse.wheel.mock.calls.length).toBeGreaterThanOrEqual((duration / 1000) * 60);
    });

    it("sends no empty wheel events", async () => {
      await humanScroll(asPage(page), 0, 10, motion);

      expect(wheelDeltas(page)).not.toContainEqual({ x: 0, y: 0 });
    });
  });

  describe("no-op", () => {
    it("does not touch the wheel when both deltas are zero", async () => {
      await humanScroll(asPage(page), 0, 0, motion);

      expect(page.mouse.wheel).not.toHaveBeenCalled();
      expect(page.waitForTimeout).not.toHaveBeenCalled();
    });
  });

  describe("easing shape", () => {
    // Every increment must point the same way as the overall scroll; a negative
    // increment would visibly jerk the page backwards mid-scroll.
    it("never reverses direction mid-scroll", async () => {
      await humanScroll(asPage(page), 0, 640, motion);

      for (const delta of wheelDeltas(page)) {
        expect(delta.y).toBeGreaterThanOrEqual(0);
      }
    });

    it("moves fastest in the middle (ease-in-out)", async () => {
      await humanScroll(asPage(page), 0, 1600, motion);

      const deltas = wheelDeltas(page).map((d) => d.y);
      const middle = deltas[Math.floor(deltas.length / 2)];

      expect(middle).toBeGreaterThan(deltas[0]);
      expect(middle).toBeGreaterThan(deltas[deltas.length - 1]);
    });
  });
});
