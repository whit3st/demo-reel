import { describe, expect, it } from "vitest";
import { resolveZoom, type ZoomOverride } from "../src/schemas.js";
import type { CameraEvent, CameraFrame, EngageSource, Rect } from "../src/runner/camera-events.js";
import { easeInOutCubicAt, interpolate, MAX_PAN_PX_PER_SECOND } from "../src/runner/camera-math.js";
import { planCameraPath } from "../src/runner/camera-plan.js";
import type { Point } from "../src/runner/types.js";

const VIEWPORT = { width: 1280, height: 720 };
const ORIGIN = 1_000_000;
const FPS = 25;

const at = (ms: number) => ORIGIN + ms;

const plan = (events: CameraEvent[], durationMs = 6000) =>
  planCameraPath(events, { originMs: ORIGIN, durationMs, fps: FPS, viewport: VIEWPORT });

const rectAround = (x: number, y: number, size = 40): Rect => ({
  x: x - size / 2,
  y: y - size / 2,
  width: size,
  height: size,
});

const settings = (ms: number, overrides: ZoomOverride = {}): CameraEvent => ({
  kind: "settings",
  atMs: at(ms),
  settings: resolveZoom({ mode: "auto" }, overrides),
});

const engage = (
  ms: number,
  zoom: number,
  rect: Rect | null,
  source: EngageSource = "auto",
  target: string | null = null,
): CameraEvent => ({
  kind: "engage",
  atMs: at(ms),
  zoom,
  rect,
  source,
  target,
});

const action = (ms: number, rect: Rect | null = null): CameraEvent => ({
  kind: "action",
  atMs: at(ms),
  rect,
});

const release = (ms: number): CameraEvent => ({ kind: "release", atMs: at(ms) });

const pointer = (ms: number, point: Point): CameraEvent => ({
  kind: "pointer",
  atMs: at(ms),
  point,
});

const frameAt = (frames: CameraFrame[], ms: number) => {
  const frame = frames.find((candidate) => candidate.timeMs === ms);
  if (!frame) throw new Error(`no frame at ${ms} ms`);
  return frame;
};

const firstFrameFrom = (frames: CameraFrame[], ms: number) => {
  const frame = frames.find((candidate) => candidate.timeMs >= ms);
  if (!frame) throw new Error(`no frame at or after ${ms} ms`);
  return frame;
};

const lastFrameUpTo = (frames: CameraFrame[], ms: number) => {
  const frame = frames.findLast((candidate) => candidate.timeMs <= ms);
  if (!frame) throw new Error(`no frame at or before ${ms} ms`);
  return frame;
};

const framesBetween = (frames: CameraFrame[], fromMs: number, toMs: number) =>
  frames.filter((frame) => frame.timeMs >= fromMs && frame.timeMs <= toMs);

const expectCentre = (frame: CameraFrame, x: number, y: number) => {
  expect(frame.centre.x).toBeCloseTo(x, 6);
  expect(frame.centre.y).toBeCloseTo(y, 6);
};

describe("planCameraPath", () => {
  it("rests at full frame without events", () => {
    const frames = plan([], 2000);
    expect(frames).toHaveLength(50);
    expect(frames.map((frame) => frame.timeMs).slice(0, 3)).toEqual([0, 40, 80]);
    for (const frame of frames) {
      expect(frame.zoom).toBe(1);
      expect(frame.centre).toEqual({ x: 640, y: 360 });
    }
  });

  it("eases into an engagement over leadMs, centring the target", () => {
    const frames = plan([engage(1000, 1.5, rectAround(800, 400))]);

    expect(lastFrameUpTo(frames, 750).zoom).toBe(1);
    expect(frameAt(frames, 1000).zoom).toBe(1.5);
    expectCentre(frameAt(frames, 1000), 800, 400);

    const leadIn = framesBetween(frames, 760, 1000);
    for (let index = 1; index < leadIn.length; index++) {
      expect(leadIn[index].zoom).toBeGreaterThan(leadIn[index - 1].zoom);
    }
    expect(frameAt(frames, 880).zoom).toBeCloseTo(
      interpolate(1, 1.5, easeInOutCubicAt((880 - 750) / 250)),
      10,
    );
  });

  it("clamps the lead-in at the origin without negative-time frames", () => {
    const frames = plan([engage(100, 1.5, rectAround(800, 400))]);

    expect(frames[0].timeMs).toBe(0);
    expect(frames[0].zoom).toBeGreaterThan(1);
    expect(frames.every((frame) => frame.timeMs >= 0)).toBe(true);
    expect(firstFrameFrom(frames, 100).zoom).toBe(1.5);
  });

  it("clamps the centre so the crop stays inside the frame", () => {
    const topLeft = plan([engage(1000, 2, { x: 0, y: 0, width: 10, height: 10 })]);
    expectCentre(frameAt(topLeft, 1000), 320, 180);

    const bottomRight = plan([engage(1000, 2, { x: 1270, y: 710, width: 10, height: 10 })]);
    expectCentre(frameAt(bottomRight, 1000), 960, 540);
  });

  it("holds for settleMs after the action, then eases out over leadMs", () => {
    const frames = plan([engage(1000, 1.5, rectAround(800, 400)), action(2000)]);

    for (const frame of framesBetween(frames, 2000, 2600)) {
      expect(frame.zoom).toBe(1.5);
    }
    expect(frameAt(frames, 2640).zoom).toBeGreaterThan(1);
    const out = firstFrameFrom(frames, 2850);
    expect(out.zoom).toBe(1);
    expectCentre(out, 640, 360);
  });

  it("gives the ease-out a 200 ms floor", () => {
    const frames = plan([
      settings(0, { leadMs: 0 }),
      engage(1000, 1.5, rectAround(800, 400)),
      action(2000),
    ]);

    expect(frameAt(frames, 2600).zoom).toBe(1.5);
    expect(frameAt(frames, 2640).zoom).toBeGreaterThan(1);
    expect(frameAt(frames, 2760).zoom).toBeGreaterThan(1);
    expect(frameAt(frames, 2800).zoom).toBe(1);
  });

  it("pans between close engagements instead of bouncing", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400)),
      action(1300),
      engage(2000, 1.5, rectAround(500, 300)),
    ]);

    for (const frame of framesBetween(frames, 1300, 2000)) {
      expect(frame.zoom).toBeGreaterThanOrEqual(1.5);
    }
    expectCentre(frameAt(frames, 2000), 500, 300);
  });

  it("eases out between distant engagements", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400)),
      action(1300),
      engage(3300, 1.5, rectAround(500, 300)),
    ]);

    expect(framesBetween(frames, 1300, 3300).some((frame) => frame.zoom === 1)).toBe(true);
    expect(firstFrameFrom(frames, 3300).zoom).toBe(1.5);
  });

  it("holds one shot between engagements on the same target however far apart", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400), "auto", "#email"),
      action(1300),
      engage(4000, 1.5, rectAround(800, 400), "auto", "#email"),
      action(4300),
    ]);

    for (const frame of framesBetween(frames, 1000, 4300)) {
      expect(frame.zoom).toBe(1.5);
    }
  });

  it("eases out between distant engagements on different targets", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400), "auto", "#email"),
      action(1300),
      engage(4000, 1.5, rectAround(500, 300), "auto", "#password"),
    ]);

    expect(framesBetween(frames, 1300, 4000).some((frame) => frame.zoom === 1)).toBe(true);
  });

  it("lets a zoom-out end a same-target chain", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400), "step", "#email"),
      release(2000),
      engage(4500, 1.5, rectAround(800, 400), "auto", "#email"),
    ]);

    expect(framesBetween(frames, 2000, 4500).some((frame) => frame.zoom === 1)).toBe(true);
  });

  it("keeps the higher zoom when panning between shots", () => {
    const rising = plan([
      engage(1000, 1.5, rectAround(800, 400)),
      action(1300),
      engage(2000, 2, rectAround(500, 300)),
    ]);
    expect(frameAt(rising, 2000).zoom).toBe(2);
    for (const frame of framesBetween(rising, 1000, 2000)) {
      expect(frame.zoom).toBeGreaterThanOrEqual(1.5);
    }

    const falling = plan([
      engage(1000, 2, rectAround(800, 400)),
      action(1300),
      engage(2000, 1.5, rectAround(500, 300)),
    ]);
    for (const frame of framesBetween(falling, 1000, 2000)) {
      expect(frame.zoom).toBe(2);
    }
  });

  it("ignores the pointer while not zoomed", () => {
    const sweep = Array.from({ length: 65 }, (_, index) =>
      pointer(500 + index * 20, { x: index * 20, y: index * 11 }),
    );
    for (const frame of plan(sweep, 3000)) {
      expect(frame.zoom).toBe(1);
      expect(frame.centre).toEqual({ x: 640, y: 360 });
    }
  });

  it("follows the pointer past the dead zone with a capped pan", () => {
    const maxPanPerFrame = MAX_PAN_PX_PER_SECOND / FPS;
    const atEdge = Array.from({ length: 50 }, (_, index) =>
      pointer(1020 + index * 20, { x: 960 + (index % 2), y: 360 }),
    );
    const frames = plan([engage(1000, 2, rectAround(640, 360), "step"), ...atEdge], 2200);

    expectCentre(frameAt(frames, 1000), 640, 360);
    expect(frameAt(frames, 1040).centre.x).toBeCloseTo(640 + maxPanPerFrame, 6);
    const following = framesBetween(frames, 1000, 2000);
    for (let index = 1; index < following.length; index++) {
      const step = following[index].centre.x - following[index - 1].centre.x;
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThanOrEqual(maxPanPerFrame + 1e-9);
    }
    expect(frameAt(frames, 2000).centre.x).toBeGreaterThan(800);
  });

  it("holds an auto shot on its target while the pointer travels in from afar", () => {
    const target = rectAround(1000, 600, 60);
    const from = { x: 100, y: 100 };
    const to = { x: 1000, y: 600 };
    const travel = Array.from({ length: 26 }, (_, index) =>
      pointer(1000 + index * 20, {
        x: interpolate(from.x, to.x, index / 25),
        y: interpolate(from.y, to.y, index / 25),
      }),
    );
    const frames = plan([
      pointer(0, from),
      engage(1000, 1.5, target),
      ...travel,
      action(1600, target),
    ]);
    const anchor = frameAt(frames, 1000).centre;

    for (const frame of framesBetween(frames, 1000, 1600)) {
      expectCentre(frame, anchor.x, anchor.y);
    }
  });

  it("follows the pointer inside an auto shot once its action has landed", () => {
    const maxPanPerFrame = MAX_PAN_PX_PER_SECOND / FPS;
    const atEdge = Array.from({ length: 20 }, (_, index) =>
      pointer(1220 + index * 20, { x: 959 + (index % 2), y: 360 }),
    );
    const frames = plan(
      [
        pointer(1000, { x: 640, y: 360 }),
        engage(1000, 2, rectAround(640, 360)),
        action(1200, rectAround(640, 360)),
        ...atEdge,
      ],
      1700,
    );

    expectCentre(frameAt(frames, 1200), 640, 360);
    expect(frameAt(frames, 1240).centre.x).toBeCloseTo(640 + maxPanPerFrame, 6);
  });

  it("waits for the pointer to enter the crop before following after the action", () => {
    const frames = plan(
      [
        pointer(1000, { x: 40, y: 40 }),
        engage(1000, 2, rectAround(640, 360)),
        action(1200, rectAround(640, 360)),
        pointer(1300, { x: 30, y: 40 }),
        pointer(1400, { x: 340, y: 200 }),
      ],
      1700,
    );

    for (const frame of framesBetween(frames, 1000, 1360)) {
      expectCentre(frame, 640, 360);
    }
    expect(frameAt(frames, 1400).centre.x).toBeLessThan(640);
  });

  it("holds still while the pointer moves inside the dead zone", () => {
    const inside = Array.from({ length: 50 }, (_, index) =>
      pointer(1020 + index * 20, { x: 650 + (index % 2), y: 360 }),
    );
    const frames = plan([engage(1000, 2, rectAround(640, 360)), ...inside], 2200);

    for (const frame of framesBetween(frames, 1000, 2000)) {
      expectCentre(frame, 640, 360);
    }
  });

  it("re-centres on the action rect by the action time", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400)),
      action(2000, rectAround(800, 300)),
    ]);

    expectCentre(frameAt(frames, 1720), 800, 400);
    expectCentre(frameAt(frames, 2000), 800, 300);
  });

  it("eases out on release over max(leadMs, 200)", () => {
    const standard = plan([engage(1000, 1.5, rectAround(800, 400)), release(2000)]);
    expect(frameAt(standard, 2000).zoom).toBe(1.5);
    expect(frameAt(standard, 2240).zoom).toBeGreaterThan(1);
    expect(firstFrameFrom(standard, 2250).zoom).toBe(1);

    const short = plan([
      settings(0, { leadMs: 100 }),
      engage(1000, 1.5, rectAround(800, 400)),
      release(2000),
    ]);
    expect(frameAt(short, 2160).zoom).toBeGreaterThan(1);
    expect(frameAt(short, 2200).zoom).toBe(1);
  });

  it("releases when settings switch the mode off", () => {
    const frames = plan([
      settings(0),
      engage(1000, 1.5, rectAround(800, 400)),
      settings(2000, { mode: "off" }),
    ]);

    expect(frameAt(frames, 2000).zoom).toBe(1.5);
    expect(firstFrameFrom(frames, 2250).zoom).toBe(1);
  });

  it("honours engagements when the mode is off from the start", () => {
    const frames = plan([settings(0, { mode: "off" }), engage(1000, 1.5, rectAround(800, 400))]);

    expect(frameAt(frames, 1000).zoom).toBe(1.5);
    expect(frameAt(frames, 3000).zoom).toBe(1.5);
  });

  it("applies a mid-run settings change to later shots only", () => {
    const frames = plan([
      settings(0),
      engage(1000, 1.5, rectAround(800, 400)),
      action(1320),
      settings(1400, { settleMs: 0 }),
      engage(4000, 1.5, rectAround(500, 300)),
      action(4400),
    ]);

    expect(frameAt(frames, 1920).zoom).toBe(1.5);
    expect(frameAt(frames, 1960).zoom).toBeLessThan(1.5);
    expect(frameAt(frames, 4400).zoom).toBe(1.5);
    expect(frameAt(frames, 4440).zoom).toBeLessThan(1.5);
  });

  it("stops at the recording's end mid-hold", () => {
    const frames = plan([engage(1000, 1.5, rectAround(800, 400)), action(1300)], 1500);

    expect(frames).toHaveLength(38);
    expect(frames[frames.length - 1].timeMs).toBeLessThan(1500);
    expect(frames[frames.length - 1].zoom).toBe(1.5);
  });

  it("keeps the current centre for an engagement without a rect", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400)),
      action(1300),
      engage(1800, 2, null),
    ]);

    expect(frameAt(frames, 1800).zoom).toBe(2);
    expectCentre(frameAt(frames, 1800), 800, 400);
  });

  it("treats a zoom of 1 as an invisible centre move", () => {
    for (const frame of plan([engage(1000, 1, rectAround(800, 400))])) {
      expect(frame.zoom).toBe(1);
      expect(frame.centre).toEqual({ x: 640, y: 360 });
    }
  });

  it("holds a step shot through its actions until released", () => {
    const held = plan(
      [engage(1000, 1.5, rectAround(800, 400), "step"), action(2000), action(4000)],
      8000,
    );
    for (const frame of framesBetween(held, 1000, 6000)) {
      expect(frame.zoom).toBe(1.5);
    }

    const released = plan(
      [engage(1000, 1.5, rectAround(800, 400), "step"), action(2000), action(4000), release(7000)],
      8000,
    );
    expect(frameAt(released, 7000).zoom).toBe(1.5);
    expect(firstFrameFrom(released, 7250).zoom).toBe(1);
  });

  it("re-centres a targeted step shot on its action rect", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400), "step"),
      action(2000, rectAround(800, 300)),
    ]);
    expectCentre(frameAt(frames, 2000), 800, 300);
  });

  it("re-centres an untargeted auto shot on its action rect", () => {
    const frames = plan([engage(1000, 1.5, null), action(2000, rectAround(800, 300))]);
    expectCentre(frameAt(frames, 2000), 800, 300);
  });

  it("keeps an untargeted step shot's centre through actions", () => {
    const frames = plan([engage(1000, 1.5, null, "step"), action(2000, rectAround(800, 300))]);
    expectCentre(frameAt(frames, 2000), 640, 360);
  });

  it("lets an auto engagement replace a step shot and end after its settle", () => {
    const frames = plan([
      engage(1000, 1.5, rectAround(800, 400), "step"),
      engage(3000, 1.5, rectAround(500, 300)),
      action(3200),
    ]);

    for (const frame of framesBetween(frames, 1000, 3000)) {
      expect(frame.zoom).toBe(1.5);
    }
    expectCentre(frameAt(frames, 3000), 500, 300);
    expect(frameAt(frames, 3800).zoom).toBe(1.5);
    const out = firstFrameFrom(frames, 3200 + 600 + 250);
    expect(out.zoom).toBe(1);
    expectCentre(out, 640, 360);
  });
});
