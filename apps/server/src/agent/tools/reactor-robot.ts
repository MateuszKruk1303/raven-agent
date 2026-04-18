import { env } from "@raven-agent/env/server";
import type { BuiltinTool } from "./types";

const REACTOR_URL = "https://hub.ag3nts.org/verify";
const TASK = "reactor";

type ReactorCommand = "start" | "reset" | "left" | "wait" | "right";

const reactorRobotTool: BuiltinTool = {
  id: "reactor_robot",
  displayName: "Reactor Robot",
  description:
    "Controls the reactor transport robot via the Centrala API. " +
    "Sends one command at a time and returns the current board state. " +
    "Use agent_note to record what happened at each position so you can " +
    "build a feedback loop: try → fail → note → adjust → retry.",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "reactor_robot",
      description:
        "Send a single command to the reactor robot and receive the current board state.\n\n" +
        "## Board layout\n" +
        "- 7 columns × 5 rows\n" +
        "- Robot starts at column 1, row 5 (bottom-left)\n" +
        "- Goal: reach column 7, row 5 (bottom-right)\n" +
        "- P = robot position, G = goal, B = reactor block, . = empty\n\n" +
        "## Commands\n" +
        "  start  — begin the session (must be first command)\n" +
        "  right  — move robot one column to the right\n" +
        "  left   — move robot one column to the left\n" +
        "  wait   — stay in place; blocks still move one step\n" +
        "  reset  — restart from beginning (use after being crushed)\n\n" +
        "## Block mechanics\n" +
        "- Each block occupies exactly 2 rows and moves up/down cyclically\n" +
        "- Blocks move one step per command (including wait)\n" +
        "- The API returns block positions AND their current direction (up/down)\n" +
        "- You are crushed if a block overlaps row 5 in your column\n\n" +
        "## Strategy (feedback loop)\n" +
        "1. Send 'start', read the board\n" +
        "2. Before each move, note block positions and directions via agent_note\n" +
        "3. If crushed: note what failed (which column, block state), reset, try different timing\n" +
        "4. Safe to move right only when target column row 5 is clear AND block is moving away\n" +
        "5. Use 'wait' to let a block pass before entering its column\n" +
        "6. Use 'left' to retreat if a block is approaching in the current column",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            enum: ["start", "reset", "left", "wait", "right"],
            description: "Command to send to the robot.",
          },
        },
        required: ["command"],
      },
    },
  },

  handler: async (args, context) => {
    const command = args.command as ReactorCommand;

    const payload = {
      apikey: env.CENTRALA_API_KEY,
      task: TASK,
      answer: { command },
    };

    let res: Response;
    try {
      res = await fetch(REACTOR_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      return `Network error: ${err instanceof Error ? err.message : String(err)}`;
    }

    const text = await res.text();

    await context.log("reactor_robot_command", {
      command,
      httpStatus: res.status,
      responsePreview: text.slice(0, 300),
    });

    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return `HTTP ${res.status} — non-JSON response:\n${text}`;
    }

    if (!parsed) return `Empty response (HTTP ${res.status})`;

    // Format a human-readable summary for the agent
    const lines: string[] = [
      `Command sent: ${command}`,
      `HTTP status: ${res.status}`,
      "",
    ];

    if (typeof parsed.message === "string") {
      lines.push(`Message: ${parsed.message}`);
    }
    if (parsed.code !== undefined) {
      lines.push(`Code: ${parsed.code}`);
    }

    // Board / game state fields
    if (parsed.map) {
      lines.push("", "=== BOARD ===");
      if (typeof parsed.map === "string") {
        lines.push(parsed.map);
      } else {
        lines.push(JSON.stringify(parsed.map, null, 2));
      }
    }

    // Block positions and directions
    if (parsed.blocks) {
      lines.push("", "=== BLOCKS ===");
      lines.push(JSON.stringify(parsed.blocks, null, 2));
    }

    if (parsed.robotPosition) {
      lines.push("", `Robot position: ${JSON.stringify(parsed.robotPosition)}`);
    }

    if (parsed.status) {
      lines.push("", `Game status: ${parsed.status}`);
    }

    // Detect game over / success
    const msg = (parsed.message as string | undefined) ?? "";
    const status = (parsed.status as string | undefined) ?? "";
    const code = parsed.code as number | undefined;

    if (
      status === "win" ||
      msg.toLowerCase().includes("success") ||
      msg.toLowerCase().includes("congratulation") ||
      code === 0
    ) {
      lines.push("", "*** GOAL REACHED — task complete! ***");
    } else if (
      status === "dead" ||
      msg.toLowerCase().includes("crush") ||
      msg.toLowerCase().includes("dead") ||
      msg.toLowerCase().includes("fail")
    ) {
      lines.push(
        "",
        "!!! ROBOT CRUSHED — record what failed with agent_note, then send 'reset' !!!",
      );
    }

    // Always dump the raw response so the agent can extract any field
    lines.push("", "=== RAW RESPONSE ===", JSON.stringify(parsed, null, 2));

    return lines.join("\n");
  },
};

export default reactorRobotTool;
