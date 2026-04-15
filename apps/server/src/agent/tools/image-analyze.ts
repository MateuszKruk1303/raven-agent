import { access, readFile } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";

import { getTrace } from "../langfuse-client.js";
import type { BuiltinTool } from "./types";

type GeminiPart =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } }
  | { file_data: { mime_type: string; file_uri: string } };

const SUPPORTED_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

function isUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function mimeFromUrl(url: string): string {
  const clean = url.split("?")[0] ?? url;
  const ext = extname(clean).toLowerCase();
  return SUPPORTED_MIME[ext] ?? "image/jpeg";
}

async function buildImagePart(source: string): Promise<GeminiPart> {
  if (isUrl(source)) {
    // Fetch the image and convert to base64 inline_data
    const res = await fetch(source, {
      signal: AbortSignal.timeout(15000),
      headers: { "User-Agent": "raven-agent/1.0" },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch image (${res.status}): ${source}`);
    }
    const mime =
      res.headers.get("content-type")?.split(";")[0]?.trim() ??
      mimeFromUrl(source);
    const buffer = await res.arrayBuffer();
    const data = Buffer.from(buffer).toString("base64");
    return { inline_data: { mime_type: mime, data } };
  }

  // Local file path — resolve relative paths against cwd, then monorepo root
  let resolvedPath = isAbsolute(source)
    ? source
    : resolve(process.cwd(), source);
  if (!isAbsolute(source)) {
    try {
      await access(resolvedPath);
    } catch {
      // Fall back to monorepo root (2 levels up from apps/server)
      resolvedPath = resolve(process.cwd(), "../../", source);
    }
  }

  const ext = extname(resolvedPath).toLowerCase();
  const mime = SUPPORTED_MIME[ext];
  if (!mime) {
    throw new Error(
      `Unsupported image extension "${ext}". Supported: ${Object.keys(SUPPORTED_MIME).join(", ")}`,
    );
  }
  const buffer = await readFile(resolvedPath);
  const data = buffer.toString("base64");
  return { inline_data: { mime_type: mime, data } };
}

const imageAnalyzeTool: BuiltinTool = {
  id: "image_analyze",
  displayName: "Image Analyze",
  description:
    "Describes the visual contents of one or more images and transcribes any text visible in them (OCR). Does NOT interpret, reason about, or solve anything — raw description only.",
  category: "vision",
  definition: {
    type: "function",
    function: {
      name: "image_analyze",
      description:
        "Returns a thorough visual description of one or more images and transcribes any text found in them (OCR). " +
        "This tool ONLY describes what is literally visible — it does NOT interpret meaning, draw conclusions, solve problems, or answer questions. " +
        "Use it to obtain raw image content; apply your own reasoning to the description afterwards. " +
        "Each image can be a publicly accessible URL or an absolute local file path.",
      parameters: {
        type: "object",
        properties: {
          images: {
            type: "array",
            items: { type: "string" },
            description:
              "List of image sources to describe. Each item must be either a public URL " +
              "(https://...) or an absolute local file path. Supported formats: JPEG, PNG, GIF, WebP, BMP.",
          },
          focus: {
            type: "string",
            description:
              "Optional hint that tells the tool HOW to structure or focus the description — " +
              "e.g. 'describe each cell of the 3x4 grid separately' or 'list every visible text label'. " +
              "Must request a description of image contents only. " +
              "Do NOT use this to ask for conclusions, answers, or reasoning — the tool will ignore such requests.",
          },
        },
        required: ["images"],
      },
    },
  },
  handler: async (args, context) => {
    const sources = args.images as string[];
    const focus = args.focus as string | undefined;

    if (!sources.length) {
      return "Error: no images provided.";
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return "Error: GEMINI_API_KEY environment variable is not set.";
    }

    // Build image parts (resolve URLs / local files → base64)
    const imageParts: GeminiPart[] = [];
    const loadErrors: string[] = [];

    await Promise.all(
      sources.map(async (src, i) => {
        try {
          imageParts[i] = await buildImagePart(src);
        } catch (err) {
          loadErrors.push(`Image[${i}] "${src}": ${(err as Error).message}`);
        }
      }),
    );

    if (loadErrors.length) {
      return `Error loading images:\n${loadErrors.join("\n")}`;
    }

    const focusClause = focus
      ? `\n\nDescription focus (follow this structure exactly): ${focus}`
      : "";

    const analysisInstruction =
      "Your task is to produce a precise, factual description of what is visible in the image(s)." +
      focusClause + "\n\n" +
      "Rules:\n" +
      "1. Describe every visible element — objects, people, scenes, colors, layout, spatial arrangement.\n" +
      "2. If the image has a grid, table, or divided sections, describe each section individually, " +
      "using row/column coordinates (e.g. Row 1 Col 3: ...).\n" +
      "3. Transcribe ALL text exactly as it appears — word for word, preserving formatting.\n" +
      "4. Describe logos, symbols, charts, diagrams, UI elements accurately.\n" +
      "5. DO NOT answer questions, draw conclusions, or solve tasks — only report what you see.\n" +
      "Be systematic and exhaustive.";

    const parts: GeminiPart[] = [{ text: analysisInstruction }, ...imageParts];

    const model = process.env.GEMINI_VISION_MODEL ?? "gemini-2.5-flash";
    // thinkingConfig is supported on gemini-2.5-* models only
    const supportsThinking = model.startsWith("gemini-2.5");

    const body = {
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 8192,
        ...(supportsThinking && { thinkingConfig: { thinkingBudget: 2048 } }),
      },
    };
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const trace = getTrace(context.sessionId);
    const generation = trace?.generation({
      name: "image-analyze",
      model: `google/${model}`,
      input: { images: sources, focus },
      metadata: { imageCount: sources.length },
    });

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      generation?.end({ output: `error: ${res.status}`, level: "ERROR" });
      return `Gemini API error (${res.status}): ${errText}`;
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
        finishReason?: string;
      }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
      error?: { message: string };
    };

    if (json.error) {
      generation?.end({ output: `error: ${json.error.message}`, level: "ERROR" });
      return `Gemini API error: ${json.error.message}`;
    }

    const text = json.candidates
      ?.flatMap((c) => c.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();

    if (!text) {
      generation?.end({ output: "empty response", level: "WARNING" });
      return "Gemini returned an empty response.";
    }

    generation?.end({
      output: text,
      usage: json.usageMetadata
        ? {
            input: json.usageMetadata.promptTokenCount,
            output: json.usageMetadata.candidatesTokenCount,
            total: json.usageMetadata.totalTokenCount,
            unit: "TOKENS",
          }
        : undefined,
    });

    return text;
  },
};

export default imageAnalyzeTool;
