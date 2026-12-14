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

const sendcmd = (frames: CameraFrame[], trimStartMs = 0, captureScale: 1 | 2 = 2) =>
  buildCameraSendcmd(frames, { trimStartMs, captureScale, viewport: VIEWPORT });

const lines = (script: string) => script.trim().split("\n");

describe("buildCameraSendcmd", () => {
  it("emits one line per frame, timed in seconds to three decimals", () => {
    const script = sendcmd([
      frame(0, 1, 640, 360),
      frame(40, 1, 640, 360),
      frame(1000, 1, 640, 360),
    ]);

    expect(lines(script)).toEqual([
      line("0.000", 2560, 1440, 0, 0),
      line("0.040", 2560, 1440, 0, 0),
      line("1.000", 2560, 1440, 0, 0),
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
