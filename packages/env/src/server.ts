import "dotenv/config";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const env = createEnv({
  server: {
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    CORS_ORIGIN: z.url(),
    OPENROUTER_API_KEY: z.string().min(1),
    CENTRALA_API_KEY: z.string().min(1),
    OPENAI_API_KEY: z.string().optional(),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    // Filesystem tools sandbox root — required when using fs_read/fs_search/fs_write/fs_manage
    FS_ROOT: z.string().optional(),
    // Langfuse observability
    LANGFUSE_SECRET_KEY: z.string().optional(),
    LANGFUSE_PUBLIC_KEY: z.string().optional(),
    LANGFUSE_BASE_URL: z.string().optional(),
    // Set to "true" to attach rule-based eval scores to Langfuse traces after each session.
    // Requires LANGFUSE_SECRET_KEY + LANGFUSE_PUBLIC_KEY. Zero LLM calls, zero extra tokens.
    LANGFUSE_EVALS_ENABLED: z
      .string()
      .optional()
      .transform((v) => v === "true"),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
