import { UserStopError } from "../errors.js";
import { getOrCreateEmitter } from "../emitter.js";
import type { BuiltinTool } from "./types.js";

const buddyTool: BuiltinTool = {
  id: "buddy",
  displayName: "Buddy — Ask User",
  description:
    "Pause execution and ask the user a question. Use this when you are missing " +
    "critical information that cannot be inferred — e.g. the correct file path, " +
    "missing credentials, or a decision that only the user can make. " +
    "The agent waits until the user responds.",
  category: "utility",
  definition: {
    type: "function",
    function: {
      name: "buddy",
      description:
        "Pause and ask the user a question. Use when you are stuck, missing context, " +
        "or need the user to clarify something before you can continue. " +
        "Returns the user's response as a string.",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description:
              "The question or request to show the user. Be specific — explain what you need and why.",
          },
        },
        required: ["question"],
      },
    },
  },
  handler: async (args, context) => {
    const question = args.question as string;
    const emitter = getOrCreateEmitter(context.sessionId);

    await context.log("buddy_request", { question });

    return new Promise<string>((resolve, reject) => {
      const onResponse = (response: string) => {
        cleanup();
        resolve(response);
      };
      const onStop = () => {
        cleanup();
        reject(new UserStopError());
      };
      const onAbort = () => {
        cleanup();
        reject(new UserStopError());
      };

      const cleanup = () => {
        emitter.off("buddy_response", onResponse);
        emitter.off("stop", onStop);
        context.signal.removeEventListener("abort", onAbort);
      };

      emitter.once("buddy_response", onResponse);
      emitter.once("stop", onStop);
      context.signal.addEventListener("abort", onAbort);
    });
  },
};

export default buddyTool;
