import { afterEach, describe, expect, it, vi } from "vitest";
import { runPipeline } from "../src/pipeline/orchestrator.js";
import type { Stage } from "../src/pipeline/types.js";
import type { PipelineContext } from "../src/pipeline/context.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function stage(name: string, run: () => void | Promise<void>, phase?: "main" | "teardown"): Stage {
  return { name, phase, run: vi.fn(run) };
}

function ctx(verbose = false): PipelineContext {
  return { verbose } as PipelineContext;
}

describe("runPipeline teardown", () => {
  it("runs teardown stages and rethrows the main-stage error", async () => {
    const order: string[] = [];
    const primary = new Error("main failed");
    const failing = stage("main", () => {
      order.push("main");
      throw primary;
    });
    const laterMain = stage("later-main", () => {
      order.push("later-main");
    });
    const cleanup = stage(
      "cleanup",
      () => {
        order.push("cleanup");
      },
      "teardown",
    );
    const cleanupTwo = stage(
      "cleanup-two",
      () => {
        order.push("cleanup-two");
      },
      "teardown",
    );

    await expect(runPipeline([failing, laterMain, cleanup, cleanupTwo], ctx())).rejects.toBe(
      primary,
    );

    expect(order).toEqual(["main", "cleanup", "cleanup-two"]);
    expect(laterMain.run).not.toHaveBeenCalled();
    expect(cleanup.run).toHaveBeenCalledTimes(1);
    expect(cleanupTwo.run).toHaveBeenCalledTimes(1);
  });

  it("throws a teardown error but still attempts later teardown stages", async () => {
    const order: string[] = [];
    const teardownError = new Error("cleanup failed");
    const mainStage = stage("main", () => {
      order.push("main");
    });
    const failing = stage(
      "cleanup",
      () => {
        order.push("cleanup");
        throw teardownError;
      },
      "teardown",
    );
    const later = stage(
      "cleanup-two",
      () => {
        order.push("cleanup-two");
      },
      "teardown",
    );

    await expect(runPipeline([mainStage, failing, later], ctx())).rejects.toBe(teardownError);

    expect(order).toEqual(["main", "cleanup", "cleanup-two"]);
  });

  it("rethrows the primary error when a teardown stage also fails", async () => {
    const primary = new Error("primary failed");
    const secondary = new Error("teardown failed");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failingMain = stage("main", () => {
      throw primary;
    });
    const failingCleanup = stage(
      "cleanup",
      () => {
        throw secondary;
      },
      "teardown",
    );
    const later = stage("cleanup-two", () => {}, "teardown");

    await expect(runPipeline([failingMain, failingCleanup, later], ctx())).rejects.toBe(primary);

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("cleanup"), secondary);
    expect(later.run).toHaveBeenCalledTimes(1);
  });

  it("runs main stages then teardown stages in order when all succeed", async () => {
    const order: string[] = [];
    const first = stage("first", () => {
      order.push("first");
    });
    const second = stage("second", () => {
      order.push("second");
    });
    const cleanup = stage(
      "cleanup",
      () => {
        order.push("cleanup");
      },
      "teardown",
    );
    const cleanupTwo = stage(
      "cleanup-two",
      () => {
        order.push("cleanup-two");
      },
      "teardown",
    );

    await expect(runPipeline([first, cleanup, second, cleanupTwo], ctx())).resolves.toBeUndefined();

    expect(order).toEqual(["first", "second", "cleanup", "cleanup-two"]);
  });

  it("logs stage names in verbose mode, including teardown", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const main = stage("main-stage", () => {});
    const cleanup = stage("cleanup-stage", () => {}, "teardown");

    await runPipeline([main, cleanup], ctx(true));

    expect(logSpy.mock.calls.map((call) => call[0])).toEqual([
      "Stage: main-stage",
      "Stage: cleanup-stage",
    ]);
  });
});
