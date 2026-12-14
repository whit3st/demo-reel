import type { DemoReelConfig } from "../schemas.js";

export type CaptureScale = 1 | 2;

export function captureScaleFor(config: DemoReelConfig): CaptureScale {
  const cameraEnabled =
    config.video.zoom.mode !== "off" ||
    (config.scenes ?? []).some(
      (scene) => scene.zoom?.mode !== undefined && scene.zoom.mode !== "off",
    ) ||
    config.steps.some((step) => step.action === "zoom");
  return cameraEnabled ? 2 : 1;
}
