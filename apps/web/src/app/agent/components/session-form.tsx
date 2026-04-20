"use client";

import { Button } from "@raven-agent/ui/components/button";
import { Input } from "@raven-agent/ui/components/input";
import { Label } from "@raven-agent/ui/components/label";
import { Select } from "@raven-agent/ui/components/select";
import { Separator } from "@raven-agent/ui/components/separator";
import { env } from "@raven-agent/env/web";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";
import { DEFAULT_MODEL, OPENROUTER_MODELS, PROVIDERS, formatPrice } from "@/lib/models";
import type { ReuseConfig } from "../page";

const SESSION_KEY = "agent_form";
const PREFS_KEY = "agent_prefs";

type FormValues = {
  selectedFileSlug: string;
  task: string;
  model: string;
  customModel: string;
  useCustomModel: boolean;
  maxIterations: number;
};

type Prefs = Pick<FormValues, "model" | "customModel" | "useCustomModel" | "selectedFileSlug">;

function loadSession(): Partial<FormValues> {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "{}"); } catch { return {}; }
}

function loadPrefs(): Partial<Prefs> {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}"); } catch { return {}; }
}

const DEFAULTS: FormValues = {
  selectedFileSlug: "",
  task: "",
  model: DEFAULT_MODEL,
  customModel: "",
  useCustomModel: false,
  maxIterations: 30,
};

interface SessionFormProps {
  reuseConfig: ReuseConfig | null;
  onReuseConsumed: () => void;
}

export function SessionForm({ reuseConfig, onReuseConsumed }: SessionFormProps) {
  const router = useRouter();
  const { register, control, setValue, reset } = useForm<FormValues>({ defaultValues: DEFAULTS });
  const [isRestored, setIsRestored] = useState(false);

  useEffect(() => {
    const prefs = loadPrefs();
    const session = loadSession();
    if (Object.keys(prefs).length > 0 || Object.keys(session).length > 0) {
      reset({ ...DEFAULTS, ...prefs, ...session }, { keepDefaultValues: false });
    }
    setIsRestored(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!reuseConfig || !isRestored) return;
    const isPreset = OPENROUTER_MODELS.some((m) => m.id === reuseConfig.model);
    setValue("useCustomModel", !isPreset);
    if (isPreset) setValue("model", reuseConfig.model);
    else setValue("customModel", reuseConfig.model);
    if (reuseConfig.promptFileSlug) setValue("selectedFileSlug", reuseConfig.promptFileSlug);
    setValue("task", reuseConfig.task);
    setValue("maxIterations", reuseConfig.maxIterations ?? 30);
    toast.success("Config loaded from session");
    onReuseConsumed();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reuseConfig]);

  const values = useWatch({ control });

  useEffect(() => {
    if (!isRestored) return;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(values)); } catch {}
  }, [isRestored, values]);

  useEffect(() => {
    if (!isRestored) return;
    try {
      const prefs: Prefs = {
        model: values.model ?? DEFAULTS.model,
        customModel: values.customModel ?? DEFAULTS.customModel,
        useCustomModel: values.useCustomModel ?? DEFAULTS.useCustomModel,
        selectedFileSlug: values.selectedFileSlug ?? DEFAULTS.selectedFileSlug,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRestored, values.model, values.customModel, values.useCustomModel, values.selectedFileSlug]);

  const selectedFileSlug = values.selectedFileSlug ?? "";
  const model = values.model ?? DEFAULT_MODEL;
  const customModel = values.customModel ?? "";
  const useCustomModel = values.useCustomModel ?? false;
  const task = values.task ?? "";
  const maxIterations = values.maxIterations ?? 30;
  const effectiveModel = useCustomModel ? customModel.trim() : model;

  const { data: promptFiles = [] } = useQuery({
    queryKey: ["prompt-files"],
    queryFn: async () => {
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/prompt-files`);
      return res.json() as Promise<Array<{ name: string; slug: string }>>;
    },
  });

  const { data: selectedFileContent } = useQuery({
    queryKey: ["prompt-file", selectedFileSlug],
    queryFn: async () => {
      if (!selectedFileSlug) return null;
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/prompt-files/${selectedFileSlug}`);
      if (!res.ok) return null;
      const data = await res.json() as { slug: string; content: string };
      return data.content;
    },
    enabled: !!selectedFileSlug,
  });

  const createSession = useMutation(trpc.sessions.create.mutationOptions());

  const onSubmit = async () => {
    if (!task.trim()) { toast.error("Please enter a task"); return; }
    if (!selectedFileSlug) { toast.error("Please select a prompt file"); return; }
    if (!effectiveModel) { toast.error("Please select or enter a model"); return; }

    try {
      const session = await createSession.mutateAsync({
        promptFileSlug: selectedFileSlug,
        task: task.trim(),
        model: effectiveModel,
        maxIterations: Math.max(1, Math.min(500, maxIterations)),
      });

      await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: session.id }),
      });

      toast.success("Agent started!");
      router.push(`/agent/${session.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start agent");
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 border-r border-border">
      <div className="max-w-2xl space-y-4">
        <div>
          <h1 className="text-sm font-semibold mb-0.5">New Agent Session</h1>
          <p className="text-xs text-muted-foreground">
            Configure system prompt file, model, task and tools, then run the agent.
          </p>
        </div>

        <Separator />

        {/* Model selector */}
        <div className="space-y-2">
          <Label className="text-xs font-medium">Model</Label>
          <div className="flex flex-wrap gap-1 mb-1">
            {["Preset", "Custom ID"].map((label, i) => (
              <button
                key={label}
                onClick={() => setValue("useCustomModel", i === 1)}
                className={`text-[10px] px-2 py-0.5 rounded-none border transition-colors ${
                  useCustomModel === (i === 1)
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {useCustomModel ? (
            <div className="space-y-1">
              <Input {...register("customModel")} placeholder="anthropic/claude-sonnet-4-6" className="font-mono" />
              <p className="text-[10px] text-muted-foreground">
                Any{" "}
                <a href="https://openrouter.ai/models" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                  OpenRouter model ID
                </a>
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {PROVIDERS.map((provider) => (
                <div key={provider}>
                  <p className="text-[10px] text-muted-foreground uppercase font-medium mb-1">{provider}</p>
                  <div className="grid grid-cols-2 gap-1">
                    {OPENROUTER_MODELS.filter((m) => m.provider === provider).map((m) => (
                      <button
                        key={m.id}
                        onClick={() => setValue("model", m.id)}
                        className={`text-left px-2.5 py-1.5 border text-xs transition-colors rounded-none ${
                          model === m.id
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border hover:bg-muted/40 text-foreground"
                        }`}
                      >
                        <span className="font-medium block">{m.name}</span>
                        <span className="text-[10px] opacity-55 font-mono">
                          {m.contextK >= 1000 ? `${m.contextK / 1000}M` : `${m.contextK}K`}
                          {" · "}
                          {formatPrice(m.inputPerM)}/{formatPrice(m.outputPerM)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {!useCustomModel && (
            <p className="text-[10px] text-muted-foreground font-mono">
              Selected: <span className="text-foreground">{model}</span>
            </p>
          )}
        </div>

        <Separator />

        {/* System Prompt File */}
        <div className="space-y-2">
          <Label className="text-xs font-medium">System Prompt</Label>
          <Select {...register("selectedFileSlug")}>
            <option value="">— Select a prompt file —</option>
            {promptFiles.map((f) => (
              <option key={f.slug} value={f.slug}>{f.name}.md</option>
            ))}
          </Select>
          {promptFiles.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No prompt files found. Add <code className="font-mono">.md</code> files to the{" "}
              <code className="font-mono">prompts/</code> directory.
            </p>
          )}
          {selectedFileContent && (
            <div className="border border-border bg-muted/30 p-2 text-[10px] font-mono text-muted-foreground whitespace-pre-wrap max-h-28 overflow-y-auto">
              {selectedFileContent}
            </div>
          )}
          <p className="text-[10px] text-muted-foreground">The file is read fresh from disk each time the agent starts.</p>
        </div>

        {/* Task */}
        <div className="space-y-2">
          <Label className="text-xs font-medium">Task</Label>
          <textarea
            {...register("task")}
            placeholder="Describe what you want the agent to do…"
            className="min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>

        {/* Max iterations */}
        <div className="space-y-2">
          <Label className="text-xs font-medium">
            Max iterations{" "}
            <span className="font-normal text-muted-foreground">(per run, resets on continuation)</span>
          </Label>
          <div className="flex items-center gap-2">
            <Input type="number" min={1} max={500} {...register("maxIterations", { valueAsNumber: true })} className="w-28 font-mono text-xs" />
            <span className="text-[10px] text-muted-foreground">1 – 500</span>
          </div>
        </div>

        <Button
          onClick={onSubmit}
          disabled={createSession.isPending || !task.trim() || !effectiveModel || !selectedFileSlug}
          className="w-full"
        >
          {createSession.isPending ? "Starting…" : "Run Agent"}
        </Button>
      </div>
    </div>
  );
}
