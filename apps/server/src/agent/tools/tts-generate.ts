import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { env } from "@raven-agent/env/server";
import type { BuiltinTool } from "./types";

const CENTRALA_URL = "https://hub.ag3nts.org/verify";

/** Detect a field that looks like base64 audio (long, no spaces, audio magic bytes). */
function pickAudioField(
  parsed: Record<string, unknown>,
): { key: string; value: string } | null {
  const AUDIO_MAGIC = [
    "//Pk",
    "//Pm",
    "//Po",
    "//Pn",
    "BuAA",
    "SUQz",
    "AAAA",
    "UklG",
    "T2dn",
  ];
  for (const [key, val] of Object.entries(parsed)) {
    if (typeof val !== "string" || val.length < 500 || val.includes(" "))
      continue;
    if (AUDIO_MAGIC.some((m) => val.startsWith(m))) return { key, value: val };
    // Fallback: very long base64-only string
    if (val.length > 5000 && /^[A-Za-z0-9+/=]+$/.test(val.slice(0, 100)))
      return { key, value: val };
  }
  return null;
}

/** Save base64 audio to FS_ROOT/attachments/ and return paths. */
async function saveAudio(
  b64: string,
  task: string,
): Promise<{ absPath: string; relPath: string } | null> {
  const fsRoot = process.env.FS_ROOT;
  if (!fsRoot) return null;
  const dir = path.resolve(fsRoot, "attachments");
  const filename = `centrala_${task}_${Date.now()}.mp3`;
  const absPath = path.join(dir, filename);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(absPath, Buffer.from(b64, "base64"));
    return { absPath, relPath: `attachments/${filename}` };
  } catch {
    return null;
  }
}

/**
 * After generating TTS, POST the audio to Centrala and return a clean
 * summary of the response (attachments saved to disk, no raw base64 in output).
 */
async function sendToCentrala(
  base64: string,
  task: string,
  _sessionId: string,
): Promise<string> {
  const payload = {
    apikey: env.CENTRALA_API_KEY,
    task,
    answer: { audio: base64 },
  };

  let res: Response;
  try {
    res = await fetch(CENTRALA_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    return `Network error sending to Centrala: ${err instanceof Error ? err.message : String(err)}`;
  }

  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* raw */
  }

  if (!parsed) return `HTTP ${res.status}\n\n${text.slice(0, 2000)}`;

  const code = (parsed.code as number | undefined) ?? res.status;
  const message = (parsed.message as string | undefined) ?? "(no message)";

  // Transcription included inline — safe
  if (typeof parsed.transcription === "string") {
    const lines = [
      `code: ${code}`,
      `message: ${message}`,
      `transcription: ${parsed.transcription}`,
    ];
    // Also handle audio in msg field alongside transcription
    const audioField = pickAudioField(parsed);
    if (audioField) {
      const saved = await saveAudio(audioField.value, task);
      if (saved)
        lines.push(
          `operator_audio_saved: ${saved.absPath}`,
          `hint: Operator also sent audio. Use audio_transcribe with path="${saved.absPath}" language="pl" to hear what they said.`,
        );
    }
    return lines.join("\n");
  }

  // The phonecall API returns operator audio in the "msg" field (not "attachment").
  // Detect any field containing base64 audio (long string, no spaces, starts with audio magic bytes).
  const audioField = pickAudioField(parsed);
  if (audioField) {
    const fileSizeBytes = Math.ceil(audioField.value.length * 0.75);
    const lines = [
      `code: ${code}`,
      `message: ${message}`,
      `operator_audio: [BINARY — ${(fileSizeBytes / 1024).toFixed(1)} KB, field="${audioField.key}"]`,
    ];
    const saved = await saveAudio(audioField.value, task);
    if (saved) {
      lines.push(`operator_audio_saved: ${saved.absPath}`);
      lines.push(
        `IMPORTANT: Operator responded with audio. You MUST call audio_transcribe with path="${saved.absPath}" and language="pl" BEFORE proceeding to the next step. Do not guess what they said.`,
      );
    } else {
      lines.push(`hint: FS_ROOT not configured — audio not saved.`);
    }
    return lines.join("\n");
  }

  if (code === 0) return `SUCCESS (code 0): ${message}`;

  // Strip any long base64-like values before returning generic response
  const safe = Object.fromEntries(
    Object.entries(parsed).filter(
      ([, v]) => typeof v !== "string" || v.length < 500,
    ),
  );
  const body = JSON.stringify(safe, null, 2);
  return `code: ${code}\nmessage: ${message}\n\n${body.slice(0, 3000)}`;
}

const ttsGenerateTool: BuiltinTool = {
  id: "tts_generate",
  displayName: "TTS Generate",
  description:
    "Convert text to speech (MP3) using OpenAI TTS. " +
    "When send_task is provided, immediately sends the audio to Centrala and returns the response — base64 never enters context.",
  category: "audio",
  definition: {
    type: "function",
    function: {
      name: "tts_generate",
      description:
        "Convert text to spoken audio using OpenAI TTS and optionally send it directly to the Centrala API. " +
        "IMPORTANT: Always set send_task when working on a phonecall task. " +
        "When send_task is set: generates audio, posts it to Centrala (answer={audio:...}), and returns Centrala's response. " +
        "The base64 audio is NEVER returned to context — it goes directly from memory to the API. " +
        "When send_task is omitted: saves MP3 to FS_ROOT/tts/ and returns only the file path.",
      parameters: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "The text to convert to speech.",
          },
          send_task: {
            type: "string",
            description:
              'Centrala task name to send the audio to immediately (e.g. "phonecall"). ' +
              "When set, the tool generates TTS and POSTs it to Centrala in one step, returning Centrala's response. " +
              "Base64 never appears in the conversation context.",
          },
          voice: {
            type: "string",
            enum: ["alloy", "echo", "fable", "onyx", "nova", "shimmer"],
            description: "Voice to use. Default: 'onyx' (deep male).",
          },
          speed: {
            type: "number",
            description: "Speech speed multiplier 0.25–4.0. Default: 1.0.",
          },
        },
        required: ["text"],
      },
    },
  },
  handler: async (args, context) => {
    const text = args.text as string;
    const sendTask = args.send_task as string | undefined;
    const voice = (args.voice as string | undefined) ?? "onyx";
    const speed = (args.speed as number | undefined) ?? 1.0;

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return "Error: OPENAI_API_KEY is not set.";

    let res: Response;
    try {
      res = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "tts-1",
          input: text,
          voice,
          speed,
          response_format: "mp3",
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      return `Network error calling OpenAI TTS: ${err instanceof Error ? err.message : String(err)}`;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return `OpenAI TTS error (${res.status}): ${errText}`;
    }

    const arrayBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    const base64 = buf.toString("base64");

    // Send directly to Centrala — base64 never goes into LLM context
    if (sendTask) {
      const centralaResult = await sendToCentrala(
        base64,
        sendTask,
        context.sessionId,
      );

      // Also save MP3 to disk for reference (optional, non-blocking)
      const fsRoot = process.env.FS_ROOT;
      if (fsRoot) {
        const dir = path.resolve(fsRoot, "tts");
        const mp3Path = path.join(dir, `tts_${Date.now()}.mp3`);
        mkdir(dir, { recursive: true })
          .then(() => writeFile(mp3Path, buf))
          .catch(() => {
            /* non-fatal */
          });
      }

      return [
        `[TTS generated and sent to Centrala task="${sendTask}"]`,
        `spoken_text: ${text}`,
        `--- Centrala response ---`,
        centralaResult,
      ].join("\n");
    }

    // No send_task — just save to disk and return path
    const fsRoot = process.env.FS_ROOT;
    if (!fsRoot) {
      return "Error: FS_ROOT is not configured and send_task was not provided. Set send_task to send audio directly to Centrala.";
    }

    const dir = path.resolve(fsRoot, "tts");
    const ts = Date.now();
    const mp3Path = path.join(dir, `tts_${ts}.mp3`);

    try {
      await mkdir(dir, { recursive: true });
      await writeFile(mp3Path, buf);
    } catch (err) {
      return `Error saving TTS file: ${err instanceof Error ? err.message : String(err)}`;
    }

    return `mp3_path: ${mp3Path}\nhint: To send this audio to Centrala, use send_task parameter instead.`;
  },
};

export default ttsGenerateTool;
