import type { BuiltinTool } from "./types";

const calculatorTool: BuiltinTool = {
  id: "calculator",
  displayName: "Calculator",
  description: "Evaluate mathematical expressions",
  category: "utility",
  definition: {
    type: "function",
    function: {
      name: "calculator",
      description: "Evaluate a mathematical expression and return the result",
      parameters: {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description: "Mathematical expression to evaluate (e.g. '2 + 2 * 3')",
          },
        },
        required: ["expression"],
      },
    },
  },
  handler: async (args) => {
    const expr = args.expression as string;
    try {
      const sanitized = expr.replace(/[^0-9+\-*/().%, ]/g, "");
      if (!sanitized) throw new Error("Invalid expression");
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const result = Function(`"use strict"; return (${sanitized})`)();
      return `${expr} = ${result}`;
    } catch {
      return `Error evaluating: ${expr}`;
    }
  },
};

export default calculatorTool;
