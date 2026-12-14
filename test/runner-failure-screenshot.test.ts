import { describe, expect, it, vi } from "vitest";

const { mkdirSyncMock } = vi.hoisted(() => ({ mkdirSyncMock: vi.fn() }));

vi.mock("fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("fs")>()),
  mkdirSync: mkdirSyncMock,
}));

import { runDemo } from "../src/runner/index.js";
import { validateConfig } from "../src/index.js";
import { asPage, createFakePage } from "./helpers/fake-page.js";

describe("runDemo failure screenshot", () => {
  it("keeps CSS pixel size at any capture scale", async () => {
    const config = validateConfig({
      video: { resolution: "HD", zoom: { mode: "auto" } },
      cursor: "dot",
      motion: "instant",
      typing: "instant",
      timing: "instant",
      steps: [{ action: "goto", url: "https://example.com" }],
    });
    const page = createFakePage();
    page.goto.mockRejectedValue(new Error("navigation failed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(runDemo(asPage(page), config)).rejects.toThrow("navigation failed");

    expect(mkdirSyncMock).toHaveBeenCalledWith("output/debug", { recursive: true });
    expect(page.screenshot).toHaveBeenCalledWith({
      path: "output/debug/step-0-failure.png",
      fullPage: true,
      scale: "css",
    });
  });
});
