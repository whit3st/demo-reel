import type { Browser, BrowserContext, Page } from "playwright";

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  isRecording: boolean;
  /** Device pixels captured per CSS pixel; above 1 when the post-production camera needs headroom to crop. */
  captureScale: number;
  /**
   * Wall clock of the first captured frame, which is frame zero of the recorded
   * file. Everything between this and the first scene is filmed but was
   * never asked for, so the pipeline needs it to know where the scene clock's
   * origin sits inside the video.
   */
  recordingStartedAt?: number;
  /** Wall clock when the recording stopped, stamped before the page closes. */
  recordingEndedAt?: number;
  /**
   * Single-flight guard for `closeSession`. Two owners can race to close the
   * same session (a stage's `finally` and a SIGINT drain); without this the
   * page/context/browser are closed twice and `recordingEndedAt` is rewritten.
   * Cleared on failure so `releaseAll` can retry a genuinely stuck session.
   */
  closePromise?: Promise<string | null>;
}
