import type { CameraEvent, CameraFrame } from "./camera-events.js";
import {
  capPan,
  deadZoneOverflow,
  easeInOutCubicAt,
  interpolate,
  MAX_PAN_PX_PER_SECOND,
  type ViewportSize,
} from "./camera-math.js";
import { buildCameraTimeline, type CameraTimeline, type Tween } from "./camera-shots.js";
import type { Point } from "./types.js";

export type CameraPlanOptions = {
  originMs: number;
  durationMs: number;
  fps: number;
  viewport: ViewportSize;
};

const lastIndexStartedBy = (entries: readonly { startMs: number }[], atMs: number) => {
  let index = -1;
  while (index + 1 < entries.length && entries[index + 1].startMs <= atMs) index++;
  return index;
};

const easedProgress = (tween: Tween<unknown>, atMs: number) =>
  tween.endMs > tween.startMs
    ? easeInOutCubicAt((atMs - tween.startMs) / (tween.endMs - tween.startMs))
    : 1;

const zoomAt = (tweens: readonly Tween<number>[], atMs: number) => {
  const index = lastIndexStartedBy(tweens, atMs);
  if (index < 0) return 1;
  const from = index > 0 ? tweens[index - 1].to : 1;
  return interpolate(from, tweens[index].to, easedProgress(tweens[index], atMs));
};

const clampAxis = (value: number, size: number, zoom: number) => {
  const half = size / (2 * zoom);
  return Math.min(size - half, Math.max(half, value));
};

const clampCentre = (centre: Point, zoom: number, viewport: ViewportSize): Point => ({
  x: clampAxis(centre.x, viewport.width, zoom),
  y: clampAxis(centre.y, viewport.height, zoom),
});

const insideCrop = (point: Point, centre: Point, zoom: number, viewport: ViewportSize) =>
  Math.abs(point.x - centre.x) <= viewport.width / (2 * zoom) &&
  Math.abs(point.y - centre.y) <= viewport.height / (2 * zoom);

class CentreTracker {
  private centre: Point;
  private tweenFrom: Point;
  private enteredTween = -1;
  private settledTween = -1;
  private nextPointer = 0;
  private lastPointer: Point | null = null;
  private freedAnchor = -1;

  constructor(
    private readonly timeline: CameraTimeline,
    private readonly viewport: ViewportSize,
    private readonly maxPanPx: number,
  ) {
    this.centre = { x: viewport.width / 2, y: viewport.height / 2 };
    this.tweenFrom = this.centre;
  }

  advance(atMs: number, zoom: number): Point {
    const pointer = this.pointerMovedTo(atMs);
    const target =
      this.tweenTarget(atMs) ??
      (this.anchored(atMs, zoom) ? this.centre : this.follow(pointer, atMs, zoom));
    this.centre = clampCentre(target, zoom, this.viewport);
    return this.centre;
  }

  private pointerMovedTo(atMs: number): Point | null {
    const pointers = this.timeline.pointer;
    let latest: Point | null = null;
    while (this.nextPointer < pointers.length && pointers[this.nextPointer].atMs <= atMs) {
      latest = pointers[this.nextPointer].value;
      this.nextPointer++;
    }
    if (latest) this.lastPointer = latest;
    return latest;
  }

  private anchored(atMs: number, zoom: number): boolean {
    const anchors = this.timeline.anchors;
    const index = lastIndexStartedBy(anchors, atMs);
    if (index < 0 || index <= this.freedAnchor) return false;
    const anchor = anchors[index];
    if (atMs >= anchor.endMs) return false;
    if (atMs < anchor.actionMs) return true;
    if (this.lastPointer && insideCrop(this.lastPointer, this.centre, zoom, this.viewport)) {
      this.freedAnchor = index;
      return false;
    }
    return true;
  }

  private tweenTarget(atMs: number): Point | null {
    const index = lastIndexStartedBy(this.timeline.centre, atMs);
    if (index > this.enteredTween) {
      this.enteredTween = index;
      this.tweenFrom = this.centre;
    }
    if (index < 0 || index <= this.settledTween) return null;
    const tween = this.timeline.centre[index];
    if (atMs >= tween.endMs) this.settledTween = index;
    const progress = easedProgress(tween, atMs);
    return {
      x: interpolate(this.tweenFrom.x, tween.to.x, progress),
      y: interpolate(this.tweenFrom.y, tween.to.y, progress),
    };
  }

  private follow(pointer: Point | null, atMs: number, zoom: number): Point {
    if (!pointer) return this.centre;
    const crop = { width: this.viewport.width / zoom, height: this.viewport.height / zoom };
    const inCrop = {
      x: pointer.x - (this.centre.x - crop.width / 2),
      y: pointer.y - (this.centre.y - crop.height / 2),
    };
    const deadZones = this.timeline.deadZone;
    const deadZone = deadZones[lastIndexStartedBy(deadZones, atMs)].value;
    const step = capPan(deadZoneOverflow(inCrop, crop, deadZone), this.maxPanPx);
    return { x: this.centre.x + step.x, y: this.centre.y + step.y };
  }
}

export function planCameraPath(
  events: readonly CameraEvent[],
  options: CameraPlanOptions,
): CameraFrame[] {
  const timeline = buildCameraTimeline(events, options.viewport);
  const frameMs = 1000 / options.fps;
  const tracker = new CentreTracker(
    timeline,
    options.viewport,
    MAX_PAN_PX_PER_SECOND / options.fps,
  );
  const frames: CameraFrame[] = [];
  for (let index = 0; index * frameMs < options.durationMs; index++) {
    const timeMs = index * frameMs;
    const atMs = options.originMs + timeMs;
    const zoom = zoomAt(timeline.zoom, atMs);
    frames.push({ timeMs, zoom, centre: tracker.advance(atMs, zoom) });
  }
  return frames;
}
