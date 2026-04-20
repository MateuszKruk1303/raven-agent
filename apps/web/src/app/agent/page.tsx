"use client";

import { Badge } from "@raven-agent/ui/components/badge";
import { Button } from "@raven-agent/ui/components/button";
import { Card, CardContent } from "@raven-agent/ui/components/card";
import { Checkbox } from "@raven-agent/ui/components/checkbox";
import { Input } from "@raven-agent/ui/components/input";
import { Label } from "@raven-agent/ui/components/label";
import { Select } from "@raven-agent/ui/components/select";
import { Separator } from "@raven-agent/ui/components/separator";
import { Textarea } from "@raven-agent/ui/components/textarea";
import { env } from "@raven-agent/env/web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";
import { DEFAULT_MODEL, OPENROUTER_MODELS, PROVIDERS, formatPrice } from "@/lib/models";

// Within-tab navigation: full form state (task, tools, etc.)
const SESSION_KEY = "agent_form";
// Cross-session persistence: only model + system prompt preferences
const PREFS_KEY = "agent_prefs";

const statusColors = {
  pending: "secondary",
  running: "warning",
  completed: "success",
  error: "destructive",
  stopped: "secondary",
} as const;

const statusLabels = {
  pending: "Pending",
  running: "Running…",
  completed: "Done",
  error: "Error",
  stopped: "Stopped",
} as const;

type FormValues = {
  systemPromptMode: "select" | "custom" | "file";
  selectedPromptId: string;
  selectedFileSlug: string;
  customPrompt: string;
  task: string;
  model: string;
  customModel: string;
  useCustomModel: boolean;
  maxIterations: number;
  selectedTools: string[];
};

type Prefs = Pick<FormValues, "model" | "customModel" | "useCustomModel" | "customPrompt" | "systemPromptMode" | "selectedPromptId" | "selectedFileSlug">;

function loadSession(): Partial<FormValues> {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function loadPrefs(): Partial<Prefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const DEFAULTS: FormValues = {
  systemPromptMode: "custom",
  selectedPromptId: "",
  selectedFileSlug: "",
  customPrompt:
    "You are a helpful AI assistant. Complete the given task step by step, using available tools when needed.",
  task: "",
  model: DEFAULT_MODEL,
  customModel: "",
  useCustomModel: false,
  maxIterations: 30,
  selectedTools: [],
};

export default function AgentPage() {
  const router = useRouter();
  const queryClient = useQueryClient();

  const { register, control, setValue, getValues, handleSubmit, reset } = useForm<FormValues>({
    defaultValues: DEFAULTS,
  });

  // isRestored prevents save effects from writing DEFAULTS to storage before restore completes
  const [isRestored, setIsRestored] = useState(false);

  // On hydration: load persistent prefs (localStorage) merged with session state (sessionStorage).
  // prefs has lower priority than session — session wins for within-tab navigations.
  useEffect(() => {
    const prefs = loadPrefs();
    const session = loadSession();
    if (Object.keys(prefs).length > 0 || Object.keys(session).length > 0) {
      reset({ ...DEFAULTS, ...prefs, ...session }, { keepDefaultValues: false });
    }
    setIsRestored(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const values = useWatch({ control });

  // Save full form state to sessionStorage for within-tab navigation (task, tools, etc.)
  useEffect(() => {
    if (!isRestored) return;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(values));
    } catch {}
  }, [isRestored, values]);

  // Save model + system prompt to localStorage for cross-session persistence
  useEffect(() => {
    if (!isRestored) return;
    try {
      const prefs: Prefs = {
        model: values.model ?? DEFAULTS.model,
        customModel: values.customModel ?? DEFAULTS.customModel,
        useCustomModel: values.useCustomModel ?? DEFAULTS.useCustomModel,
        customPrompt: values.customPrompt ?? DEFAULTS.customPrompt,
        systemPromptMode: values.systemPromptMode ?? DEFAULTS.systemPromptMode,
        selectedPromptId: values.selectedPromptId ?? DEFAULTS.selectedPromptId,
        selectedFileSlug: values.selectedFileSlug ?? DEFAULTS.selectedFileSlug,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRestored, values.model, values.customModel, values.useCustomModel, values.customPrompt, values.systemPromptMode, values.selectedPromptId, values.selectedFileSlug]);

  const systemPromptMode = values.systemPromptMode ?? "custom";
  const selectedPromptId = values.selectedPromptId ?? "";
  const selectedFileSlug = values.selectedFileSlug ?? "";
  const customPrompt = values.customPrompt ?? DEFAULTS.customPrompt;
  const model = values.model ?? DEFAULT_MODEL;
  const customModel = values.customModel ?? "";
  const useCustomModel = values.useCustomModel ?? false;
  const selectedTools = values.selectedTools ?? [];
  const task = values.task ?? "";
  const maxIterations = values.maxIterations ?? 30;

  const { data: prompts = [] } = useQuery(trpc.systemPrompts.list.queryOptions());
  const { data: tools = [] } = useQuery(trpc.tools.list.queryOptions());
  const { data: sessions = [] } = useQuery(trpc.sessions.list.queryOptions());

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
    enabled: systemPromptMode === "file" && !!selectedFileSlug,
  });

  const seedMutation = useMutation(trpc.tools.seed.mutationOptions());
  useEffect(() => {
    if (tools.length === 0) {
      fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/builtin-tools`)
        .then((r) => r.json())
        .then((builtins) => {
          seedMutation.mutate(builtins);
          queryClient.invalidateQueries(trpc.tools.list.queryOptions());
        })
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createSession = useMutation(trpc.sessions.create.mutationOptions());
  const deleteSession = useMutation(trpc.sessions.delete.mutationOptions());

  const selectedPrompt =
    systemPromptMode === "select" ? prompts.find((p) => p.id === selectedPromptId) : null;
  const effectivePrompt =
    systemPromptMode === "select" && selectedPrompt
      ? selectedPrompt.content
      : systemPromptMode === "file" && selectedFileContent
        ? selectedFileContent
        : customPrompt;
  const effectiveModel = useCustomModel ? customModel.trim() : model;

  const onSubmit = async () => {
    if (!task.trim()) { toast.error("Please enter a task"); return; }
    if (!effectivePrompt.trim()) { toast.error("Please enter a system prompt"); return; }
    if (!effectiveModel) { toast.error("Please select or enter a model"); return; }

    try {
      const session = await createSession.mutateAsync({
        systemPromptId: selectedPrompt?.id,
        systemPromptContent: effectivePrompt,
        task: task.trim(),
        model: effectiveModel,
        maxIterations: Math.max(1, Math.min(500, maxIterations)),
        enabledToolIds: selectedTools,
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

  const toggleTool = (name: string) => {
    const next = selectedTools.includes(name)
      ? selectedTools.filter((t) => t !== name)
      : [...selectedTools, name];
    setValue("selectedTools", next);
  };

  const handleReuseConfig = (s: (typeof sessions)[number]) => {
    const toolIds = JSON.parse(s.enabledToolIds) as string[];

    const isPreset = OPENROUTER_MODELS.some((m) => m.id === s.model);
    setValue("useCustomModel", !isPreset);
    if (isPreset) setValue("model", s.model);
    else setValue("customModel", s.model);

    setValue("systemPromptMode", "custom");
    setValue("customPrompt", s.systemPromptContent);
    setValue("task", s.task);
    setValue("maxIterations", s.maxIterations ?? 30);
    setValue("selectedTools", toolIds);

    toast.success("Config loaded from session");
  };

  return (
    <div className="flex h-full overflow-hidden">
      {/* ── Left: Configuration ── */}
      <div className="flex-1 overflow-y-auto p-4 border-r border-border">
        <div className="max-w-2xl space-y-4">
          <div>
            <h1 className="text-sm font-semibold mb-0.5">New Agent Session</h1>
            <p className="text-xs text-muted-foreground">
              Configure system prompt, model, task and tools, then run the agent.
            </p>
          </div>

          <Separator />

          {/* Model selector */}
          <div className="space-y-2">
            <Label className="text-xs font-medium">Model</Label>

            <div className="flex flex-wrap gap-1 mb-1">
              <button
                onClick={() => setValue("useCustomModel", false)}
                className={`text-[10px] px-2 py-0.5 rounded-none border transition-colors ${
                  !useCustomModel
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                Preset
              </button>
              <button
                onClick={() => setValue("useCustomModel", true)}
                className={`text-[10px] px-2 py-0.5 rounded-none border transition-colors ${
                  useCustomModel
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                Custom ID
              </button>
            </div>

            {useCustomModel ? (
              <div className="space-y-1">
                <Input
                  {...register("customModel")}
                  placeholder="anthropic/claude-sonnet-4-6"
                  className="font-mono"
                />
                <p className="text-[10px] text-muted-foreground">
                  Any{" "}
                  <a
                    href="https://openrouter.ai/models"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:underline"
                  >
                    OpenRouter model ID
                  </a>
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {PROVIDERS.map((provider) => {
                  const providerModels = OPENROUTER_MODELS.filter((m) => m.provider === provider);
                  return (
                    <div key={provider}>
                      <p className="text-[10px] text-muted-foreground uppercase font-medium mb-1">
                        {provider}
                      </p>
                      <div className="grid grid-cols-2 gap-1">
                        {providerModels.map((m) => (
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
                  );
                })}
              </div>
            )}

            {!useCustomModel && (
              <p className="text-[10px] text-muted-foreground font-mono">
                Selected: <span className="text-foreground">{model}</span>
              </p>
            )}
          </div>

          <Separator />

          {/* System Prompt */}
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <Label className="text-xs font-medium">System Prompt</Label>
              <div className="flex gap-1">
                {(["custom", "select", "file"] as const).map((mode) => (
                  <button
                    key={mode}
                    onClick={() => setValue("systemPromptMode", mode)}
                    className={`text-[10px] px-2 py-0.5 rounded-none border transition-colors ${
                      systemPromptMode === mode
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {mode === "custom" ? "Custom" : mode === "select" ? "From library" : "From file"}
                  </button>
                ))}
              </div>
            </div>

            {systemPromptMode === "select" ? (
              <div className="space-y-2">
                <Select {...register("selectedPromptId")}>
                  <option value="">— Select a prompt —</option>
                  {prompts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                {selectedPrompt && (
                  <div className="border border-border bg-muted/30 p-2 text-[10px] font-mono text-muted-foreground whitespace-pre-wrap max-h-28 overflow-y-auto">
                    {selectedPrompt.content}
                  </div>
                )}
                {prompts.length === 0 && (
                  <p className="text-xs text-muted-foreground">
                    No prompts yet.{" "}
                    <a href="/prompts" className="text-primary hover:underline">
                      Add prompts →
                    </a>
                  </p>
                )}
              </div>
            ) : systemPromptMode === "file" ? (
              <div className="space-y-2">
                <Select {...register("selectedFileSlug")}>
                  <option value="">— Select a file —</option>
                  {promptFiles.map((f) => (
                    <option key={f.slug} value={f.slug}>
                      {f.name}.md
                    </option>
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
              </div>
            ) : (
              <Textarea
                {...register("customPrompt")}
                placeholder="You are a helpful AI assistant…"
                className="min-h-[90px] font-mono text-xs"
              />
            )}
          </div>

          {/* Task */}
          <div className="space-y-2">
            <Label className="text-xs font-medium">Task</Label>
            <Textarea
              {...register("task")}
              placeholder="Describe what you want the agent to do…"
              className="min-h-[80px]"
            />
          </div>

          {/* Max iterations */}
          <div className="space-y-2">
            <Label className="text-xs font-medium">
              Max iterations{" "}
              <span className="font-normal text-muted-foreground">
                (per run, resets on continuation)
              </span>
            </Label>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={1}
                max={500}
                {...register("maxIterations", { valueAsNumber: true })}
                className="w-28 font-mono text-xs"
              />
              <span className="text-[10px] text-muted-foreground">1 – 500</span>
            </div>
          </div>

          {/* Tools */}
          <div className="space-y-2">
            <Label className="text-xs font-medium">
              Tools{" "}
              <span className="font-normal text-muted-foreground">
                ({selectedTools.length} selected)
              </span>
            </Label>
            {tools.filter((t) => t.isEnabled).length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No tools available.{" "}
                <a href="/tools" className="text-primary hover:underline">
                  Manage tools →
                </a>
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                {tools
                  .filter((t) => t.isEnabled)
                  .map((tool) => (
                    <label
                      key={tool.id}
                      className="flex items-start gap-2 p-2 border border-border hover:bg-muted/30 cursor-pointer transition-colors"
                    >
                      <Checkbox
                        checked={selectedTools.includes(tool.name)}
                        onCheckedChange={() => toggleTool(tool.name)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">{tool.displayName}</div>
                        <div className="text-[10px] text-muted-foreground line-clamp-2">
                          {tool.description}
                        </div>
                      </div>
                    </label>
                  ))}
              </div>
            )}
          </div>

          <Button
            onClick={onSubmit}
            disabled={createSession.isPending || !task.trim() || !effectiveModel}
            className="w-full"
          >
            {createSession.isPending ? "Starting…" : "Run Agent"}
          </Button>
        </div>
      </div>

      {/* ── Right: Recent sessions ── */}
      <div className="w-80 shrink-0 overflow-y-auto p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-semibold">Recent Sessions</h2>
          <button
            onClick={() => queryClient.invalidateQueries(trpc.sessions.list.queryOptions())}
            className="text-[10px] text-muted-foreground hover:text-foreground"
          >
            Refresh
          </button>
        </div>

        {sessions.length === 0 ? (
          <p className="text-xs text-muted-foreground">No sessions yet.</p>
        ) : (
          <div className="space-y-2">
            {sessions.map((s) => {
              const status = s.status as keyof typeof statusColors;
              return (
                <Card key={s.id} size="sm" className="hover:bg-muted/20 transition-colors">
                  <CardContent className="py-2">
                    <div className="flex items-start justify-between gap-2">
                      <a href={`/agent/${s.id}`} className="flex-1 min-w-0 hover:text-primary">
                        <p className="text-xs font-medium line-clamp-2">{s.task}</p>
                        <p className="text-[10px] text-muted-foreground font-mono mt-0.5">
                          {s.model}
                        </p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">
                          {new Date(s.createdAt).toLocaleString()}
                        </p>
                      </a>
                      <div className="flex items-center gap-1 shrink-0">
                        <Badge variant={statusColors[status] ?? "secondary"}>
                          {statusLabels[status] ?? status}
                        </Badge>
                        <button
                          onClick={() => handleReuseConfig(s)}
                          title="Reuse configuration"
                          className="text-muted-foreground hover:text-primary text-[10px] px-1"
                        >
                          ↺
                        </button>
                        <button
                          onClick={() => {
                            deleteSession.mutate({ id: s.id });
                            queryClient.invalidateQueries(trpc.sessions.list.queryOptions());
                          }}
                          className="text-muted-foreground hover:text-destructive text-[10px] px-1"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
