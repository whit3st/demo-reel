import { resolveZoom, type ZoomSettings } from "../schemas.js";
import type { CameraEvent, EngageSource, Rect } from "./camera-events.js";
import type { ViewportSize } from "./camera-math.js";
import type { Point } from "./types.js";

export type Tween<T> = { startMs: number; endMs: number; to: T };
export type Timed<T> = { atMs: number; value: T };
export type Setting<T> = { startMs: number; value: T };
export type Anchor = { startMs: number; actionMs: number; endMs: number };

export type CameraTimeline = {
  zoom: Tween<number>[];
  centre: Tween<Point>[];
  deadZone: Setting<number>[];
  pointer: Timed<Point>[];
  anchors: Anchor[];
};

type EngageEvent = Extract<CameraEvent, { kind: "engage" }>;

type Shot = {
  zoom: number;
  source: EngageSource;
  targeted: boolean;
  target: string | null;
  settings: ZoomSettings;
  holdUntilMs: number | null;
  released: boolean;
};

const MIN_EASE_OUT_MS = 200;

const easeOutMs = (settings: ZoomSettings) => Math.max(settings.leadMs, MIN_EASE_OUT_MS);

const chains = (shot: Shot, target: string | null) =>
  !shot.released && target !== null && shot.target === target;

const rectCentre = (rect: Rect): Point => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2,
});

const pushTween = <T>(track: Tween<T>[], startMs: number, endMs: number, to: T) => {
  const previousEnd = track.length > 0 ? track[track.length - 1].endMs : -Infinity;
  const start = Math.max(startMs, previousEnd);
  track.push({ startMs: start, endMs: Math.max(endMs, start), to });
};

class TimelineBuilder {
  private readonly timeline: CameraTimeline;
  private readonly home: Point;
  private settings = resolveZoom();
  private shot: Shot | null = null;
  private openAnchor: Omit<Anchor, "endMs"> | null = null;

  constructor(viewport: ViewportSize) {
    this.home = { x: viewport.width / 2, y: viewport.height / 2 };
    this.timeline = {
      zoom: [],
      centre: [],
      deadZone: [{ startMs: -Infinity, value: this.settings.deadZone }],
      pointer: [],
      anchors: [],
    };
  }

  apply(event: CameraEvent): void {
    switch (event.kind) {
      case "settings":
        this.changeSettings(event.atMs, event.settings);
        break;
      case "pointer":
        this.timeline.pointer.push({ atMs: event.atMs, value: event.point });
        break;
      case "engage":
        this.engage(event);
        break;
      case "action":
        this.action(event.atMs, event.rect);
        break;
      case "release":
        this.release(event.atMs);
        break;
    }
  }

  finish(): CameraTimeline {
    this.easeOut();
    this.closeAnchor(Infinity);
    return this.timeline;
  }

  private changeSettings(atMs: number, next: ZoomSettings) {
    if (this.settings.mode !== "off" && next.mode === "off") {
      this.release(atMs);
    }
    this.settings = next;
  }

  private engage({ atMs, zoom, rect, source, target }: EngageEvent) {
    const leadStartMs = atMs - this.settings.leadMs;
    const previous = this.shot;
    const merges =
      previous !== null && (this.overlaps(previous, leadStartMs) || chains(previous, target));
    const shotZoom = merges ? Math.max(previous.zoom, zoom) : zoom;
    if (!merges) {
      this.easeOut();
    }
    this.closeAnchor(atMs);
    if (source === "auto") {
      this.openAnchor = { startMs: atMs, actionMs: Infinity };
    }
    this.shot = {
      zoom: shotZoom,
      source,
      targeted: rect !== null,
      target,
      settings: this.settings,
      holdUntilMs: null,
      released: false,
    };
    pushTween(this.timeline.zoom, leadStartMs, atMs, shotZoom);
    if (rect) {
      pushTween(this.timeline.centre, leadStartMs, atMs, rectCentre(rect));
    }
    this.timeline.deadZone.push({ startMs: atMs, value: this.settings.deadZone });
  }

  private action(atMs: number, rect: Rect | null) {
    if (!this.shot || this.shot.released) return;
    if (rect && (this.shot.source === "auto" || this.shot.targeted)) {
      pushTween(this.timeline.centre, atMs - this.shot.settings.leadMs, atMs, rectCentre(rect));
    }
    if (this.shot.source === "auto") {
      this.shot.holdUntilMs = atMs + this.shot.settings.settleMs;
    }
    if (this.openAnchor) {
      this.openAnchor.actionMs = Math.min(this.openAnchor.actionMs, atMs);
    }
  }

  private release(atMs: number) {
    if (!this.shot || this.shot.released) return;
    this.shot.holdUntilMs = Math.min(this.shot.holdUntilMs ?? atMs, atMs);
    this.shot.released = true;
    this.closeAnchor(atMs);
  }

  private overlaps(shot: Shot, leadStartMs: number) {
    return shot.holdUntilMs === null || leadStartMs < shot.holdUntilMs + easeOutMs(shot.settings);
  }

  private easeOut() {
    const shot = this.shot;
    this.shot = null;
    if (!shot || shot.holdUntilMs === null) return;
    this.closeAnchor(shot.holdUntilMs);
    const endMs = shot.holdUntilMs + easeOutMs(shot.settings);
    pushTween(this.timeline.zoom, shot.holdUntilMs, endMs, 1);
    pushTween(this.timeline.centre, shot.holdUntilMs, endMs, this.home);
  }

  private closeAnchor(endMs: number) {
    const anchor = this.openAnchor;
    this.openAnchor = null;
    if (!anchor) return;
    this.timeline.anchors.push({
      startMs: anchor.startMs,
      actionMs: Math.min(anchor.actionMs, endMs),
      endMs,
    });
  }
}

export function buildCameraTimeline(
  events: readonly CameraEvent[],
  viewport: ViewportSize,
): CameraTimeline {
  const builder = new TimelineBuilder(viewport);
  for (const event of [...events].sort((a, b) => a.atMs - b.atMs)) {
    builder.apply(event);
  }
  return builder.finish();
}
