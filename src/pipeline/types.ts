import type { PipelineContext } from "./context.js";

export interface Stage {
  readonly name: string;
  /** Teardown stages always run, even when a main stage throws. Defaults to "main". */
  readonly phase?: "main" | "teardown";
  run(ctx: PipelineContext): Promise<void> | void;
}
