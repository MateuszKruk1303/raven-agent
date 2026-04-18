/**
 * request_confirmation — pauses the agent and waits for a human decision.
 *
 * When called:
 *  1. Session status is set to "awaiting_confirmation"
 *  2. A "confirmation_requested" log event is emitted (visible in the UI)
 *  3. Agent blocks until POST /agent/confirm/:sessionId is called
 *  4. Returns the human's decision to the agent
 *
 * Times out after 10 minutes and returns a timeout message, allowing the agent
 * to proceed with its best judgment rather than hanging indefinitely.
 */

import { eq } from "drizzle-orm";
import { db } from "@raven-agent/db";
import { agentSessions } from "@raven-agent/db/schema";
import { getOrCreateEmitter } from "../emitter.js";
import type { BuiltinTool } from "./types";

const CONFIRMATION_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

const requestConfirmationTool: BuiltinTool = {
  id: "request_confirmation",
  displayName: "Request Confirmation",
  description:
    "Pause execution and ask the human for approval or additional input before proceeding. " +
    "Use before irreversible actions or when missing critical information.",
  category: "control",
  definition: {
    type: "function",
    function: {
      name: "request_confirmation",
      description:
        "Pause and ask the human for a decision or missing information before proceeding.\n\n" +
        "Use this when:\n" +
        "  • About to take an irreversible or high-risk action\n" +
        "  • Critical information is missing and cannot be inferred\n" +
        "  • Multiple valid approaches exist and user preference matters\n\n" +
        "The session will be paused until the human responds (max 10 min).",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: "Clear question or description of what decision is needed from the human.",
          },
          context: {
            type: "string",
            description: "Optional: brief context explaining why this confirmation is needed.",
          },
        },
        required: ["question"],
      },
    },
  },

  handler: async (args, context) => {
    const question = (args.question as string).trim();
    const ctx = (args.context as string | undefined)?.trim() ?? "";

    // Set session status to awaiting_confirmation
    await db
      .update(agentSessions)
      .set({ status: "awaiting_confirmation" })
      .where(eq(agentSessions.id, context.sessionId));

    await context.log("confirmation_requested", {
      question,
      context: ctx || undefined,
    });

    const emitter = getOrCreateEmitter(context.sessionId);

    // Wait for human response or timeout
    const response = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        emitter.off("confirmation_response", onResponse);
        resolve(
          "[TIMEOUT] No response received within 10 minutes. Proceed with best judgment and note any assumptions made.",
        );
      }, CONFIRMATION_TIMEOUT_MS);

      const onResponse = (data: { approved: boolean; message?: string }) => {
        clearTimeout(timer);
        if (data.approved) {
          resolve(
            `Human approved.${data.message ? ` Additional context: ${data.message}` : " Proceed as planned."}`,
          );
        } else {
          resolve(
            `Human rejected.${data.message ? ` Reason: ${data.message}` : " Do not proceed with this action."}`,
          );
        }
      };

      emitter.once("confirmation_response", onResponse);

      // Handle abort signal (session stopped while waiting)
      context.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          emitter.off("confirmation_response", onResponse);
          resolve("[ABORTED] Session was stopped while awaiting confirmation.");
        },
        { once: true },
      );
    });

    // Restore running status
    await db
      .update(agentSessions)
      .set({ status: "running" })
      .where(eq(agentSessions.id, context.sessionId));

    await context.log("confirmation_received", { response });

    return response;
  },
};

export default requestConfirmationTool;
