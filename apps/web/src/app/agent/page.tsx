"use client";

import { useState } from "react";
import { SessionForm } from "./components/session-form";
import { SessionList } from "./components/session-list";
import { OPENROUTER_MODELS } from "@/lib/models";

export type ReuseConfig = {
  model: string;
  promptFileSlug: string | null;
  task: string;
  maxIterations: number | null;
};

export default function AgentPage() {
  const [reuseConfig, setReuseConfig] = useState<ReuseConfig | null>(null);

  return (
    <div className="flex h-full overflow-hidden">
      <SessionForm reuseConfig={reuseConfig} onReuseConsumed={() => setReuseConfig(null)} />
      <SessionList onReuseConfig={setReuseConfig} />
    </div>
  );
}
