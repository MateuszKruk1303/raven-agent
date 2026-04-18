import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface BrowserPage {
  context: BrowserContext;
  page: Page;
}

let sharedBrowser: Browser | null = null;
const sessionPages = new Map<string, BrowserPage>();

async function getSharedBrowser(): Promise<Browser> {
  if (sharedBrowser?.isConnected()) return sharedBrowser;
  sharedBrowser = await chromium.launch({
    headless: true,
    args: ["--disable-blink-features=AutomationControlled"],
  });
  return sharedBrowser;
}

export async function createBrowserPage(sessionId: string): Promise<void> {
  if (sessionPages.has(sessionId)) return;
  const browser = await getSharedBrowser();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();
  sessionPages.set(sessionId, { context, page });
}

export function getBrowserPage(sessionId: string): Page {
  const entry = sessionPages.get(sessionId);
  if (!entry) throw new Error(`No browser page for session ${sessionId}. Was createBrowserPage called?`);
  return entry.page;
}

export async function closeBrowserPage(sessionId: string): Promise<void> {
  const entry = sessionPages.get(sessionId);
  if (!entry) return;
  await entry.context.close().catch(() => {});
  sessionPages.delete(sessionId);
}

export async function takeScreenshot(sessionId: string, label?: string): Promise<string> {
  const page = getBrowserPage(sessionId);
  const screenshotsDir = join(tmpdir(), "raven-agent-screenshots");
  await mkdir(screenshotsDir, { recursive: true });
  const filename = label ? `${label}-${Date.now()}.png` : `screenshot-${Date.now()}.png`;
  const filepath = join(screenshotsDir, filename);
  await page.screenshot({ path: filepath, fullPage: false });
  return filepath;
}
