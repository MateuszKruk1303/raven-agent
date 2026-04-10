import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import Firecrawl from "@mendable/firecrawl-js";

import type { BuiltinTool, ToolContext } from "./types";

const MAX_ASSETS = 200;

function urlToSlug(url: string, maxLen = 100): string {
  return url
    .replace(/^https?:\/\//, "")
    .replace(/[^a-z0-9]/gi, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, maxLen);
}

async function downloadAsset(assetUrl: string, dir: string): Promise<string | null> {
  try {
    const res = await fetch(assetUrl, {
      signal: AbortSignal.timeout(15000),
      headers: { "User-Agent": "raven-agent/1.0" },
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

const firecrawlScraperTool: BuiltinTool = {
  id: "firecrawl_scraper",
  displayName: "Firecrawl Scraper",
  description:
    "Crawl an entire website (subpages, images, files) using Firecrawl and save all content to disk",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "firecrawl_scraper",
      description:
        "Crawl a website recursively using Firecrawl, extracting all page content and assets. " +
        "Saves a markdown file per subpage plus downloaded assets to /scraping/result-scraping-<id>/. " +
        "Returns the output directory path and a crawl summary.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The root URL of the website to crawl",
          },
          max_pages: {
            type: "number",
            description: "Maximum number of pages to crawl (default: 50)",
          },
          download_assets: {
            type: "boolean",
            description:
              "Download images and files found on the crawled pages to disk (default: true)",
          },
        },
        required: ["url"],
      },
    },
  },
  handler: async (args, context: ToolContext) => {
    const url = args.url as string;
    const maxPages = (args.max_pages as number | undefined) ?? 50;
    const downloadAssets = (args.download_assets as boolean | undefined) ?? true;

    const apiKey = process.env.FIRECRAWL_API_KEY;
    if (!apiKey) {
      return "Error: FIRECRAWL_API_KEY environment variable is not set.";
    }

    // Build output directory
    const id =
      Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    const baseDir = join(process.cwd(), "scraping", `session-${context.sessionId}`, `crawl-${id}`);
    const pagesDir = join(baseDir, "pages");
    const assetsDir = join(baseDir, "assets");

    await mkdir(pagesDir, { recursive: true });
    if (downloadAssets) {
      await mkdir(assetsDir, { recursive: true });
    }

    // Crawl
    const app = new Firecrawl({ apiKey });
    const job = await app.crawl(url, {
      limit: maxPages,
      scrapeOptions: {
        formats: ["markdown", "html", "links", "images"],
      },
      timeout: 120,
    });

    const pages = job.data ?? [];
    const allAssetUrls = new Set<string>();
    const savedPageFiles: string[] = [];

    // Persist each page as a markdown file
    let pageIndex = 0;
    for (const page of pages) {
      pageIndex++;
      const sourceUrl = page.metadata?.sourceURL ?? `page-${pageIndex}`;
      const title = page.metadata?.title ?? "Untitled";
      const description = page.metadata?.description ?? "";

      const slug = urlToSlug(sourceUrl);
      const filename = `${String(pageIndex).padStart(3, "0")}_${slug}.md`;

      const lines: string[] = [
        `# ${title}`,
        `> Source: ${sourceUrl}`,
        description ? `> Description: ${description}` : "",
        "",
        page.markdown ?? "(no content)",
      ];

      // Append links section if present
      if (page.links && page.links.length > 0) {
        lines.push("", "## Links found on this page", ...page.links.map((l) => `- ${l}`));
      }

      await writeFile(join(pagesDir, filename), lines.join("\n"), "utf-8");
      savedPageFiles.push(filename);

      // Collect asset URLs: images reported by Firecrawl + ogImage
      if (downloadAssets) {
        for (const imgUrl of page.images ?? []) {
          allAssetUrls.add(imgUrl);
        }
        if (page.metadata?.ogImage) {
          allAssetUrls.add(page.metadata.ogImage);
        }
        if (page.metadata?.favicon) {
          try {
            allAssetUrls.add(new URL(page.metadata.favicon, sourceUrl).toString());
          } catch {
            // skip invalid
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

    // Write metadata summary
    const metadata = {
      id,
      crawledUrl: url,
      crawledAt: new Date().toISOString(),
      totalPages: pages.length,
      totalAssets: downloadedAssets.length,
      directory: baseDir,
      pages: savedPageFiles,
      assets: downloadedAssets,
    };
    await writeFile(
      join(baseDir, "metadata.json"),
      JSON.stringify(metadata, null, 2),
      "utf-8",
    );

    return [
      `Crawl complete.`,
      `ID:            ${id}`,
      `Directory:     ${baseDir}`,
      `Pages scraped: ${pages.length}`,
      `Assets saved:  ${downloadedAssets.length}`,
      ``,
      `Pages dir:  ${pagesDir}`,
      downloadAssets ? `Assets dir: ${assetsDir}` : "",
      `Metadata:   ${join(baseDir, "metadata.json")}`,
    ]
      .filter(Boolean)
      .join("\n");
  },
};

export default firecrawlScraperTool;
