import type { DemoReelConfig } from "../schemas.js";
import type { ViewportSize } from "../runner/camera-math.js";

const CAMERA_CAPTURE_SCALE = 2;
const MAX_CAPTURE = { width: 3840, height: 2160 };

const cameraEnabled = (config: DemoReelConfig): boolean =>
  config.video.zoom.mode !== "off" ||
  (config.scenes ?? []).some(
    (scene) => scene.zoom?.mode !== undefined && scene.zoom.mode !== "off",
  ) ||
  config.steps.some((step) => step.action === "zoom");

export function captureScaleFor(config: DemoReelConfig): number {
  if (!cameraEnabled(config)) return 1;
  const { width, height } = config.video.resolution;
  return Math.max(
    1,
    Math.min(CAMERA_CAPTURE_SCALE, MAX_CAPTURE.width / width, MAX_CAPTURE.height / height),
  );
}

export const captureSize = (viewport: ViewportSize, captureScale: number): ViewportSize => ({
  width: Math.round(viewport.width * captureScale),
  height: Math.round(viewport.height * captureScale),
});
