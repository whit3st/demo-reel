import type { Locator } from "playwright";
import type { ZoomSettings } from "../schemas.js";
import type { CameraEvent, EngageSource, Rect } from "./camera-events.js";
import { zoomForPercent } from "./camera-math.js";
import type { Point } from "./types.js";
import { prepareLocator } from "./utils.js";

export class CameraRecorder {
  private current: ZoomSettings;
  private readonly log: CameraEvent[] = [];
  private stepShotActive = false;

  constructor(
    settings: ZoomSettings,
    private readonly now: () => number = Date.now,
  ) {
    this.current = settings;
    this.log.push({ kind: "settings", atMs: now(), settings });
  }

  get auto(): boolean {
    return this.current.mode === "auto";
  }

  get framing(): boolean {
    return this.current.mode !== "off" || this.stepShotActive;
  }

  get settings(): ZoomSettings {
    return this.current;
  }

  get events(): readonly CameraEvent[] {
    return this.log;
  }

  updateSettings(settings: ZoomSettings): void {
    this.current = settings;
    this.log.push({ kind: "settings", atMs: this.now(), settings });
  }

  pointer(point: Point): void {
    if (!this.framing) return;
    this.log.push({ kind: "pointer", atMs: this.now(), point });
  }

  engage(
    rect: Rect | null,
    source: EngageSource,
    { percent, target = null }: { percent?: number; target?: string | null } = {},
  ): void {
    const zoom = zoomForPercent(percent ?? this.current.percent);
    this.log.push({ kind: "engage", atMs: this.now(), zoom, rect, source, target });
    if (source === "step") this.stepShotActive = true;
  }

  action(rect: Rect | null): void {
    if (!this.framing) return;
    this.log.push({ kind: "action", atMs: this.now(), rect });
  }

  release(): void {
    this.log.push({ kind: "release", atMs: this.now() });
    this.stepShotActive = false;
  }
}

export const measureRect = async (locator: Locator): Promise<Rect | null> => {
  await prepareLocator(locator);
  return locator.boundingBox();
};
