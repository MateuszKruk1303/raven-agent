import { Hono } from "hono";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { findLogFile } from "../agent/session-logger.js";

export const logFileRoutes = new Hono();

const LOG_ENTRY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z\s{2}\[(\w+)\]/;

function readAllLines(filePath: string): string[] {
  return readFileSync(filePath, "utf8").split("\n");
}

function computeTypeCounts(lines: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of lines) {
    const m = LOG_ENTRY_RE.exec(line);
    if (m?.[1]) counts[m[1]] = (counts[m[1]] ?? 0) + 1;
  }
  return counts;
}

logFileRoutes.get("/file/:sessionId", (c) => {
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ found: false });
  try {
    const stat = statSync(filePath);
    const lines = readAllLines(filePath);
    return c.json({
      found: true,
      fileName: basename(filePath),
      sizeBytes: stat.size,
      totalLines: lines.length,
      modifiedAt: stat.mtime.toISOString(),
      typeCounts: computeTypeCounts(lines),
    });
  } catch { return c.json({ found: false }); }
});

logFileRoutes.get("/file/:sessionId/lines", (c) => {
  const from  = Math.max(0, parseInt(c.req.query("from")  ?? "0", 10));
  const count = Math.min(500, Math.max(1, parseInt(c.req.query("count") ?? "200", 10)));
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ found: false, lines: [], from, count });
  try {
    const all = readAllLines(filePath);
    const slice = all.slice(from, from + count);
    return c.json({ found: true, lines: slice, from, count: slice.length, totalLines: all.length });
  } catch { return c.json({ found: false, lines: [], from, count }); }
});

logFileRoutes.get("/file/:sessionId/search", (c) => {
  const q   = (c.req.query("q") ?? "").trim();
  const max = Math.min(200, Math.max(1, parseInt(c.req.query("max") ?? "100", 10)));
  if (!q) return c.json({ found: true, results: [], total: 0 });
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ found: false, results: [], total: 0 });
  try {
    const all = readAllLines(filePath);
    const lower = q.toLowerCase();
    const results: Array<{ lineNo: number; line: string }> = [];
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.toLowerCase().includes(lower)) {
        results.push({ lineNo: i + 1, line: all[i]! });
        if (results.length >= max) break;
      }
    }
    return c.json({ found: true, results, total: results.length, capped: results.length >= max });
  } catch { return c.json({ found: false, results: [], total: 0 }); }
});

logFileRoutes.get("/file/:sessionId/download", (c) => {
  const filePath = findLogFile(c.req.param("sessionId"));
  if (!filePath) return c.json({ error: "Log file not found" }, 404);
  try {
    return new Response(readFileSync(filePath, "utf8"), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${basename(filePath)}"`,
      },
    });
  } catch { return c.json({ error: "Failed to read log file" }, 500); }
});
