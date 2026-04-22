import { readFile } from "node:fs/promises";
import path from "node:path";

import { getTrace } from "../langfuse-client.js";
import type { BuiltinTool } from "./types";

const SUPPORTED_MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
};

function mimeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_MIME[ext] ?? "audio/mpeg";
}

const audioTranscribeTool: BuiltinTool = {
  id: "audio_transcribe",
  displayName: "Audio Transcribe",
  description: "Transcribe speech from an audio file (local path) using Gemini. Returns raw transcript text only.",
  category: "audio",
  definition: {
    type: "function",
    function: {
      name: "audio_transcribe",
      description:
        "Transcribe the spoken content of an audio file (MP3, WAV, OGG, FLAC, M4A). " +
        "Pass an absolute local file path — typically a file saved by centrala_query when it received an audio attachment. " +
        "Returns the raw transcript text. Does NOT interpret meaning — apply your own reasoning afterwards.",
      parameters: {
        type: "object",
        properties: {
          file_path: {
            type: "string",
            description: "Absolute path to the audio file on disk.",
          },
          language: {
            type: "string",
            description: "Optional BCP-47 language hint, e.g. 'pl', 'en'. Omit for auto-detect.",
          },
        },
        required: ["file_path"],
      },
    },
  },
  handler: async (args, context) => {
    const filePath = args.file_path as string;
    const language = args.language as string | undefined;

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return "Error: GEMINI_API_KEY is not set.";

    let buf: Buffer;
    try {
      buf = await readFile(filePath);
    } catch (err) {
      return `Error reading file "${filePath}": ${err instanceof Error ? err.message : String(err)}`;
    }

    const mime = mimeFromPath(filePath);
    const data = buf.toString("base64");

    const langClause = language ? ` Transcribe in language: ${language}.` : "";
    const prompt =
      `Transcribe the spoken content of this audio file verbatim.${langClause} ` +
      `Return only the transcript text — no commentary, no timestamps unless clearly spoken.`;

    const model = process.env.GEMINI_AUDIO_MODEL ?? process.env.GEMINI_VISION_MODEL ?? "gemini-2.5-flash";
    const supportsThinking = model.startsWith("gemini-2.5");

    const body = {
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mime, data } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.0,
        maxOutputTokens: 8192,
        ...(supportsThinking && { thinkingConfig: { thinkingBudget: 0 } }),
      },
    };

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const trace = getTrace(context.sessionId);
    const generation = trace?.generation({
      name: "audio-transcribe",
      model: `google/${model}`,
      input: { filePath, language },
      metadata: { fileSizeBytes: buf.length, mime },
    });

    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      generation?.end({ output: `network error`, level: "ERROR" });
      return `Network error calling Gemini: ${err instanceof Error ? err.message : String(err)}`;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      generation?.end({ output: `error: ${res.status}`, level: "ERROR" });
      return `Gemini API error (${res.status}): ${errText}`;
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
      error?: { message: string };
    };

    if (json.error) {
      generation?.end({ output: `error: ${json.error.message}`, level: "ERROR" });
      return `Gemini API error: ${json.error.message}`;
    }

    const transcript = json.candidates
      ?.flatMap((c) => c.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();

    if (!transcript) {
      generation?.end({ output: "empty response", level: "WARNING" });
      return "Gemini returned an empty transcript.";
    }

    generation?.end({
      output: transcript,
      usage: json.usageMetadata
        ? {
            input: json.usageMetadata.promptTokenCount,
            output: json.usageMetadata.candidatesTokenCount,
            total: json.usageMetadata.totalTokenCount,
            unit: "TOKENS",
          }
        : undefined,
    });

    return transcript;
  },
};

export default audioTranscribeTool;
