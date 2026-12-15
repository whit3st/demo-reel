import { describe, expect, it } from "vitest";
import { runStep } from "../src/runner/steps.js";
import { runDemo } from "../src/runner/index.js";
import { moveMouseBezier } from "../src/runner/motion.js";
import { CameraRecorder } from "../src/runner/camera.js";
import { selectorKey } from "../src/runner/selectors.js";
import type { CameraEvent } from "../src/runner/camera-events.js";
import type { MouseState, Point } from "../src/runner/types.js";
import { validateConfig } from "../src/index.js";
import type { ZoomOverride } from "../src/schemas.js";
import { createFakePage, createFakeLocator, asPage } from "./helpers/fake-page.js";

const LEAD_MS = 777;
const SETTLE_MS = 888;
const RECT = { x: 100, y: 200, width: 50, height: 30 };
const OTHER_RECT = { x: 600, y: 400, width: 20, height: 20 };
const selector = { strategy: "id", value: "target" };

const configWith = (steps: unknown[], zoom: ZoomOverride = {}) =>
  validateConfig({
    video: {
      resolution: "HD",
      zoom: { mode: "auto", leadMs: LEAD_MS, settleMs: SETTLE_MS, ...zoom },
    },
    cursor: "dot",
    motion: "instant",
    typing: "instant",
    timing: "instant",
    steps,
  });

const tracedPage = () => {
  const calls: string[] = [];
  const traced = (name: string) => async () => {
    calls.push(name);
  };
  const locator = createFakeLocator();
  locator.fill.mockImplementation(traced("locator.fill"));
  locator.selectOption.mockImplementation(traced("locator.selectOption"));
  locator.setChecked.mockImplementation(traced("locator.setChecked"));
  const page = createFakePage({ locator });
  page.mouse.move.mockImplementation(traced("mouse.move"));
  page.mouse.up.mockImplementation(traced("mouse.up"));
  page.keyboard.type.mockImplementation(traced("keyboard.type"));
  page.keyboard.press.mockImplementation(traced("keyboard.press"));
  return { calls, page, locator };
};

const runOne = async (stepInput: unknown, zoom: ZoomOverride = {}) => {
  const config = configWith([stepInput], zoom);
  const { calls, page, locator } = tracedPage();
  const camera = new CameraRecorder(config.video.zoom, () => calls.length);
  const state: MouseState = {
    initialized: false,
    position: { x: 0, y: 0 },
    onPointerMove: (point) => camera.pointer(point),
  };
  await runStep(
    asPage(page),
    config.steps[0],
    config,
    state,
    { x: 0, y: 0 },
    { ...config.cursor, start: { x: 0, y: 0 } },
    true,
    undefined,
    { camera },
  );
  return { events: camera.events, calls, page, locator };
};

const kinds = (events: readonly CameraEvent[], keep: CameraEvent["kind"][]) =>
  events.filter((event) => keep.includes(event.kind)).map((event) => event.kind);

const find = <K extends CameraEvent["kind"]>(events: readonly CameraEvent[], kind: K) =>
  events.filter((event): event is Extract<CameraEvent, { kind: K }> => event.kind === kind);

describe("auto camera around interaction steps", () => {
  it("logs engage before the first pointer event and action after mouse up for a click", async () => {
    const { events, calls } = await runOne({ action: "click", selector });

    const engageIndex = events.findIndex((event) => event.kind === "engage");
    const firstPointer = events.findIndex((event) => event.kind === "pointer");
    expect(engageIndex).toBeGreaterThan(-1);
    expect(firstPointer).toBeGreaterThan(engageIndex);
    expect(find(events, "engage")).toEqual([
      {
        kind: "engage",
        atMs: expect.any(Number),
        zoom: 1.5,
        rect: RECT,
        source: "auto",
        target: selectorKey(selector),
      },
    ]);
    const [action] = find(events, "action");
    expect(action.rect).toEqual(RECT);
    expect(action.atMs).toBeGreaterThan(calls.lastIndexOf("mouse.up"));
  });

  it.each([
    ["type", { action: "type", selector, text: "hey" }, "keyboard.type"],
    ["press", { action: "press", selector, key: "Enter" }, "keyboard.press"],
    ["select", { action: "select", selector, value: "a" }, "locator.selectOption"],
    ["check", { action: "check", selector, checked: true }, "locator.setChecked"],
    ["fill", { action: "fill", selector, value: "x" }, "locator.fill"],
    [
      "drag",
      { action: "drag", source: selector, target: { strategy: "id", value: "bin" } },
      "mouse.up",
    ],
  ])(
    "pairs the auto engage of a %s step with an action after its interaction",
    async (_name, step, last) => {
      const { events, calls } = await runOne(step);

      expect(kinds(events, ["engage", "action", "release"])).toEqual(["engage", "action"]);
      const [action] = find(events, "action");
      expect(calls.lastIndexOf(last)).toBeGreaterThan(-1);
      expect(action.atMs).toBeGreaterThan(calls.lastIndexOf(last));
    },
  );

  it("logs the action of a type step after the last keystroke", async () => {
    const { events, calls } = await runOne({ action: "type", selector, text: "abc" });

    expect(calls.filter((call) => call === "keyboard.type")).toHaveLength(3);
    expect(find(events, "action")[0].atMs).toBe(calls.length);
  });

  it("logs a hover as engage then action", async () => {
    const { events } = await runOne({ action: "hover", selector });

    expect(kinds(events, ["engage", "action"])).toEqual(["engage", "action"]);
  });

  it("logs no camera intent for scroll steps", async () => {
    const { events } = await runOne({ action: "scroll", selector, x: 0, y: 500 });

    expect(kinds(events, ["engage", "action", "release"])).toEqual([]);
  });

  it("does not engage under manual mode", async () => {
    const { events } = await runOne({ action: "click", selector }, { mode: "manual" });

    expect(find(events, "engage")).toEqual([]);
  });

  it.each([
    { step: { action: "click", selector }, measures: 1 },
    { step: { action: "type", selector, text: "hi" }, measures: 1 },
    {
      step: { action: "drag", source: selector, target: { strategy: "id", value: "other" } },
      measures: 2,
    },
  ])("measures and logs nothing for a $step.action under mode off", async ({ step, measures }) => {
    const framed = await runOne(step);
    const off = await runOne(step, { mode: "off" });

    expect(kinds(off.events, ["engage", "action", "pointer"])).toEqual([]);
    expect(off.locator.boundingBox.mock.calls.length).toBe(
      framed.locator.boundingBox.mock.calls.length - measures,
    );
  });

  it("still runs the step plainly without a camera context", async () => {
    const config = configWith([{ action: "click", selector }]);
    const { calls, page } = tracedPage();

    await runStep(
      asPage(page),
      config.steps[0],
      config,
      { initialized: false, position: { x: 0, y: 0 } },
      { x: 0, y: 0 },
      { ...config.cursor, start: { x: 0, y: 0 } },
      true,
    );

    expect(calls).toContain("mouse.up");
  });
});

describe("zoom steps", () => {
  it("logs release for direction out", async () => {
    const { events } = await runOne({ action: "zoom", direction: "out" });

    expect(kinds(events, ["engage", "release"])).toEqual(["release"]);
  });

  it("logs release for percent 80 without a target", async () => {
    const { events } = await runOne({ action: "zoom", percent: 80 });

    expect(kinds(events, ["engage", "release"])).toEqual(["release"]);
  });

  it("engages the target's rect as a step shot", async () => {
    const { events } = await runOne({ action: "zoom", percent: 180, target: selector });

    expect(find(events, "engage")).toEqual([
      {
        kind: "engage",
        atMs: expect.any(Number),
        zoom: 1.8,
        rect: RECT,
        source: "step",
        target: selectorKey(selector),
      },
    ]);
  });

  it("engages at 1× when a targeted zoom asks for less than 100%", async () => {
    const { events } = await runOne({ action: "zoom", percent: 50, target: selector });

    expect(find(events, "engage")).toEqual([
      {
        kind: "engage",
        atMs: expect.any(Number),
        zoom: 1,
        rect: RECT,
        source: "step",
        target: selectorKey(selector),
      },
    ]);
  });

  it("engages the current centre at the settings percent without a target", async () => {
    const { events } = await runOne({ action: "zoom" }, { percent: 160 });

    expect(find(events, "engage")).toEqual([
      {
        kind: "engage",
        atMs: expect.any(Number),
        zoom: 1.6,
        rect: null,
        source: "step",
        target: null,
      },
    ]);
  });

  it("engages under mode off and logs pointer events only while the step shot is active", async () => {
    const config = configWith(
      [
        { action: "zoom", percent: 150 },
        { action: "hover", selector },
        { action: "zoom", direction: "out" },
        { action: "hover", selector: { strategy: "id", value: "other" } },
      ],
      { mode: "off" },
    );
    const { page, locator, calls } = tracedPage();
    locator.boundingBox
      .mockResolvedValue(OTHER_RECT)
      .mockResolvedValueOnce(RECT)
      .mockResolvedValueOnce(RECT);

    const { cameraEvents } = await runDemo(asPage(page), config);

    expect(calls.filter((call) => call === "mouse.move").length).toBeGreaterThan(2);
    expect(kinds(cameraEvents, ["engage", "pointer", "release"])).toEqual([
      "engage",
      "pointer",
      "pointer",
      "release",
    ]);
  });
});

describe("camera timing", () => {
  it("never waits for leadMs or settleMs", async () => {
    const config = configWith([
      { action: "click", selector },
      { action: "hover", selector },
      { action: "type", selector, text: "a" },
      { action: "fill", selector, value: "b" },
      { action: "press", selector, key: "Tab" },
      { action: "select", selector, value: "c" },
      { action: "check", selector, checked: true },
      { action: "drag", source: selector, target: { strategy: "id", value: "bin" } },
      { action: "zoom", percent: 150, target: selector },
      { action: "zoom", direction: "out" },
    ]);
    const { page } = tracedPage();

    await runDemo(asPage(page), config);

    const waited = page.waitForTimeout.mock.calls.map(([ms]) => ms);
    expect(waited).not.toContain(LEAD_MS);
    expect(waited).not.toContain(SETTLE_MS);
  });
});

describe("runDemo camera log", () => {
  it("returns cameraEvents with settings logged at each scene boundary before its steps", async () => {
    const config = validateConfig({
      video: { resolution: "HD", zoom: { mode: "auto" } },
      cursor: "dot",
      motion: "instant",
      typing: "instant",
      timing: "instant",
      scenes: [
        { narration: "one", steps: [{ action: "click", selector }] },
        { narration: "two", zoom: { mode: "manual" }, steps: [{ action: "click", selector }] },
      ],
    });
    const { page } = tracedPage();

    const { sceneTimestamps, cameraEvents } = await runDemo(asPage(page), config);

    expect(sceneTimestamps).toHaveLength(2);
    expect(kinds(cameraEvents, ["settings", "engage", "action"])).toEqual([
      "settings",
      "settings",
      "engage",
      "action",
      "settings",
      "action",
    ]);
    const modes = find(cameraEvents, "settings").map((event) => event.settings.mode);
    expect(modes).toEqual(["auto", "auto", "manual"]);
  });

  it("feeds synthetic pointer positions into the log", async () => {
    const config = configWith([{ action: "hover", selector }]);
    const { page } = tracedPage();

    const { cameraEvents } = await runDemo(asPage(page), config);

    const pointers = find(cameraEvents, "pointer").map((event) => event.point);
    expect(pointers.at(-1)).toEqual({ x: 125, y: 215 });
  });
});

describe("pointer follow feed", () => {
  it("fires onPointerMove for every synthetic pointer position", async () => {
    const config = configWith([{ action: "wait", ms: 0 }]);
    const moves: Point[] = [];
    const seen: Point[] = [];
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const page = createFakePage();
    page.mouse.move.mockImplementation(async (x: number, y: number) => {
      moves.push({ x, y });
      await sleep(12);
    });
    page.waitForTimeout.mockImplementation(sleep);
    const state: MouseState = {
      initialized: true,
      position: { x: 0, y: 0 },
      onPointerMove: (point) => seen.push(point),
    };
    const motion = { ...config.motion, moveDurationMs: 120, moveStepsMin: 4 };

    await moveMouseBezier(asPage(page), state, 120, 80, motion);

    expect(moves.length).toBeGreaterThan(2);
    expect(seen.length).toBe(moves.length);
    expect(seen.at(-1)).toEqual({ x: 120, y: 80 });
  });
});
