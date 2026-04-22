import type { RegisteredTool, ToolHandler } from "../types.js";
import { getOptionalString } from "../args.js";
import { ensureRelation } from "../../runtime.js";
import {
  normalizeArtifactPath,
  readArtifactContent,
  getLatestArtifactByPath,
  MAX_READ_ARTIFACT_CHARS,
} from "./shared.js";

const handler: ToolHandler = async ({ call, task, rt }) => {
  const artifactId = getOptionalString(call.arguments.artifactId);
  const requestedPath = getOptionalString(call.arguments.path);

  const artifact = artifactId
    ? await rt.artifacts.getById(artifactId)
    : requestedPath
      ? await getLatestArtifactByPath(task.sessionId, normalizeArtifactPath(requestedPath), rt)
      : undefined;

  if (!artifact || artifact.sessionId !== task.sessionId) {
    const all = await rt.artifacts.find(a => a.sessionId === task.sessionId);
    const available = all.map(a => a.path).join(", ") || "none";
    throw new Error(`Artifact not found. Available artifacts: ${available}`);
  }

  const content = await readArtifactContent(rt, artifact.path);

  const truncated = content.length > MAX_READ_ARTIFACT_CHARS;
  const visibleContent = truncated
    ? `${content.slice(0, MAX_READ_ARTIFACT_CHARS)}\n\n[truncated]`
    : content;

  await ensureRelation(rt, task.sessionId, "task", task.id, "uses", "artifact", artifact.id);

  return {
    status: "continue",
    message: `Read artifact ${artifact.path}`,
    output: JSON.stringify({
      artifactId: artifact.id, path: artifact.path, kind: artifact.kind,
      version: artifact.version, truncated, content: visibleContent,
    }),
  };
};

export const readArtifactTool: RegisteredTool = {
  id: "read_artifact",
  displayName: "Read Artifact",
  description: "Read an existing artifact by artifact id or relative path.",
  category: "graph",
  definition: {
    name: "read_artifact",
    description: "Read an existing artifact by artifact id or relative path.",
    parameters: {
      type: "object",
      properties: {
        artifactId: { type: "string", description: "Exact artifact id if you already know it" },
        path: { type: "string", description: "Relative artifact path such as research/typescript-5.md" },
      },
      additionalProperties: false,
    },
  },
  handler,
};
