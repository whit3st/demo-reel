import { captureSize } from "../browser/capture-scale.js";
import type { CameraFrame } from "../runner/camera-events.js";
import type { ViewportSize } from "../runner/camera-math.js";

export interface VideoFilter {
  chain: string;
  scriptPath?: string;
}

interface SendcmdOptions {
  trimStartMs: number;
  captureScale: number;
  viewport: ViewportSize;
}

interface CameraFilterOptions {
  scriptPath?: string;
  captureScale: number;
  viewport: ViewportSize;
}

const even = (value: number): number => 2 * Math.round(Math.round(value) / 2);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const framingCommands = (
  frame: CameraFrame,
  { captureScale, viewport }: SendcmdOptions,
): string => {
  const window = captureSize(viewport, captureScale);
  const scaledW = even(window.width * frame.zoom);
  const scaledH = even(window.height * frame.zoom);
  const scaleX = (window.width / viewport.width) * frame.zoom;
  const scaleY = (window.height / viewport.height) * frame.zoom;
  const x = clamp(
    Math.round(frame.centre.x * scaleX - window.width / 2),
    0,
    scaledW - window.width,
  );
  const y = clamp(
    Math.round(frame.centre.y * scaleY - window.height / 2),
    0,
    scaledH - window.height,
  );
  return `[enter] scale@cam w ${scaledW}, [enter] scale@cam h ${scaledH}, [enter] crop@cam x ${x}, [enter] crop@cam y ${y};`;
};

type TimedCommands = { timeMs: number; commands: string };

export const buildCameraSendcmd = (frames: CameraFrame[], options: SendcmdOptions): string => {
  const { trimStartMs } = options;
  const kept = frames.filter((frame) => frame.timeMs >= trimStartMs);
  const beforeCut = frames.filter((frame) => frame.timeMs < trimStartMs).at(-1);
  const cutCovered = kept[0]?.timeMs === trimStartMs;
  const timed: TimedCommands[] = kept.map((frame) => ({
    timeMs: frame.timeMs - trimStartMs,
    commands: framingCommands(frame, options),
  }));
  if (beforeCut && !cutCovered) {
    timed.unshift({ timeMs: 0, commands: framingCommands(beforeCut, options) });
  }
  const lines = timed
    .filter((entry, index) => index === 0 || entry.commands !== timed[index - 1].commands)
    .map(({ timeMs, commands }) => `${(timeMs / 1000).toFixed(3)} ${commands}`);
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

  const window = captureSize(viewport, captureScale);
  const script = escapeGraphValue(escapeOptionValue(scriptPath));
  return {
    chain: `sendcmd=f=${script},scale@cam=w=${window.width}:h=${window.height},crop@cam=w=${window.width}:h=${window.height}:x=0:y=0,${downscale}`,
    scriptPath,
  };
};
