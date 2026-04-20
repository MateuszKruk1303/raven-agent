import { Hono } from "hono";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const promptFileRoutes = new Hono();

const PROMPTS_DIR = resolve(process.cwd(), "../../prompts");

function safeReadPromptsDir(): Array<{ name: string; slug: string }> {
  try {
    return readdirSync(PROMPTS_DIR)
      .filter((f) => f.endsWith(".md"))
      .map((f) => ({ name: f.replace(/\.md$/, ""), slug: f.replace(/\.md$/, "") }));
  } catch {
    return [];
  }
}

promptFileRoutes.get("/prompt-files", (c) => {
  return c.json(safeReadPromptsDir());
});

promptFileRoutes.get("/prompt-files/:slug", (c) => {
  const slug = c.req.param("slug").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!slug) return c.json({ error: "Invalid slug" }, 400);

  const filePath = join(PROMPTS_DIR, `${slug}.md`);
  try {
    const content = readFileSync(filePath, "utf8");
    return c.json({ slug, content });
  } catch {
    return c.json({ error: "Prompt file not found" }, 404);
  }
});


