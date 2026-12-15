import { describe, expect, it } from "vitest";
import { CameraRecorder } from "../src/runner/camera.js";
import { resolveZoom, type ZoomSettings } from "../src/schemas.js";

const rect = { x: 10, y: 20, width: 30, height: 40 };

const recorderAt = (settings: Partial<ZoomSettings> = {}) => {
  const clock = { now: 0 };
  const camera = new CameraRecorder(resolveZoom(settings), () => clock.now);
  return { camera, clock };
};

describe("CameraRecorder", () => {
  it("logs the initial settings at construction", () => {
    const settings = resolveZoom({ mode: "auto" });
    const camera = new CameraRecorder(settings, () => 5);

    expect(camera.events).toEqual([{ kind: "settings", atMs: 5, settings }]);
  });

  it("stamps events on the wall clock by default", () => {
    const before = Date.now();
    const camera = new CameraRecorder(resolveZoom({ mode: "auto" }));
    camera.release();
    const after = Date.now();

    for (const event of camera.events) {
      expect(event.atMs).toBeGreaterThanOrEqual(before);
      expect(event.atMs).toBeLessThanOrEqual(after);
    }
  });

  it("logs a settings event on updateSettings and exposes the new settings", () => {
    const { camera, clock } = recorderAt();
    const next = resolveZoom({ mode: "manual", percent: 180 });
    clock.now = 120;

    camera.updateSettings(next);

    expect(camera.events.at(-1)).toEqual({ kind: "settings", atMs: 120, settings: next });
    expect(camera.settings).toEqual(next);
  });

  it("reports auto only for mode auto", () => {
    expect(recorderAt({ mode: "auto" }).camera.auto).toBe(true);
    expect(recorderAt({ mode: "manual" }).camera.auto).toBe(false);
    expect(recorderAt({ mode: "off" }).camera.auto).toBe(false);
  });

  it("logs pointer events when the mode is not off", () => {
    const { camera, clock } = recorderAt({ mode: "manual" });
    clock.now = 40;

    camera.pointer({ x: 1, y: 2 });

    expect(camera.events.at(-1)).toEqual({ kind: "pointer", atMs: 40, point: { x: 1, y: 2 } });
  });

  it("drops pointer events under mode off with no step engagement", () => {
    const { camera } = recorderAt({ mode: "off" });

    camera.pointer({ x: 1, y: 2 });

    expect(camera.events.filter((event) => event.kind === "pointer")).toEqual([]);
  });

  it("logs pointer events under mode off between a step engage and the next release", () => {
    const { camera } = recorderAt({ mode: "off" });

    camera.engage(null, "step");
    camera.pointer({ x: 1, y: 1 });
    camera.release();
    camera.pointer({ x: 2, y: 2 });

    const pointers = camera.events.filter((event) => event.kind === "pointer");
    expect(pointers).toEqual([{ kind: "pointer", atMs: 0, point: { x: 1, y: 1 } }]);
  });

  it("does not treat an auto engage as a step engagement for pointer logging", () => {
    const { camera } = recorderAt({ mode: "off" });

    camera.engage(rect, "auto");
    camera.pointer({ x: 1, y: 1 });

    expect(camera.events.filter((event) => event.kind === "pointer")).toEqual([]);
  });

  it("logs engage with the given percent as a zoom factor", () => {
    const { camera, clock } = recorderAt();
    clock.now = 300;

    camera.engage(rect, "step", { percent: 180, target: "#email" });

    expect(camera.events.at(-1)).toEqual({
      kind: "engage",
      atMs: 300,
      zoom: 1.8,
      rect,
      source: "step",
      target: "#email",
    });
  });

  it("falls back to the settings percent when engage has none", () => {
    const { camera } = recorderAt({ percent: 160 });

    camera.engage(null, "auto");

    expect(camera.events.at(-1)).toEqual({
      kind: "engage",
      atMs: 0,
      zoom: 1.6,
      rect: null,
      source: "auto",
      target: null,
    });
  });

  it("engage clamps zoom to ≥1", () => {
    const { camera } = recorderAt();

    camera.engage(rect, "step", { percent: 80 });

    expect(camera.events.at(-1)).toMatchObject({ kind: "engage", zoom: 1 });
    expect(camera.events.some((event) => event.kind === "release")).toBe(false);
  });

  it("reports framing only while the mode is on or a step shot is active", () => {
    expect(recorderAt({ mode: "auto" }).camera.framing).toBe(true);
    expect(recorderAt({ mode: "manual" }).camera.framing).toBe(true);
    const { camera } = recorderAt();
    expect(camera.framing).toBe(false);
    camera.engage(rect, "step");
    expect(camera.framing).toBe(true);
    camera.release();
    expect(camera.framing).toBe(false);
  });

  it("drops actions while nothing can be framed", () => {
    const { camera } = recorderAt();
    camera.action(rect);

    expect(camera.events.some((event) => event.kind === "action")).toBe(false);
  });

  it("logs action and release with the clock", () => {
    const { camera, clock } = recorderAt({ mode: "auto" });
    clock.now = 10;
    camera.action(rect);
    clock.now = 20;
    camera.release();

    expect(camera.events.slice(1)).toEqual([
      { kind: "action", atMs: 10, rect },
      { kind: "release", atMs: 20 },
    ]);
  });
});
