import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { BuiltinTool, ToolContext } from "./types";

const MAX_ASSETS = 300;
const FILE_EXTENSIONS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "zip", "rar", "tar", "gz", "7z",
  "mp3", "mp4", "wav", "ogg", "flac", "aac", "webm", "mkv", "avi", "mov",
  "png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "bmp", "tiff",
  "txt", "csv", "json", "xml",
]);

const FETCH_HEADERS = { "User-Agent": "raven-agent/1.0" };

function urlToSlug(url: string, maxLen = 100): string {
  return url
    .replace(/^https?:\/\//, "")
    .replace(/[^a-z0-9]/gi, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, maxLen);
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function extractPageLinks(html: string, baseUrl: string): string[] {
  const linkRegex = /href=["']([^"']+)["']/gi;
  const links: string[] = [];
  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    const href = match[1];
    if (!href || href.startsWith("#") || href.startsWith("javascript:") || href.startsWith("mailto:")) continue;
    try {
      links.push(new URL(href, baseUrl).toString());
    } catch {
      // skip invalid
    }
  }
  return links;
}

function extractAssetUrls(html: string, baseUrl: string): string[] {
  const assets = new Set<string>();

  const patterns: RegExp[] = [
    // img src
    /<img[^>]+src=["']([^"']+)["']/gi,
    // audio src / source src inside audio
    /<audio[^>]+src=["']([^"']+)["']/gi,
    /<video[^>]+src=["']([^"']+)["']/gi,
    /<source[^>]+src=["']([^"']+)["']/gi,
    // background images in style attrs
    /url\(["']?([^"')]+)["']?\)/gi,
    // data-src (lazy load)
    /data-src=["']([^"']+)["']/gi,
  ];

  for (const pattern of patterns) {
    let m;
    while ((m = pattern.exec(html)) !== null) {
      const raw = m[1];
      if (!raw) continue;
      try {
        assets.add(new URL(raw, baseUrl).toString());
      } catch {
        // skip
      }
    }
  }

  // Also pick up href links pointing to file extensions
  for (const link of extractPageLinks(html, baseUrl)) {
    const urlPath = link.split("?")[0] ?? link;
    const ext = urlPath.split(".").pop()?.toLowerCase();
    if (ext && FILE_EXTENSIONS.has(ext)) {
      assets.add(link);
    }
  }

  return [...assets];
}

async function fetchPage(url: string): Promise<{ html: string; status: number } | null> {
  try {
    const res = await fetch(url, {
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(15000),
    });
    const html = await res.text();
    return { html, status: res.status };
  } catch {
    return null;
  }
}

async function downloadAsset(assetUrl: string, dir: string): Promise<string | null> {
  try {
    const res = await fetch(assetUrl, {
      signal: AbortSignal.timeout(20000),
      headers: FETCH_HEADERS,
    });
    if (!res.ok) return null;

    const urlPath = assetUrl.split("?")[0] ?? assetUrl;
    const extMatch = urlPath.split(".").pop();
    const ext = extMatch ? extMatch.slice(0, 10) : "bin";
    const slug = urlToSlug(urlPath, 80);
    const filename = `${slug}.${ext}`;

    const buffer = await res.arrayBuffer();
    await writeFile(join(dir, filename), Buffer.from(buffer));
    return assetUrl;
  } catch {
    return null;
  }
}

const webScrapeTool: BuiltinTool = {
  id: "web_scrape",
  displayName: "Web Scrape",
  description:
    "Fetch a webpage and extract readable text content. Optionally crawl all subpages and download assets (images, audio, video, files).",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "web_scrape",
      description:
        "Fetch a webpage and return its text content. " +
        "When crawl=true, recursively visits all same-domain subpages and optionally downloads every asset " +
        "(images, audio, video, PDFs, etc.) to disk. Returns a summary with the output directory path.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The URL of the webpage to scrape",
          },
          extract_links: {
            type: "boolean",
            description:
              "Whether to include a list of links found on the page (default: false). Only used in simple (non-crawl) mode.",
          },
          crawl: {
            type: "boolean",
            description:
              "Crawl all subpages reachable from the given URL (same domain only) and save each as a markdown-like text file on disk. Default: false.",
          },
          max_pages: {
            type: "number",
            description: "Maximum number of pages to crawl (default: 50). Used only when crawl=true.",
          },
          download_assets: {
            type: "boolean",
            description:
              "Download all assets (images, audio, video, documents) found during the crawl to disk (default: true). Used only when crawl=true.",
          },
        },
        required: ["url"],
      },
    },
  },
  handler: async (args, context: ToolContext) => {
    const url = args.url as string;
    const crawl = (args.crawl as boolean | undefined) ?? false;

    // ── Simple single-page mode ──────────────────────────────────────────────
    if (!crawl) {
      const shouldExtractLinks = (args.extract_links as boolean | undefined) ?? false;

      const page = await fetchPage(url);
      if (!page) return `Error: failed to fetch ${url}`;

      const text = htmlToText(page.html);
      const preview = text.length > 3000 ? text.slice(0, 3000) + "\n...[truncated]" : text;
      let result = `URL: ${url}\nStatus: ${page.status}\n\n${preview}`;

      if (shouldExtractLinks) {
        const links = extractPageLinks(page.html, url);
        const unique = [...new Set(links)].slice(0, 50);
        result += `\n\n--- Links found (${unique.length}) ---\n${unique.join("\n")}`;
      }

      return result;
    }

    // ── Full crawl mode ──────────────────────────────────────────────────────
    const maxPages = (args.max_pages as number | undefined) ?? 50;
    const downloadAssets = (args.download_assets as boolean | undefined) ?? true;

    const rootUrl = new URL(url);
    const allowedOrigin = rootUrl.origin;

    const id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    const baseDir = join(process.cwd(), "scraping", `session-${context.sessionId}`, `crawl-${id}`);
    const pagesDir = join(baseDir, "pages");
    const assetsDir = join(baseDir, "assets");

    await mkdir(pagesDir, { recursive: true });
    if (downloadAssets) await mkdir(assetsDir, { recursive: true });

    // BFS crawl
    const visited = new Set<string>();
    const queue: string[] = [url];
    const allAssetUrls = new Set<string>();
    const savedPageFiles: string[] = [];
    const errors: string[] = [];

    while (queue.length > 0 && visited.size < maxPages) {
      const current = queue.shift()!;
      const normalised = current.split("#")[0] ?? current;
      if (visited.has(normalised)) continue;
      visited.add(normalised);

      const page = await fetchPage(normalised);
      if (!page) {
        errors.push(normalised);
        continue;
      }

      // Save page as text file
      const pageIndex = visited.size;
      const slug = urlToSlug(normalised);
      const filename = `${String(pageIndex).padStart(3, "0")}_${slug}.txt`;
      const text = htmlToText(page.html);

      const pageContent = [
        `URL: ${normalised}`,
        `Status: ${page.status}`,
        "",
        text,
      ].join("\n");

      await writeFile(join(pagesDir, filename), pageContent, "utf-8");
      savedPageFiles.push(filename);

      // Collect assets
      if (downloadAssets) {
        for (const assetUrl of extractAssetUrls(page.html, normalised)) {
          allAssetUrls.add(assetUrl);
        }
      }

      // Enqueue same-domain links
      if (visited.size < maxPages) {
        for (const link of extractPageLinks(page.html, normalised)) {
          const normalLink = link.split("#")[0] ?? link;
          try {
            const linkUrl = new URL(normalLink);
            if (linkUrl.origin === allowedOrigin && !visited.has(normalLink)) {
              queue.push(normalLink);
            }
          } catch {
            // skip
          }
        }
      }
    }

    // Download assets in parallel (capped)
    const downloadedAssets: string[] = [];
    if (downloadAssets && allAssetUrls.size > 0) {
      const assetList = [...allAssetUrls].slice(0, MAX_ASSETS);
      const results = await Promise.allSettled(
        assetList.map((u) => downloadAsset(u, assetsDir)),
      );
      for (const r of results) {
        if (r.status === "fulfilled" && r.value) {
          downloadedAssets.push(r.value);
        }
      }
    }

    // Write metadata
    const metadata = {
      id,
      crawledUrl: url,
      crawledAt: new Date().toISOString(),
      totalPages: savedPageFiles.length,
      totalAssets: downloadedAssets.length,
      errors: errors.length,
      directory: baseDir,
      pages: savedPageFiles,
      assets: downloadedAssets,
    };
    await writeFile(join(baseDir, "metadata.json"), JSON.stringify(metadata, null, 2), "utf-8");

    return [
      `Crawl complete.`,
      `ID:            ${id}`,
      `Directory:     ${baseDir}`,
      `Pages scraped: ${savedPageFiles.length}`,
      `Assets saved:  ${downloadedAssets.length}`,
      errors.length ? `Fetch errors:  ${errors.length}` : "",
      ``,
      `Pages dir:  ${pagesDir}`,
      downloadAssets ? `Assets dir: ${assetsDir}` : "",
      `Metadata:   ${join(baseDir, "metadata.json")}`,
    ]
      .filter(Boolean)
      .join("\n");
  },
};

export default webScrapeTool;
