import type { BuiltinTool } from "../../tools/types.js";
import { getBrowserPage, takeScreenshot } from "./browser.js";

const ERROR_PATTERNS = ["page not found", "sorry, we", "404", "not available", "access denied"];

function isLikelyErrorPage(title: string, bodyText: string): boolean {
  const text = `${title} ${bodyText.slice(0, 300)}`.toLowerCase();
  return ERROR_PATTERNS.some((p) => text.includes(p));
}

export const browserNavigateTool: BuiltinTool = {
  id: "browser_navigate",
  displayName: "Browser Navigate",
  description: "Open a URL in the browser and return page title, final URL, and body text preview.",
  category: "browser",
  definition: {
    type: "function",
    function: {
      name: "browser_navigate",
      description:
        "Navigate to a URL. Returns title, final URL, status, and first 3000 characters of body text. " +
        "Use browser_evaluate for targeted data extraction after navigating.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Full URL to navigate to (include https://)" },
        },
        required: ["url"],
      },
    },
  },
  handler: async (args, context) => {
    const page = getBrowserPage(context.sessionId);
    const url = String(args.url);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
    await page.waitForTimeout(1500);
    const title = await page.title();
    const finalUrl = page.url();
    const bodyText = await page.innerText("body").catch(() => "");
    const status = isLikelyErrorPage(title, bodyText) ? "error" : "ok";
    return JSON.stringify({ title, url: finalUrl, status, bodyPreview: bodyText.slice(0, 3000) });
  },
};

export const browserEvaluateTool: BuiltinTool = {
  id: "browser_evaluate",
  displayName: "Browser Evaluate",
  description: "Execute JavaScript in the browser DOM and return the result.",
  category: "browser",
  definition: {
    type: "function",
    function: {
      name: "browser_evaluate",
      description:
        "Run JavaScript in the current browser page and return its result. " +
        "The most efficient tool for data extraction — returns only what you ask for. " +
        "Example: document.querySelector('h1')?.textContent",
      parameters: {
        type: "object",
        properties: {
          code: { type: "string", description: "JavaScript expression or IIFE to execute in the DOM" },
        },
        required: ["code"],
      },
    },
  },
  handler: async (args, context) => {
    const page = getBrowserPage(context.sessionId);
    const result = await page.evaluate(String(args.code));
    return typeof result === "string" ? result : JSON.stringify(result, null, 2);
  },
};

export const browserClickTool: BuiltinTool = {
  id: "browser_click",
  displayName: "Browser Click",
  description: "Click a page element by CSS selector or visible text.",
  category: "browser",
  definition: {
    type: "function",
    function: {
      name: "browser_click",
      description: "Click an element on the current page. Provide either a CSS selector or visible text.",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector for the element" },
          text: { type: "string", description: "Visible text of the element to click" },
        },
      },
    },
  },
  handler: async (args, context) => {
    const page = getBrowserPage(context.sessionId);
    if (args.selector) {
      await page.click(String(args.selector), { timeout: 5000 });
    } else if (args.text) {
      await page.getByText(String(args.text), { exact: false }).first().click({ timeout: 5000 });
    } else {
      return "Error: provide either selector or text";
    }
    await page.waitForTimeout(1500);
    return JSON.stringify({ title: await page.title(), url: page.url(), status: "ok" });
  },
};

export const browserTypeTool: BuiltinTool = {
  id: "browser_type",
  displayName: "Browser Type",
  description: "Fill a text input field, optionally pressing Enter.",
  category: "browser",
  definition: {
    type: "function",
    function: {
      name: "browser_type",
      description: "Fill a text input identified by CSS selector. Optionally press Enter after.",
      parameters: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector for the input element" },
          text: { type: "string", description: "Text to type" },
          pressEnter: { type: "boolean", description: "Press Enter after typing (default false)" },
        },
        required: ["selector", "text"],
      },
    },
  },
  handler: async (args, context) => {
    const page = getBrowserPage(context.sessionId);
    await page.fill(String(args.selector), String(args.text), { timeout: 5000 });
    if (args.pressEnter) {
      await page.press(String(args.selector), "Enter");
      await page.waitForTimeout(2000);
    }
    return JSON.stringify({ title: await page.title(), url: page.url(), status: "ok" });
  },
};

export const browserScreenshotTool: BuiltinTool = {
  id: "browser_screenshot",
  displayName: "Browser Screenshot",
  description: "Capture the current browser viewport. Returns file path for use with image_analyze.",
  category: "browser",
  definition: {
    type: "function",
    function: {
      name: "browser_screenshot",
      description:
        "Take a screenshot of the current page viewport. " +
        "Returns an absolute file path — pass it to image_analyze to inspect the visual content.",
      parameters: {
        type: "object",
        properties: {
          label: { type: "string", description: "Optional label for the screenshot filename" },
        },
      },
    },
  },
  handler: async (args, context) => {
    const filepath = await takeScreenshot(context.sessionId, args.label ? String(args.label) : undefined);
    return `Screenshot saved: ${filepath}\nUse image_analyze with this path to inspect it visually.`;
  },
};

export const BROWSER_TOOLS: BuiltinTool[] = [
  browserNavigateTool,
  browserEvaluateTool,
  browserClickTool,
  browserTypeTool,
  browserScreenshotTool,
];
