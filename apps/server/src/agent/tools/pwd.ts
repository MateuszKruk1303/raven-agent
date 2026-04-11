import type { BuiltinTool } from "./types";
import { getFsRoot } from "./fs-lib";

const pwdTool: BuiltinTool = {
  id: "pwd",
  displayName: "Working Directory",
  description: "Returns the current working directory (FS_ROOT) of the agent's filesystem sandbox",
  category: "filesystem",
  definition: {
    type: "function",
    function: {
      name: "pwd",
      description:
        "Return the agent's current working directory — the root of the sandboxed filesystem (FS_ROOT). " +
        "Call this before using fs_read, fs_search, or fs_write if you are unsure about the base path. " +
        "All relative paths in filesystem tools are resolved against this directory.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  },
  handler: async () => {
    try {
      const root = getFsRoot();
      return JSON.stringify({ success: true, cwd: root });
    } catch (e) {
      return JSON.stringify({ success: false, error: (e as Error).message });
    }
  },
};

export default pwdTool;
