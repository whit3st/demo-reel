import { chromium } from "playwright";
import { join } from "path";
import type { DemoReelConfig } from "../schemas.js";
import { captureScaleFor, captureSize } from "./capture-scale.js";
import type { BrowserSession } from "./types.js";

const DEFAULT_TIMEOUT_MS = 5000;

/**
 * Chromium launch options shared by both launchers.
 *
 * `DEMO_REEL_EXECUTABLE_PATH` points Playwright at a browser already installed
 * on the host instead of the bundled Chromium. Needed when a page depends on a
 * proprietary component the open-source build omits — most often PDFium:
 * bundled Chromium cannot display an embedded PDF (it renders "PDF preview is
 * not supported in this browser") where Brave or Chrome can. Ignored when
 * unset, so the default stays the bundled browser.
 */
export function chromiumLaunchOptions(headed: boolean): {
  headless: boolean;
  executablePath?: string;
  args?: string[];
} {
  const executablePath = process.env.DEMO_REEL_EXECUTABLE_PATH;
  return {
    headless: !headed,
    ...(executablePath ? { executablePath } : {}),
  };
}

export async function launchBrowser(
  config: DemoReelConfig,
  headed: boolean = false,
): Promise<BrowserSession> {
  const browser = await chromium.launch(chromiumLaunchOptions(headed));
  const context = await browser.newContext({
    viewport: config.video.resolution,
  });
  context.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
  const page = await context.newPage();
  return { browser, context, page, isRecording: false, captureScale: 1 };
}

export async function launchRecordingBrowser(
  config: DemoReelConfig,
  headed: boolean = false,
): Promise<BrowserSession> {
  const captureScale = captureScaleFor(config);
  const { fps, resolution } = config.video;
  const { width, height } = resolution;
  const recordingDir = join(process.cwd(), ".demo-reel-temp");

  // Playwright pins deviceScaleFactor to 1 whenever a viewport is given, and
  // recordVideo then pads the unscaled picture with grey. A scaled capture
  // therefore sizes the window and device scale at the browser level, leaves
  // the context viewport null, and fixes the CSS viewport over CDP instead.
  const scaled = captureScale > 1;
  const launchOptions = chromiumLaunchOptions(headed);
  const browser = await chromium.launch(
    scaled
      ? {
          ...launchOptions,
          args: [
            ...(launchOptions.args ?? []),
            `--force-device-scale-factor=${captureScale}`,
            `--window-size=${width},${height}`,
          ],
        }
      : launchOptions,
  );
  const context = await browser.newContext(
    scaled
      ? {
          viewport: null,
          recordVideo: {
            dir: recordingDir,
            size: captureSize(resolution, captureScale),
            fps,
          },
        }
      : {
          viewport: resolution,
          recordVideo: { dir: recordingDir, size: resolution, fps },
        },
  );
  context.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
  const page = await context.newPage();
  if (scaled) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 0,
      mobile: false,
    });
  }
  // Stamped here rather than before newContext: the video begins with the page
  // that records it, so this is the tightest signal the API offers for frame
  // zero. Verified against encoded output — recorded duration tracks this clock
  // to well under a percent.
  return {
    browser,
    context,
    page,
    isRecording: true,
    captureScale,
    recordingStartedAt: Date.now(),
  };
}

export async function closeSession(
  session: BrowserSession,
  saveSessionFn?: () => Promise<void>,
): Promise<string | null> {
  if (session.closePromise) return session.closePromise;

  session.closePromise = closeSessionOnce(session, saveSessionFn);
  try {
    return await session.closePromise;
  } catch (error) {
    // A failed close is retryable: releaseAll intentionally keeps the session
    // tracked so it can try again. A successful close stays cached as the
    // single answer for every later caller.
    session.closePromise = undefined;
    throw error;
  }
}

async function closeSessionOnce(
  session: BrowserSession,
  saveSessionFn?: () => Promise<void>,
): Promise<string | null> {
  const { page, context, browser, isRecording } = session;

  // Before the close, so the tail measures footage that was actually captured
  // rather than however long teardown happens to take.
  session.recordingEndedAt = Date.now();

  await page.close();

  let tempVideoPath: string | null = null;
  if (isRecording) {
    const video = page.video();
    if (video) {
      tempVideoPath = await video.path();
    }
  }

  if (saveSessionFn) {
    await saveSessionFn();
  }

  await context.close();
  await browser.close();

  if (isRecording && !tempVideoPath) {
    throw new Error("No video was recorded");
  }

  return tempVideoPath;
}
