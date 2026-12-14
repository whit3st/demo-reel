import { describe, expect, it } from "vitest";
import type { CameraFrame } from "../src/runner/camera-events.js";
import { buildCameraFilter, buildCameraSendcmd } from "../src/ffmpeg/camera-filter.js";

const VIEWPORT = { width: 1280, height: 720 };

const frame = (timeMs: number, zoom: number, x: number, y: number): CameraFrame => ({
  timeMs,
  zoom,
  centre: { x, y },
});

const line = (t: string, sw: number, sh: number, x: number, y: number) =>
  `${t} [enter] scale@cam w ${sw}, [enter] scale@cam h ${sh}, [enter] crop@cam x ${x}, [enter] crop@cam y ${y};`;

const VIEWPORT_2K = { width: 2560, height: 1440 };

const sendcmd = (frames: CameraFrame[], trimStartMs = 0, captureScale = 2) =>
  buildCameraSendcmd(frames, { trimStartMs, captureScale, viewport: VIEWPORT });

const sendcmd2K = (frames: CameraFrame[]) =>
  buildCameraSendcmd(frames, { trimStartMs: 0, captureScale: 1.5, viewport: VIEWPORT_2K });

const lines = (script: string) => script.trim().split("\n");

describe("buildCameraSendcmd", () => {
  it("emits one line per changed frame, timed in seconds to three decimals", () => {
    const script = sendcmd([
      frame(0, 1, 640, 360),
      frame(40, 2, 640, 360),
      frame(1000, 1, 640, 360),
    ]);

    expect(lines(script)).toEqual([
      line("0.000", 2560, 1440, 0, 0),
      line("0.040", 5120, 2880, 1280, 720),
      line("1.000", 2560, 1440, 0, 0),
    ]);
  });

  it("omits frames identical to the last emitted line and keeps the next change on time", () => {
    const script = sendcmd([
      frame(0, 1, 640, 360),
      frame(40, 1, 640, 360),
      frame(80, 1, 640, 360),
      frame(120, 2, 640, 360),
      frame(160, 2, 640, 360),
      frame(200, 1, 640, 360),
    ]);

    expect(lines(script)).toEqual([
      line("0.000", 2560, 1440, 0, 0),
      line("0.120", 5120, 2880, 1280, 720),
      line("0.200", 2560, 1440, 0, 0),
    ]);
  });

  it("always emits the first line, even for a still camera", () => {
    expect(lines(sendcmd([frame(0, 1, 640, 360), frame(40, 1, 640, 360)]))).toEqual([
      line("0.000", 2560, 1440, 0, 0),
    ]);
  });

  it("omits kept frames that repeat the framing re-emitted at the cut", () => {
    const script = sendcmd(
      [frame(0, 2, 640, 360), frame(120, 2, 640, 360), frame(160, 1, 640, 360)],
      100,
    );

    expect(lines(script)).toEqual([
      line("0.000", 5120, 2880, 1280, 720),
      line("0.060", 2560, 1440, 0, 0),
    ]);
  });

  it("scales the capture by the zoom and keeps the window inside it", () => {
    expect(lines(sendcmd([frame(0, 2, 320, 180)]))).toEqual([line("0.000", 5120, 2880, 0, 0)]);
    expect(lines(sendcmd([frame(0, 2, 640, 360)]))).toEqual([line("0.000", 5120, 2880, 1280, 720)]);
    expect(lines(sendcmd([frame(0, 1.5, 640, 360)]))).toEqual([
      line("0.000", 3840, 2160, 640, 360),
    ]);
  });

  it("clamps the window to the scaled frame at every edge", () => {
    expect(lines(sendcmd([frame(0, 2, 0, 0)]))).toEqual([line("0.000", 5120, 2880, 0, 0)]);
    expect(lines(sendcmd([frame(0, 2, 1280, 720)]))).toEqual([
      line("0.000", 5120, 2880, 2560, 1440),
    ]);
  });

  it("rounds the scaled size to even pixels", () => {
    expect(lines(sendcmd([frame(0, 1.0005, 640, 360)]))).toEqual([line("0.000", 2562, 1442, 1, 0)]);
  });

  it("works in viewport pixels when the capture is at 1x", () => {
    expect(lines(sendcmd([frame(0, 2, 640, 360)], 0, 1))).toEqual([
      line("0.000", 2560, 1440, 640, 360),
    ]);
  });

  it("frames a 1.5x capture in whole pixels inside its 3840x2160 window", () => {
    expect(lines(sendcmd2K([frame(0, 1, 1280, 720)]))).toEqual([line("0.000", 3840, 2160, 0, 0)]);
    expect(lines(sendcmd2K([frame(0, 1.5, 1280, 720)]))).toEqual([
      line("0.000", 5760, 3240, 960, 540),
    ]);
    expect(lines(sendcmd2K([frame(0, 2, 1280, 720)]))).toEqual([
      line("0.000", 7680, 4320, 1920, 1080),
    ]);
    expect(lines(sendcmd2K([frame(0, 1.3, 2560, 1440)]))).toEqual([
      line("0.000", 4992, 2808, 1152, 648),
    ]);
    expect(lines(sendcmd2K([frame(0, 1.25, 1100, 700)]))).toEqual([
      line("0.000", 4800, 2700, 143, 233),
    ]);
  });

  it("shifts times by the trim and re-emits the framing in force at the cut", () => {
    const script = sendcmd(
      [
        frame(0, 1, 640, 360),
        frame(40, 1.5, 640, 360),
        frame(80, 2, 640, 360),
        frame(120, 2, 320, 180),
      ],
      100,
    );

    expect(lines(script)).toEqual([
      line("0.000", 5120, 2880, 1280, 720),
      line("0.020", 5120, 2880, 0, 0),
    ]);
  });

  it("does not repeat the cut when a frame lands exactly on it", () => {
    const script = sendcmd(
      [frame(40, 1, 640, 360), frame(80, 2, 640, 360), frame(120, 2, 320, 180)],
      80,
    );

    expect(lines(script)).toEqual([
      line("0.000", 5120, 2880, 1280, 720),
      line("0.040", 5120, 2880, 0, 0),
    ]);
  });
});

describe("buildCameraFilter", () => {
  it("drives a capture-size crop over a zoomed scale, then downscales to the viewport", () => {
    expect(
      buildCameraFilter({ scriptPath: "/tmp/cam.txt", captureScale: 2, viewport: VIEWPORT }),
    ).toEqual({
      chain:
        "sendcmd=f=/tmp/cam.txt,scale@cam=w=2560:h=1440,crop@cam=w=2560:h=1440:x=0:y=0,scale=1280:720:flags=lanczos",
      scriptPath: "/tmp/cam.txt",
    });
  });

  it("crops a 1.5x capture with a 3840x2160 window", () => {
    expect(
      buildCameraFilter({ scriptPath: "/tmp/cam.txt", captureScale: 1.5, viewport: VIEWPORT_2K }),
    ).toEqual({
      chain:
        "sendcmd=f=/tmp/cam.txt,scale@cam=w=3840:h=2160,crop@cam=w=3840:h=2160:x=0:y=0,scale=2560:1440:flags=lanczos",
      scriptPath: "/tmp/cam.txt",
    });
  });

  it("only downscales when there is no camera script", () => {
    expect(buildCameraFilter({ captureScale: 2, viewport: VIEWPORT })).toEqual({
      chain: "scale=1280:720:flags=lanczos",
    });
  });

  it("escapes the script path for both filtergraph quoting levels", () => {
    const { chain } = buildCameraFilter({
      scriptPath: "C:\\tmp\\cam,1.txt",
      captureScale: 2,
      viewport: VIEWPORT,
    });

    expect(chain.startsWith("sendcmd=f=C\\\\:\\\\\\\\tmp\\\\\\\\cam\\,1.txt,scale@cam=")).toBe(
      true,
    );
  });
});
