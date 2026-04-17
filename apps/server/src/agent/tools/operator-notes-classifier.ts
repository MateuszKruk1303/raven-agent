/**
 * operator_notes_classifier — batch classifier for operator notes.
 *
 * Supports two input formats:
 *   - JSON array file (e.g. unique_notes.json) — array of strings
 *   - Plain text file — one note per line
 *
 * Each note is classified as "positive" (all OK) or "negative" (any error/warning/problem).
 * Results are written to two JSON files: positives.json and negatives.json (arrays of strings).
 *
 * Uses a cheap LLM via OpenRouter — the model's only job is classification.
 */

import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import readline from "node:readline";
import OpenAI from "openai";
import { env } from "@raven-agent/env/server";
import type { BuiltinTool } from "./types";
import { resolveSafePath } from "./fs-lib";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "google/gemini-3-flash-preview";
const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 100;

// ── Input loading ─────────────────────────────────────────────────────────────

async function loadNotesFromJson(absPath: string): Promise<string[]> {
  const raw = await fs.readFile(absPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed))
    throw new Error("JSON input must be an array of strings");
  return parsed.filter((n) => typeof n === "string" && n.trim().length > 0);
}

async function loadNotesFromText(absPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const lines: string[] = [];
    const rl = readline.createInterface({
      input: createReadStream(absPath, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    rl.on("line", (line) => {
      const t = line.trim();
      if (t) lines.push(t);
    });
    rl.on("close", () => resolve(lines));
    rl.on("error", reject);
  });
}

async function loadNotes(absPath: string): Promise<string[]> {
  return absPath.endsWith(".json")
    ? loadNotesFromJson(absPath)
    : loadNotesFromText(absPath);
}

// ── LLM classification ────────────────────────────────────────────────────────

type Label = "positive" | "negative" | "unknown";

interface ClassifiedNote {
  text: string;
  label: Label;
}

async function classifyBatch(
  notes: string[],
  model: string,
  client: OpenAI,
): Promise<ClassifiedNote[]> {
  const numbered = notes.map((n, i) => `${i + 1}. ${n}`).join("\n");

  const systemPrompt = `You are a strict binary classifier for operator notes.

Rules:
- "negative" = any note that mentions errors, failures, warnings, anomalies, problems, instability, or anything even slightly concerning
- "positive" = note clearly states everything is OK, stable, working as expected, no issues
- "unknown" = truly ambiguous or impossible to determine

Respond ONLY with a JSON array (no markdown, no explanation):
[{"i":1,"label":"positive"},{"i":2,"label":"negative"},...]

Use exactly these label values: positive, negative, unknown.`;

  const response = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: numbered },
    ],
    temperature: 0,
    max_tokens: notes.length * 25 + 50,
  });

  const raw = response.choices[0]?.message.content?.trim() ?? "[]";

  let parsed: Array<{ i: number; label: string }>;
  try {
    const json = raw
      .replace(/^```(?:json)?\n?/, "")
      .replace(/\n?```$/, "")
      .trim();
    parsed = JSON.parse(json);
  } catch {
    return notes.map((text) => ({ text, label: "unknown" as Label }));
  }

  return notes.map((text, idx) => {
    const entry = parsed.find((e) => e.i === idx + 1);
    const rawLabel = entry?.label ?? "unknown";
    const label: Label =
      rawLabel === "positive" || rawLabel === "negative" ? rawLabel : "unknown";
    return { text, label };
  });
}

// ── Tool definition ───────────────────────────────────────────────────────────

const operatorNotesClassifierTool: BuiltinTool = {
  id: "operator_notes_classifier",
  displayName: "Operator Notes Classifier",
  description:
    "Classify operator notes as positive (OK) or negative (error/problem) using a cheap LLM. Accepts a JSON array file or plain text file (one note per line). Writes results to positives.json and negatives.json.",
  category: "filesystem",

  definition: {
    type: "function",
    function: {
      name: "operator_notes_classifier",
      description: `Classify operator notes as positive (all OK) or negative (any error/warning/problem).

INPUT:
- JSON array file (e.g. unique_notes.json) — array of note strings
- Plain text file — one note per line

OUTPUT:
- positives_file: JSON array of notes classified as positive
- negatives_file: JSON array of notes classified as negative
- Unknown/ambiguous notes are counted but excluded from both files

All paths are relative to FS_ROOT. Uses a cheap LLM — model's only job is classification.`,
      parameters: {
        type: "object",
        properties: {
          input_file: {
            type: "string",
            description:
              'Path to the input file (default: "unique_notes.json"). JSON array or plain text.',
          },
          positives_file: {
            type: "string",
            description:
              'Output JSON file for positive notes (default: "positives.json")',
          },
          negatives_file: {
            type: "string",
            description:
              'Output JSON file for negative notes (default: "negatives.json")',
          },
          batch_size: {
            type: "number",
            description: `Notes per LLM call (default: ${DEFAULT_BATCH_SIZE}, max: ${MAX_BATCH_SIZE})`,
          },
          model: {
            type: "string",
            description: `OpenRouter model for classification (default: "${DEFAULT_MODEL}"). Use a cheap/fast model.`,
          },
        },
        required: [],
      },
    },
  },

  handler: async (args, context) => {
    const inputFile =
      (args.input_file as string | undefined) ?? "unique_notes.json";
    const positivesFile =
      (args.positives_file as string | undefined) ?? "positives.json";
    const negativesFile =
      (args.negatives_file as string | undefined) ?? "negatives.json";
    const batchSize = Math.min(
      (args.batch_size as number | undefined) ?? DEFAULT_BATCH_SIZE,
      MAX_BATCH_SIZE,
    );
    const model = (args.model as string | undefined) ?? DEFAULT_MODEL;

    const inputResolved = resolveSafePath(inputFile);
    if (!inputResolved.ok)
      return JSON.stringify({ success: false, error: inputResolved.error });

    const posResolved = resolveSafePath(positivesFile);
    if (!posResolved.ok)
      return JSON.stringify({ success: false, error: posResolved.error });

    const negResolved = resolveSafePath(negativesFile);
    if (!negResolved.ok)
      return JSON.stringify({ success: false, error: negResolved.error });

    // Check input exists
    try {
      const stat = await fs.stat(inputResolved.absolutePath);
      if (stat.isDirectory()) {
        return JSON.stringify({
          success: false,
          error: `${inputFile} is a directory`,
        });
      }
    } catch {
      return JSON.stringify({
        success: false,
        error: `Input file not found: ${inputFile}`,
      });
    }

    // Load all notes
    let allNotes: string[];
    try {
      allNotes = await loadNotes(inputResolved.absolutePath);
    } catch (e) {
      return JSON.stringify({
        success: false,
        error: `Failed to load notes: ${(e as Error).message}`,
      });
    }

    if (allNotes.length === 0) {
      return JSON.stringify({
        success: false,
        error: "No notes found in input file",
      });
    }

    const client = new OpenAI({
      apiKey: env.OPENROUTER_API_KEY,
      baseURL: OPENROUTER_BASE_URL,
      defaultHeaders: {
        "HTTP-Referer": "http://localhost:3001",
        "X-Title": "raven-agent",
      },
    });

    await context.log("operator_notes_classifier_start", {
      inputFile,
      totalNotes: allNotes.length,
      batchSize,
      model,
    });

    const positives: string[] = [];
    const negatives: string[] = [];
    let unknownCount = 0;
    let batchesProcessed = 0;
    let errors = 0;

    // Process in batches
    for (let i = 0; i < allNotes.length; i += batchSize) {
      if (context.signal.aborted) break;

      const batch = allNotes.slice(i, i + batchSize);
      const batchIndex = Math.floor(i / batchSize);

      let classified: ClassifiedNote[];
      try {
        classified = await classifyBatch(batch, model, client);
      } catch (e) {
        errors++;
        await context.log("operator_notes_classifier_batch_error", {
          batchIndex,
          error: (e as Error).message,
        });
        continue;
      }

      for (const c of classified) {
        if (c.label === "positive") positives.push(c.text);
        else if (c.label === "negative") negatives.push(c.text);
        else unknownCount++;
      }

      batchesProcessed++;

      await context.log("operator_notes_classifier_batch_done", {
        batchIndex,
        batchSize: batch.length,
        positives: classified.filter((c) => c.label === "positive").length,
        negatives: classified.filter((c) => c.label === "negative").length,
        unknowns: classified.filter((c) => c.label === "unknown").length,
        totalPositivesSoFar: positives.length,
        totalNegativesSoFar: negatives.length,
      });
    }

    // Write output files
    await fs.writeFile(
      posResolved.absolutePath,
      JSON.stringify(positives, null, 2),
      "utf8",
    );
    await fs.writeFile(
      negResolved.absolutePath,
      JSON.stringify(negatives, null, 2),
      "utf8",
    );

    const aborted = context.signal.aborted;

    await context.log("operator_notes_classifier_complete", {
      totalNotes: allNotes.length,
      positiveCount: positives.length,
      negativeCount: negatives.length,
      unknownCount,
      batchesProcessed,
      errors,
      aborted,
    });

    return JSON.stringify({
      success: true,
      summary: {
        totalNotes: allNotes.length,
        positiveCount: positives.length,
        negativeCount: negatives.length,
        unknownCount,
        batchesProcessed,
        batchErrors: errors,
        aborted,
      },
      outputs: {
        positives: positivesFile,
        negatives: negativesFile,
      },
      hint: aborted
        ? "Processing was aborted before completion."
        : `Done. ${positives.length} positive → ${positivesFile}, ${negatives.length} negative → ${negativesFile}. ${unknownCount} unknown skipped.`,
    });
  },
};

export default operatorNotesClassifierTool;
