import type { Locator, Page } from "playwright";
import type { MotionConfig } from "../schemas.js";
import type { RandomSource } from "../random.js";
import type { Point, MouseState } from "./types.js";
import { clamp, applyJitter, getLocatorCenter } from "./utils.js";

const MOTION_OFFSET_JITTER = 0.15;

export const cubicBezierPoint = (t: number, p0: Point, p1: Point, p2: Point, p3: Point): Point => {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;

  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
};

export const easeInOutCubic = (t: number) => {
  if (t < 0.5) {
    return 4 * t * t * t;
  }

  return 1 - Math.pow(-2 * t + 2, 3) / 2;
};

const easingLookup = {
  easeInOutCubic,
} as const;

export const getBezierControlPoints = (
  start: Point,
  end: Point,
  motion: MotionConfig,
  rng?: RandomSource,
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy);

  if (distance === 0) {
    return { control1: start, control2: end };
  }

  const dominantAxis = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
  const curveDirection = dominantAxis >= 0 ? 1 : -1;
  const perpendicular = { x: -dy / distance, y: dx / distance };
  const baseOffset = clamp(
    distance * motion.curve.offsetRatio,
    motion.curve.offsetMin,
    motion.curve.offsetMax,
  );
  const offset = applyJitter(baseOffset, MOTION_OFFSET_JITTER, rng) * curveDirection;

  return {
    control1: {
      x: start.x + dx * 0.25 + perpendicular.x * offset,
      y: start.y + dy * 0.25 + perpendicular.y * offset,
    },
    control2: {
      x: start.x + dx * 0.75 + perpendicular.x * offset,
      y: start.y + dy * 0.75 + perpendicular.y * offset,
    },
  };
};

const ensureMouseStart = async (page: Page, state: MouseState, start: Point) => {
  if (state.initialized) {
    return;
  }

  await page.mouse.move(start.x, start.y);
  state.position = start;
  state.initialized = true;
  state.onPointerMove?.(start);
};

const MIN_FRAME_MS = 8;

// Drives motion by elapsed wall-clock time, not a fixed step count. Each input
// event costs a CDP round-trip (~15-25ms), which a fixed-step model ignores: its
// real duration stretches with distance and recording load, desyncing recordings
// from dry-run timing. Here the duration stays faithful and the frame count
// adapts to the machine.
const driveOverTime = async (
  page: Page,
  durationMs: number,
  drawFrame: (progress: number) => Promise<void>,
) => {
  const startedAt = Date.now();

  for (;;) {
    const frameStart = Date.now();
    const progress = Math.min(1, (frameStart - startedAt) / durationMs);
    await drawFrame(progress);

    if (progress >= 1) {
      break;
    }

    const frameElapsed = Date.now() - frameStart;
    if (frameElapsed < MIN_FRAME_MS) {
      await page.waitForTimeout(MIN_FRAME_MS - frameElapsed);
    }
  }
};

export const moveMouseBezier = async (
  page: Page,
  state: MouseState,
  targetX: number,
  targetY: number,
  motion: MotionConfig,
  rng?: RandomSource,
) => {
  const start = state.position;
  const end = { x: targetX, y: targetY };
  const distance = Math.hypot(end.x - start.x, end.y - start.y);

  if (distance === 0) {
    return;
  }

  if (motion.moveDurationMs === 0) {
    await page.mouse.move(targetX, targetY);
    state.position = end;
    state.onPointerMove?.(end);
    return;
  }

  const { control1, control2 } = getBezierControlPoints(start, end, motion, rng);
  const easing = easingLookup[motion.curve.easing];

  await driveOverTime(page, motion.moveDurationMs, async (progress) => {
    const point = cubicBezierPoint(easing(progress), start, control1, control2, end);
    await page.mouse.move(point.x, point.y);
    state.onPointerMove?.(point);
  });

  state.position = end;
};

export const humanClick = async (
  page: Page,
  locator: Locator,
  state: MouseState,
  motion: MotionConfig,
  start: Point,
  rng?: RandomSource,
) => {
  const target = await getLocatorCenter(locator);

  await ensureMouseStart(page, state, start);
  await moveMouseBezier(page, state, target.x, target.y, motion, rng);
  await page.waitForTimeout(motion.clickDelayMs);
  await page.mouse.down();
  await page.waitForTimeout(motion.clickDelayMs);
  await page.mouse.up();
};

export const humanMoveToLocator = async (
  page: Page,
  locator: Locator,
  state: MouseState,
  motion: MotionConfig,
  start: Point,
  rng?: RandomSource,
) => {
  const target = await getLocatorCenter(locator);

  await ensureMouseStart(page, state, start);
  await moveMouseBezier(page, state, target.x, target.y, motion, rng);
  return target;
};

const SCROLL_MS_PER_PX = 0.4;
const MIN_SCROLL_MS = 100;

export const humanScroll = async (
  page: Page,
  deltaX: number,
  deltaY: number,
  _motion: MotionConfig,
) => {
  const totalDistance = Math.max(Math.abs(deltaX), Math.abs(deltaY));
  if (totalDistance === 0) {
    return;
  }

  const durationMs = Math.max(MIN_SCROLL_MS, totalDistance * SCROLL_MS_PER_PX);
  let scrolledX = 0;
  let scrolledY = 0;

  await driveOverTime(page, durationMs, async (progress) => {
    const eased = easeInOutCubic(progress);
    const targetX = Math.round(deltaX * eased);
    const targetY = Math.round(deltaY * eased);
    if (targetX === scrolledX && targetY === scrolledY) {
      return;
    }

    await page.mouse.wheel(targetX - scrolledX, targetY - scrolledY);
    scrolledX = targetX;
    scrolledY = targetY;
  });
};
