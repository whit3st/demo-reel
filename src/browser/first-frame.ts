import type { Page } from "playwright";

export async function watchFirstFrame(
  page: Page,
  timeoutMs: number,
): Promise<() => Promise<number>> {
  let markFirstFrame: (timestamp: number) => void;
  const firstFrame = new Promise<number>((resolve) => {
    markFirstFrame = resolve;
  });
  await page.screencast.start({ onFrame: ({ timestamp }) => markFirstFrame(timestamp) });

  return async () => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error(`The browser did not capture a recording frame within ${timeoutMs}ms`)),
        timeoutMs,
      );
    });
    try {
      return Math.round(await Promise.race([firstFrame, timeout]));
    } finally {
      clearTimeout(timer);
      await page.screencast.stop();
    }
  };
}
