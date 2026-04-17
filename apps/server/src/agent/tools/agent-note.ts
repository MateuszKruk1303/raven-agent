import { eq, and } from "drizzle-orm";
import { db } from "@raven-agent/db";
import { agentNotes, type NoteImportance } from "@raven-agent/db/schema";
import type { BuiltinTool } from "./types";

// ──────────────────────────────────────────────────────────────────────────────
// Importance emoji map for readable output
// ──────────────────────────────────────────────────────────────────────────────

const IMPORTANCE_EMOJI: Record<NoteImportance, string> = {
  critical: "🔴",
  high:     "🟡",
  medium:   "🟢",
  low:      "⚪",
};

// ──────────────────────────────────────────────────────────────────────────────
// Tool
// ──────────────────────────────────────────────────────────────────────────────

const agentNoteTool: BuiltinTool = {
  id: "agent_note",
  displayName: "Agent Note",
  description:
    "Persistent cross-session scratchpad. Write, list, or delete short facts and observations " +
    "grouped by a namespace. Notes survive session restarts — use them to remember discovered " +
    "passwords, config values, what failed, and what to try next.",
  category: "memory",
  definition: {
    type: "function",
    function: {
      name: "agent_note",
      description:
        "Manage persistent notes (cross-session memory) grouped by namespace.\n\n" +
        "Actions:\n" +
        "  • write  — save or update a note; if the key already exists it is overwritten\n" +
        "  • list   — read all notes for a namespace, sorted by importance then time\n" +
        "  • delete — remove a single note by key\n\n" +
        "Use importance levels to prioritise:\n" +
        "  critical 🔴 — must not forget (passwords, codes, confirmed facts)\n" +
        "  high     🟡 — strong leads, confirmed working approaches\n" +
        "  medium   🟢 — useful context, partially explored ideas\n" +
        "  low      ⚪ — weak leads, things to discard if space is needed\n\n" +
        "Good note-keeping habits:\n" +
        "  - Overwrite a note when new information supersedes old (same key).\n" +
        "  - Delete notes about failed paths so they don't pollute future context.\n" +
        "  - Always call list at the start of a new session to recall prior findings.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["write", "list", "delete"],
            description: "Operation to perform.",
          },
          namespace: {
            type: "string",
            description:
              'Topic/task bucket, e.g. "firmware", "recon", "general". ' +
              "All operations are scoped to this namespace.",
          },
          key: {
            type: "string",
            description:
              'Short unique label within the namespace, e.g. "password", "binary_flags", ' +
              '"config_structure", "failed_approach_direct_exec". ' +
              "Required for write and delete.",
          },
          content: {
            type: "string",
            description:
              "The fact or observation to store. Be concise but complete enough to be " +
              "useful without context. Required for write.",
          },
          importance: {
            type: "string",
            enum: ["critical", "high", "medium", "low"],
            description: 'Importance level (default: "medium"). Used for write only.',
          },
        },
        required: ["action", "namespace"],
      },
    },
  },

  handler: async (args, context) => {
    const action = args.action as string;
    const namespace = (args.namespace as string).trim().toLowerCase();
    const key = args.key as string | undefined;
    const content = args.content as string | undefined;
    const importance = ((args.importance as string | undefined) ?? "medium") as NoteImportance;

    // ── write ──────────────────────────────────────────────────────────────────
    if (action === "write") {
      if (!key?.trim()) return "[ERROR] 'key' is required for write.";
      if (!content?.trim()) return "[ERROR] 'content' is required for write.";

      const trimmedKey = key.trim();

      await context.log("agent_note_write", { namespace, key: trimmedKey, importance });

      // Upsert: delete existing + insert, or use onConflictDoUpdate
      await db
        .insert(agentNotes)
        .values({
          id: crypto.randomUUID(),
          namespace,
          key: trimmedKey,
          content: content.trim(),
          importance,
        })
        .onConflictDoUpdate({
          target: [agentNotes.namespace, agentNotes.key],
          set: {
            content: content.trim(),
            importance,
            updatedAt: new Date(),
          },
        });

      return (
        `${IMPORTANCE_EMOJI[importance]} Note saved.\n` +
        `  namespace : ${namespace}\n` +
        `  key       : ${trimmedKey}\n` +
        `  importance: ${importance}\n` +
        `  content   : ${content.trim()}`
      );
    }

    // ── list ───────────────────────────────────────────────────────────────────
    if (action === "list") {
      const notes = await db
        .select()
        .from(agentNotes)
        .where(eq(agentNotes.namespace, namespace))
        .orderBy(agentNotes.updatedAt);

      if (notes.length === 0) {
        return `No notes found for namespace "${namespace}".`;
      }

      // Sort by importance (critical → high → medium → low), then by updatedAt desc
      const order: NoteImportance[] = ["critical", "high", "medium", "low"];
      notes.sort((a, b) => {
        const ai = order.indexOf(a.importance as NoteImportance);
        const bi = order.indexOf(b.importance as NoteImportance);
        if (ai !== bi) return ai - bi;
        return b.updatedAt.getTime() - a.updatedAt.getTime();
      });

      const lines = notes.map((n) => {
        const emoji = IMPORTANCE_EMOJI[n.importance as NoteImportance] ?? "⚪";
        const ts = n.updatedAt.toISOString().slice(0, 16).replace("T", " ");
        return `${emoji} [${n.key}] (${n.importance}, ${ts})\n   ${n.content}`;
      });

      return (
        `## Notes: ${namespace} (${notes.length} total)\n\n` + lines.join("\n\n")
      );
    }

    // ── delete ─────────────────────────────────────────────────────────────────
    if (action === "delete") {
      if (!key?.trim()) return "[ERROR] 'key' is required for delete.";

      const trimmedKey = key.trim();

      const deleted = await db
        .delete(agentNotes)
        .where(and(eq(agentNotes.namespace, namespace), eq(agentNotes.key, trimmedKey)))
        .returning({ id: agentNotes.id });

      await context.log("agent_note_delete", { namespace, key: trimmedKey, found: deleted.length > 0 });

      if (deleted.length === 0) {
        return `Note not found: namespace="${namespace}" key="${trimmedKey}".`;
      }
      return `Deleted note: namespace="${namespace}" key="${trimmedKey}".`;
    }

    return `[ERROR] Unknown action "${action}". Must be one of: write, list, delete.`;
  },
};

export default agentNoteTool;
