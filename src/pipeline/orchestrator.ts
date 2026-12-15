import type { Stage } from "./types.js";
import type { PipelineContext } from "./context.js";

export async function runPipeline(stages: Stage[], ctx: PipelineContext): Promise<void> {
  const main = stages.filter((stage) => stage.phase !== "teardown");
  const teardown = stages.filter((stage) => stage.phase === "teardown");

  let primaryError: unknown;
  let hasPrimaryError = false;

  for (const stage of main) {
    if (ctx.verbose) console.log(`Stage: ${stage.name}`);
    try {
      await stage.run(ctx);
    } catch (error) {
      primaryError = error;
      hasPrimaryError = true;
      break;
    }
  }

  let teardownError: unknown;
  let hasTeardownError = false;
  for (const stage of teardown) {
    if (ctx.verbose) console.log(`Stage: ${stage.name}`);
    try {
      await stage.run(ctx);
    } catch (error) {
      if (hasPrimaryError || hasTeardownError) {
        console.error(`Teardown stage "${stage.name}" failed:`, error);
      } else {
        teardownError = error;
        hasTeardownError = true;
      }
    }
  }

  if (hasPrimaryError) throw primaryError;
  if (hasTeardownError) throw teardownError;
}
