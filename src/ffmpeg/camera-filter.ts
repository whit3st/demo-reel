import type { CaptureScale } from "../browser/capture-scale.js";
import type { CameraFrame } from "../runner/camera-events.js";
import type { ViewportSize } from "../runner/camera-math.js";

export interface VideoFilter {
  chain: string;
  scriptPath?: string;
}

interface SendcmdOptions {
  trimStartMs: number;
  captureScale: CaptureScale;
  viewport: ViewportSize;
}

interface CameraFilterOptions {
  scriptPath?: string;
  captureScale: CaptureScale;
  viewport: ViewportSize;
}

const even = (value: number): number => 2 * Math.round(Math.round(value) / 2);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const framingLine = (
  frame: CameraFrame,
  timeMs: number,
  { captureScale, viewport }: SendcmdOptions,
): string => {
  const windowW = captureScale * viewport.width;
  const windowH = captureScale * viewport.height;
  const scaledW = even(windowW * frame.zoom);
  const scaledH = even(windowH * frame.zoom);
  const scale = captureScale * frame.zoom;
  const x = clamp(Math.round(frame.centre.x * scale - windowW / 2), 0, scaledW - windowW);
  const y = clamp(Math.round(frame.centre.y * scale - windowH / 2), 0, scaledH - windowH);
  const seconds = (timeMs / 1000).toFixed(3);
  return `${seconds} [enter] scale@cam w ${scaledW}, [enter] scale@cam h ${scaledH}, [enter] crop@cam x ${x}, [enter] crop@cam y ${y};`;
};

export const buildCameraSendcmd = (frames: CameraFrame[], options: SendcmdOptions): string => {
  const { trimStartMs } = options;
  const kept = frames.filter((frame) => frame.timeMs >= trimStartMs);
  const beforeCut = frames.filter((frame) => frame.timeMs < trimStartMs).at(-1);
  const cutCovered = kept[0]?.timeMs === trimStartMs;
  const lines = kept.map((frame) => framingLine(frame, frame.timeMs - trimStartMs, options));
  if (beforeCut && !cutCovered) lines.unshift(framingLine(beforeCut, 0, options));
  return `${lines.join("\n")}\n`;
};

// An option value is unescaped once by the option parser and once more by the
// filtergraph parser, so a path needs both levels to survive `:` (Windows
// drives), `,` and backslashes.
const escapeOptionValue = (value: string): string => value.replace(/[\\':]/g, "\\$&");
const escapeGraphValue = (value: string): string => value.replace(/[\\'[\],;]/g, "\\$&");

export const buildCameraFilter = ({
  scriptPath,
  captureScale,
  viewport,
}: CameraFilterOptions): VideoFilter => {
  const downscale = `scale=${viewport.width}:${viewport.height}:flags=lanczos`;
  if (scriptPath === undefined) return { chain: downscale };

  const windowW = captureScale * viewport.width;
  const windowH = captureScale * viewport.height;
  const script = escapeGraphValue(escapeOptionValue(scriptPath));
  return {
    chain: `sendcmd=f=${script},scale@cam=w=${windowW}:h=${windowH},crop@cam=w=${windowW}:h=${windowH}:x=0:y=0,${downscale}`,
    scriptPath,
  };
};
