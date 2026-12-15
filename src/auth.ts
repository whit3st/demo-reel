import { mkdir, readFile, writeFile, unlink } from "fs/promises";
import { statSync } from "fs";
import { dirname, join } from "path";
import type { Page, BrowserContext } from "playwright";
import type { AuthStorageConfig, AuthValidateConfig, StorageType } from "./schemas.js";

// Session data structure
export interface SessionData {
  name: string;
  timestamp: number;
  cookies: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: "Strict" | "Lax" | "None";
  }>;
  localStorage?: Record<string, Record<string, string>>; // domain -> key-value pairs
}

const DEFAULT_SESSIONS_DIR = ".demo-reel-sessions";

function getSessionFilePath(sessionName: string, cwd: string = process.cwd()): string {
  return join(cwd, DEFAULT_SESSIONS_DIR, `${sessionName}.json`);
}

/**
 * Load session data from file
 */
export async function loadSession(
  sessionName: string,
  cwd: string = process.cwd(),
): Promise<SessionData | null> {
  const filePath = getSessionFilePath(sessionName, cwd);

  try {
    const data = await readFile(filePath, "utf-8");
    return JSON.parse(data) as SessionData;
  } catch {
    return null;
  }
}

/**
 * Save session data to file
 */
export async function saveSession(
  sessionData: SessionData,
  cwd: string = process.cwd(),
): Promise<void> {
  const filePath = getSessionFilePath(sessionData.name, cwd);
  const dir = join(cwd, DEFAULT_SESSIONS_DIR);

  await mkdir(dir, { recursive: true });
  await writeFile(filePath, JSON.stringify(sessionData, null, 2));
}

/**
 * Directory that holds `.demo-reel-sessions`.
 *
 * `configPath` is a config FILE when the CLI loads one, but `generate()` passes
 * the working directory. Taking `dirname()` unconditionally therefore walked one
 * level ABOVE the project, writing session state — including live auth cookies —
 * next to it rather than inside it, where it is neither gitignored nor found by
 * anyone looking for it.
 */
export function resolveSessionBaseDir(configPath: string): string {
  try {
    if (statSync(configPath).isDirectory()) return configPath;
  } catch (error) {
    // Does not exist yet: treat it as a file path and use its parent.
    console.warn(
      `Warning: failed to stat ${configPath}; treating it as a file path and using its parent: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return dirname(configPath);
}

/**
 * Delete session file
 */
export async function clearSession(
  sessionName: string,
  cwd: string = process.cwd(),
): Promise<void> {
  const filePath = getSessionFilePath(sessionName, cwd);

  try {
    await unlink(filePath);
  } catch (error) {
    // File doesn't exist, ignore
    console.warn(
      `Warning: failed to remove session file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Drop the browser's own auth state.
 *
 * Deleting the session file is not enough. A stored session carries cookies for
 * the identity provider as well as the app, and those expire independently —
 * when the app's session dies first, restoring leaves a LIVE IdP cookie behind.
 * The login steps then click through to the IdP, which completes silently via
 * SSO instead of rendering its login form, and the run times out waiting for a
 * field that will never appear. Clearing here makes a re-login start from a
 * genuinely clean state.
 */
export async function clearBrowserSession(context: BrowserContext, page?: Page): Promise<void> {
  await context.clearCookies();

  // Best-effort: storage is origin-scoped and only reachable on a real page.
  if (page) {
    await page
      .evaluate(() => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch (error) {
          // Storage can be blocked; cookies are the part that matters here.
          console.warn(
            `Warning: failed to clear page storage: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })
      .catch((error: unknown) => {
        console.warn(
          `Warning: failed to clear page storage: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }
}

/**
 * Capture cookies from browser context
 */
export async function captureCookies(context: BrowserContext): Promise<SessionData["cookies"]> {
  const cookies = await context.cookies();
  return cookies.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expires,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite as "Strict" | "Lax" | "None",
  }));
}

/**
 * Capture localStorage from all pages in context
 */
export async function captureLocalStorage(
  context: BrowserContext,
): Promise<SessionData["localStorage"]> {
  const localStorageData: Record<string, Record<string, string>> = {};
  const pages = context.pages();

  for (const page of pages) {
    const url = new URL(page.url());
    const domain = url.hostname;

    try {
      const storage = await page.evaluate(() => {
        const data: Record<string, string> = {};
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key) {
            data[key] = localStorage.getItem(key) || "";
          }
        }
        return data;
      });

      if (Object.keys(storage).length > 0) {
        localStorageData[domain] = storage;
      }
    } catch (error) {
      // Page might be closed or unreachable
      console.warn(
        `Warning: failed to capture localStorage from ${domain}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return Object.keys(localStorageData).length > 0 ? localStorageData : undefined;
}

/**
 * Restore cookies to browser context
 */
export async function restoreCookies(
  context: BrowserContext,
  cookies: SessionData["cookies"],
): Promise<void> {
  if (cookies.length > 0) {
    await context.addCookies(cookies);
  }
}

/** Marks an origin as already restored, so the snapshot is applied once. */
const RESTORE_SENTINEL = "__demo_reel_storage_restored";

/**
 * Restore localStorage to every page the context opens.
 *
 * Registered as an init script rather than evaluated against a page, because at
 * the only moment this is ever called — `restoreSession`, before `handleAuth`
 * navigates — the page is still on `about:blank`. Reading `page.url()` there
 * yields an empty hostname, so the lookup missed every captured domain and the
 * restore silently did nothing, on every run, for every consumer who configured
 * `types: ["localStorage"]`.
 *
 * An init script also lands the values before the target origin's first script
 * runs, which is the point: an app that reads storage while bootstrapping is
 * exactly the kind that needs its session back.
 */
export async function restoreLocalStorage(
  context: BrowserContext,
  storageData: Record<string, Record<string, string>>,
): Promise<void> {
  if (Object.keys(storageData).length === 0) return;

  // Runs in the page. Shared by the init script and the immediate pass below so
  // the two cannot drift on the sentinel or the hostname match.
  const apply = ({
    data,
    sentinel,
  }: {
    data: Record<string, Record<string, string>>;
    sentinel: string;
  }) => {
    try {
      const entries = data[location.hostname];
      if (!entries) return;
      // Init scripts run on every document, so without this the captured
      // snapshot would be re-applied after each navigation — reverting a token
      // the app refreshed mid-run to the stale one it started with.
      // sessionStorage is scoped to the same origin and dies with the context,
      // which is exactly the lifetime this needs.
      if (sessionStorage.getItem(sentinel)) return;
      sessionStorage.setItem(sentinel, "1");
      for (const [key, value] of Object.entries(entries)) {
        localStorage.setItem(key, value);
      }
    } catch (error) {
      // Opaque origins (data:, sandboxed frames) throw on storage access. A
      // document the demo never asked for must not abort the run.
      console.warn(
        `Warning: failed to restore localStorage in page: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const arg = { data: storageData, sentinel: RESTORE_SENTINEL };

  await context.addInitScript(apply, arg);

  // Pages already sitting on a matching origin get the values now — the init
  // script would not reach them until their next navigation, and a caller that
  // restores after navigating is entitled to see the session take effect.
  for (const page of context.pages()) {
    try {
      await page.evaluate(apply, arg);
    } catch (error) {
      // Closed, crashed, or on an origin that refuses storage.
      console.warn(
        `Warning: failed to restore localStorage on a page: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/**
 * Validate if current session is still valid by checking for success indicator element
 */
export async function validateSession(
  page: Page,
  validateConfig: AuthValidateConfig,
  verbose?: boolean,
): Promise<boolean> {
  try {
    // Navigate to protected URL
    if (verbose) {
      console.log(`  → Navigating to: ${validateConfig.protectedUrl}`);
    }
    // `domcontentloaded`, not `networkidle`: an app that polls (long-poll,
    // websocket heartbeat, periodic refresh) never goes network-idle, so
    // validation timed out and reported "Login failed" for a session that was
    // in fact valid. Nothing here needs a settled network — the success
    // indicator below is waited for explicitly, which is the real signal.
    await page.goto(validateConfig.protectedUrl, { waitUntil: "domcontentloaded" });

    const currentUrl = page.url();
    if (verbose) {
      console.log(`  → Current URL: ${currentUrl}`);
    }

    // Wait a bit for any redirects or dynamic content
    await page.waitForTimeout(1000);

    // Try to find the success indicator element
    const selector = validateConfig.successIndicator;
    let locator;
    let selectorString: string | undefined;

    switch (selector.strategy) {
      case "testId":
        locator = page.getByTestId(selector.value);
        selectorString = `[data-testid="${selector.value}"]`;
        break;
      case "id":
        locator = page.locator(`#${selector.value}`);
        selectorString = `#${selector.value}`;
        break;
      case "class":
        locator = page.locator(`.${selector.value}`);
        selectorString = `.${selector.value}`;
        break;
      case "href":
        locator = page.locator(`[href="${selector.value}"]`);
        selectorString = `[href="${selector.value}"]`;
        break;
      case "data-node-id":
        locator = page.locator(`[data-node-id="${selector.value}"]`);
        selectorString = `[data-node-id="${selector.value}"]`;
        break;
      case "custom":
        locator = page.locator(selector.value);
        selectorString = selector.value;
        break;
    }

    if (locator) {
      locator = selector.index !== undefined ? locator.nth(selector.index) : locator.first();
    }

    if (verbose) {
      console.log(`  → Couldn't find selector. ${selectorString}`);
    }

    // Count matching elements for debugging
    const count = await locator?.count().catch(() => 0);
    if (verbose) {
      console.log(`  → Found ${count} matching element(s)`);
    }

    // Wait for element to be visible with timeout (indicates successful auth)
    // Use .first() to avoid strict mode violation when multiple elements match
    let isVisible = false;
    try {
      await locator?.waitFor({ state: "visible", timeout: 5000 });
      isVisible = true;
      if (verbose) {
        console.log("  → Element is visible!");
      }
    } catch (error) {
      isVisible = false;
      if (verbose) {
        console.log(
          `  → Element not visible (timeout): ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    }

    return isVisible;
  } catch (error) {
    if (verbose) {
      console.log(
        `  → Validation error: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
    return false;
  }
}

/**
 * Check if a specific storage type is configured
 */
export function hasStorageType(storageConfig: AuthStorageConfig, type: StorageType): boolean {
  return storageConfig.types.includes(type);
}

/**
 * Get the session file path for a given storage config
 */
export function getSessionPath(
  storageConfig: AuthStorageConfig,
  cwd: string = process.cwd(),
): string {
  if (storageConfig.file) {
    return join(cwd, storageConfig.file);
  }
  return getSessionFilePath(storageConfig.name, cwd);
}

/**
 * Restore session to browser context and page
 *
 * `_page` is unused since localStorage moved to a context-level init script,
 * and is kept only so existing positional call sites do not silently pass
 * `sessionData` into the wrong slot.
 */
export async function restoreSession(
  context: BrowserContext,
  _page: Page,
  sessionData: SessionData,
  storageConfig: AuthStorageConfig,
): Promise<void> {
  // Restore cookies if configured
  if (hasStorageType(storageConfig, "cookies")) {
    await restoreCookies(context, sessionData.cookies);
  }

  // Restore localStorage if configured and data exists
  if (hasStorageType(storageConfig, "localStorage") && sessionData.localStorage) {
    await restoreLocalStorage(context, sessionData.localStorage);
  }
}

/**
 * Capture session from browser context
 */
export async function captureSession(
  context: BrowserContext,
  storageConfig: AuthStorageConfig,
): Promise<SessionData> {
  const sessionData: SessionData = {
    name: storageConfig.name,
    timestamp: Date.now(),
    cookies: [],
  };

  // Capture cookies if configured
  if (hasStorageType(storageConfig, "cookies")) {
    sessionData.cookies = await captureCookies(context);
  }

  // Capture localStorage if configured
  if (hasStorageType(storageConfig, "localStorage")) {
    sessionData.localStorage = await captureLocalStorage(context);
  }

  return sessionData;
}

// Legacy exports for backward compatibility
export interface CookieAuth {
  persistCookies: boolean;
  cookieFile?: string;
  loginUrl?: string;
  successUrl?: string;
}

const DEFAULT_COOKIE_FILE = ".demo-reel-cookies.json";

export async function loadCookies(
  context: BrowserContext,
  cookieFile: string = DEFAULT_COOKIE_FILE,
  cwd: string = process.cwd(),
): Promise<boolean> {
  const filePath = join(cwd, cookieFile);

  try {
    const cookieData = await readFile(filePath, "utf-8");
    const cookies = JSON.parse(cookieData);

    if (Array.isArray(cookies) && cookies.length > 0) {
      await context.addCookies(cookies);
      return true;
    }
  } catch (error) {
    // File doesn't exist or is invalid - no cookies to restore
    console.warn(
      `Warning: failed to restore cookies from ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return false;
}

export async function saveCookies(
  context: BrowserContext,
  cookieFile: string = DEFAULT_COOKIE_FILE,
  cwd: string = process.cwd(),
): Promise<void> {
  const filePath = join(cwd, cookieFile);
  const cookies = await context.cookies();

  if (cookies.length > 0) {
    await mkdir(cwd, { recursive: true });
    await writeFile(filePath, JSON.stringify(cookies, null, 2));
  }
}

export async function isAuthenticated(page: Page, loginUrl?: string): Promise<boolean> {
  if (!loginUrl) {
    const url = page.url();
    return !url.includes("/login") && !url.includes("/signin");
  }

  const currentUrl = page.url();
  return !currentUrl.includes(loginUrl);
}

export async function clearCookies(
  cookieFile: string = DEFAULT_COOKIE_FILE,
  cwd: string = process.cwd(),
): Promise<void> {
  const filePath = join(cwd, cookieFile);

  try {
    await writeFile(filePath, "[]");
  } catch (error) {
    // Ignore errors
    console.warn(
      `Warning: failed to clear cookies file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
