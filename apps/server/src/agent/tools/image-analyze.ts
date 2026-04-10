import { access, readFile } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";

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
    "Analyze one or more images using Google Gemini Vision — describes contents in detail and extracts all text (OCR)",
  category: "vision",
  definition: {
    type: "function",
    function: {
      name: "image_analyze",
      description:
        "Analyze one or more images using Google Gemini Vision. " +
        "Returns a detailed description of the visual contents and, if any text is present, " +
        "transcribes it exactly as it appears in the image. " +
        "Each image can be a publicly accessible URL or an absolute local file path.",
      parameters: {
        type: "object",
        properties: {
          images: {
            type: "array",
            items: { type: "string" },
            description:
              "List of image sources to analyze. Each item must be either a public URL " +
              "(https://...) or an absolute local file path. Supported formats: JPEG, PNG, GIF, WebP, BMP.",
          },
          prompt: {
            type: "string",
            description:
              "Optional custom instruction to guide the analysis, e.g. " +
              "'Focus on the chart data' or 'List all product names visible'. " +
              "If omitted, the tool performs a full general analysis with OCR.",
          },
        },
        required: ["images"],
      },
    },
  },
  handler: async (args) => {
    const sources = args.images as string[];
    const customPrompt = args.prompt as string | undefined;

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

    const analysisInstruction =
      customPrompt ??
      "Analyze the image(s) in detail:\n" +
        "1. Describe everything you see — objects, people, scenes, colors, layout, style.\n" +
        "2. If there is any text anywhere in the image, transcribe it exactly, word for word, " +
        "preserving line breaks and formatting as closely as possible.\n" +
        "3. Note any logos, symbols, charts, diagrams, or UI elements and explain them.\n" +
        "Be thorough and precise.";

    const parts: GeminiPart[] = [{ text: analysisInstruction }, ...imageParts];

    const body = {
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 8192,
      },
    };

    const model = "gemini-2.5-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return `Gemini API error (${res.status}): ${errText}`;
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
        finishReason?: string;
      }>;
      error?: { message: string };
    };

    if (json.error) {
      return `Gemini API error: ${json.error.message}`;
    }

    const text = json.candidates
      ?.flatMap((c) => c.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();

    if (!text) {
      return "Gemini returned an empty response.";
    }

    return text;
  },
};

export default imageAnalyzeTool;
