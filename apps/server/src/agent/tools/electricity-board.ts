import type { BuiltinTool } from "./types";

// ──────────────────────────────────────────────────────────────────────────────
// Rotation logic
// 90° clockwise: N→E, E→S, S→W, W→N
// ──────────────────────────────────────────────────────────────────────────────

const ROTATE_MAP: Record<string, string> = { N: "E", E: "S", S: "W", W: "N" };
const EXIT_ORDER = ["N", "S", "E", "W"] as const;

function normalizeExits(exits: string): string {
  return EXIT_ORDER.filter((d) => exits.toUpperCase().includes(d)).join("");
}

function rotateCW(exits: string): string {
  return normalizeExits(
    exits
      .toUpperCase()
      .split("")
      .map((c) => ROTATE_MAP[c] ?? c)
      .join(""),
  );
}

/** Returns 0–3: how many CW 90° rotations turn `current` into `target`. -1 if impossible. */
function rotationsNeeded(current: string, target: string): number {
  let state = normalizeExits(current);
  const tgt = normalizeExits(target);
  for (let i = 0; i < 4; i++) {
    if (state === tgt) return i;
    state = rotateCW(state);
  }
  return -1; // tile shapes differ — can't match by rotation alone
}

// ──────────────────────────────────────────────────────────────────────────────
// Parsing
// Format: "ROWxCOL: EXITS" lines, e.g. "1x1: ES"
// ──────────────────────────────────────────────────────────────────────────────

function parseBoard(text: string): Record<string, string> {
  const board: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/(\d+x\d+):\s*([NSEWnsew]+)/);
    if (m) board[m[1]!] = normalizeExits(m[2]!);
  }
  return board;
}

// ──────────────────────────────────────────────────────────────────────────────
// Tool
// ──────────────────────────────────────────────────────────────────────────────

const TILES = [
  "1x1", "1x2", "1x3",
  "2x1", "2x2", "2x3",
  "3x1", "3x2", "3x3",
] as const;

const electricityBoardTool: BuiltinTool = {
  id: "electricity_board",
  displayName: "Electricity Board Rotation Calculator",
  description:
    "Calculates how many 90° clockwise rotations each tile of a 3×3 wiring puzzle " +
    "needs to go from a CURRENT board state to a TARGET board state. " +
    "Accepts both states as plain text — no vision model required.",
  category: "utility",
  definition: {
    type: "function",
    function: {
      name: "electricity_board",
      description:
        "Given the CURRENT and TARGET states of a 3×3 wiring puzzle, calculates " +
        "the minimum number of 90° clockwise rotations needed for each tile.\n\n" +
        "Tile addressing: ROWxCOL (1x1 = top-left, 3x3 = bottom-right).\n" +
        "Exits: N = top, S = bottom, E = right, W = left.\n" +
        "Only CW 90° rotations are allowed (0–3 per tile).\n" +
        "Rotation mapping: N→E, E→S, S→W, W→N.\n\n" +
        "Input format for each board — one tile per line:\n" +
        "  1x1: ES\n  1x2: NES\n  ...\n  3x3: NE",
      parameters: {
        type: "object",
        properties: {
          current: {
            type: "string",
            description:
              "Current board state. One tile per line, format: `ROWxCOL: EXITS` " +
              "(e.g. `1x1: ES\\n1x2: NES\\n...\\n3x3: NE`).",
          },
          target: {
            type: "string",
            description:
              "Target board state. Same format as `current`.",
          },
        },
        required: ["current", "target"],
      },
    },
  },

  handler: async (args) => {
    const currentBoard = parseBoard(args.current as string);
    const targetBoard = parseBoard(args.target as string);

    const missing = TILES.filter(
      (t) => !currentBoard[t] || !targetBoard[t],
    );
    if (missing.length > 0) {
      return `Error: missing tiles in input: ${missing.join(", ")}`;
    }

    const rows: string[] = [];
    let totalRotations = 0;

    for (const tile of TILES) {
      const cur = currentBoard[tile]!;
      const tgt = targetBoard[tile]!;
      const rotations = rotationsNeeded(cur, tgt);

      if (rotations === -1) {
        rows.push(
          `${tile}: IMPOSSIBLE  current=${cur} → target=${tgt} (different wire shape)`,
        );
      } else {
        totalRotations += rotations;
        const arrow =
          rotations === 0
            ? `${cur} (no rotation)`
            : Array.from({ length: rotations }, (_, i) => {
                let s = cur;
                for (let r = 0; r <= i; r++) s = rotateCW(s);
                return s;
              }).reduce(
                (acc, step, i) =>
                  i === 0 ? `${cur} → ${step}` : `${acc} → ${step}`,
                "",
              );
        rows.push(
          `${tile}: ${String(rotations)}× CW   ${arrow}`,
        );
      }
    }

    return [
      "ROTATION PLAN (CW 90° each):",
      ...rows,
      "",
      `Total rotations: ${totalRotations}`,
    ].join("\n");
  },
};

export default electricityBoardTool;
