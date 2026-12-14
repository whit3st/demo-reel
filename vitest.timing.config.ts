import { defineConfig } from "vitest/config";

// Wall-clock gates: they measure the recorder against Date.now(), so CPU taken
// by other test files running alongside shows up as timing error. They run
// alone, one file at a time, after the main suite.
export const timingTests = ["test/camera-timing.browser.test.ts"];

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: timingTests,
    fileParallelism: false,
    testTimeout: 10000,
    hookTimeout: 10000,
  },
});
