import type { ZoomSettings } from "../schemas.js";
import type { Point } from "./types.js";

export type Rect = { x: number; y: number; width: number; height: number };

export type EngageSource = "auto" | "step";

export type CameraEvent =
  | { kind: "settings"; atMs: number; settings: ZoomSettings }
  | { kind: "pointer"; atMs: number; point: Point }
  | {
      kind: "engage";
      atMs: number;
      zoom: number;
      rect: Rect | null;
      source: EngageSource;
      target: string | null;
    }
  | { kind: "action"; atMs: number; rect: Rect | null }
  | { kind: "release"; atMs: number };

export type CameraFrame = { timeMs: number; zoom: number; centre: Point };
