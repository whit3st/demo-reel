import { spawnSync } from "child_process";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BIN = resolve("bin/demo-reel.mjs");

describe("demo-reel binary", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "demo-reel-bin-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("starts from a folder that cannot resolve tsx itself", () => {
    const result = spawnSync(process.execPath, [BIN, "--help"], { cwd: dir, encoding: "utf-8" });

    expect(result.stderr).not.toContain("ERR_MODULE_NOT_FOUND");
    expect(result.status).toBe(0);
  });
});
