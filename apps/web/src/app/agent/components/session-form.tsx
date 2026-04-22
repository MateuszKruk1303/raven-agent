"use client";

import { Button } from "@raven-agent/ui/atoms/button";
import { Input } from "@raven-agent/ui/atoms/input";
import { Label } from "@raven-agent/ui/atoms/label";
import { Select } from "@raven-agent/ui/molecules/select";
import { cn } from "@raven-agent/ui/lib/utils";
import { env } from "@raven-agent/env/web";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Play, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";
import { DEFAULT_MODEL, OPENROUTER_MODELS, PROVIDERS, formatPrice } from "@/lib/models";
import type { ReuseConfig } from "../page";

const ALL_TOOLS: { id: string; label: string; category: string }[] = [
  { id: "thinking",         label: "Thinking",         category: "reasoning"   },
  { id: "http_request",     label: "HTTP Request",      category: "network"     },
  { id: "http_batch",       label: "HTTP Batch",        category: "network"     },
  { id: "http_session",     label: "HTTP Session",      category: "network"     },
  { id: "centrala_query",   label: "Centrala Query",    category: "network"     },
  { id: "web_scrape",       label: "Web Scrape",        category: "network"     },
  { id: "firecrawl_scraper",label: "Firecrawl",         category: "network"     },
  { id: "wait",             label: "Wait",              category: "control"     },
  { id: "buddy",            label: "Buddy",             category: "control"     },
  { id: "agent_note",       label: "Agent Note",        category: "memory"      },
  { id: "task_list",        label: "Task List",         category: "planning"    },
  { id: "task_update",      label: "Task Update",       category: "planning"    },
  { id: "image_analyze",    label: "Image Analyze",     category: "vision"      },
  { id: "audio_transcribe", label: "Audio Transcribe",  category: "audio"       },
  { id: "tts_generate",     label: "TTS Generate",      category: "audio"       },
  { id: "fs_read",          label: "FS Read",           category: "filesystem"  },
  { id: "fs_write",         label: "FS Write",          category: "filesystem"  },
  { id: "fs_search",        label: "FS Search",         category: "filesystem"  },
  { id: "fs_grep",          label: "FS Grep",           category: "filesystem"  },
  { id: "fs_manage",        label: "FS Manage",         category: "filesystem"  },
  { id: "log_analyze",      label: "Log Analyze",       category: "filesystem"  },
];

const TOOL_CATEGORIES = [...new Set(ALL_TOOLS.map((t) => t.category))];

const SESSION_KEY = "agent_form";
const PREFS_KEY   = "agent_prefs";

type FormValues = {
  selectedFileSlug: string;
  task: string;
  model: string;
  customModel: string;
  useCustomModel: boolean;
  maxIterations: number;
  enabledTools: string[] | null;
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
  enabledTools: null,
};

interface SessionFormProps {
  reuseConfig: ReuseConfig | null;
  onReuseConsumed: () => void;
}

export function SessionForm({ reuseConfig, onReuseConsumed }: SessionFormProps) {
  const router = useRouter();
  const { register, control, setValue, reset } = useForm<FormValues>({ defaultValues: DEFAULTS });
  const [isRestored, setIsRestored] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  useEffect(() => {
    const prefs   = loadPrefs();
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

  const values        = useWatch({ control });
  const enabledTools  = values.enabledTools ?? null;

  const toggleTool = (id: string) => {
    const current = enabledTools ?? ALL_TOOLS.map((t) => t.id);
    const next    = current.includes(id) ? current.filter((t) => t !== id) : [...current, id];
    setValue("enabledTools", next.length === ALL_TOOLS.length ? null : next);
  };

  const toggleAll = () => setValue("enabledTools", enabledTools === null ? [] : null);

  const isToolEnabled = (id: string) => enabledTools === null || enabledTools.includes(id);
  const allEnabled    = enabledTools === null;
  const enabledCount  = allEnabled ? ALL_TOOLS.length : (enabledTools?.length ?? 0);

  useEffect(() => {
    if (!isRestored) return;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(values)); } catch {}
  }, [isRestored, values]);

  useEffect(() => {
    if (!isRestored) return;
    try {
      const prefs: Prefs = {
        model:          values.model          ?? DEFAULTS.model,
        customModel:    values.customModel    ?? DEFAULTS.customModel,
        useCustomModel: values.useCustomModel ?? DEFAULTS.useCustomModel,
        selectedFileSlug: values.selectedFileSlug ?? DEFAULTS.selectedFileSlug,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRestored, values.model, values.customModel, values.useCustomModel, values.selectedFileSlug]);

  const selectedFileSlug    = values.selectedFileSlug ?? "";
  const model               = values.model            ?? DEFAULT_MODEL;
  const customModel         = values.customModel      ?? "";
  const useCustomModel      = values.useCustomModel   ?? false;
  const task                = values.task             ?? "";
  const maxIterations       = values.maxIterations    ?? 30;
  const effectiveModel      = useCustomModel ? customModel.trim() : model;
  const enabledToolsForSubmit = enabledTools === null
    ? undefined
    : (enabledTools.length === 0 ? null : enabledTools);

  const selectedModelInfo = OPENROUTER_MODELS.find((m) => m.id === model);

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
    if (!task.trim())       { toast.error("Please enter a task");             return; }
    if (!selectedFileSlug)  { toast.error("Please select a prompt file");     return; }
    if (!effectiveModel)    { toast.error("Please select or enter a model");  return; }

    try {
      const session = await createSession.mutateAsync({
        promptFileSlug: selectedFileSlug,
        task:           task.trim(),
        model:          effectiveModel,
        maxIterations:  Math.max(1, Math.min(500, maxIterations)),
        enabledTools:   enabledToolsForSubmit,
      });

      await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/execute`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ sessionId: session.id }),
      });

      toast.success("Agent started!");
      router.push(`/agent/${session.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start agent");
    }
  };

  const canSubmit = !createSession.isPending && task.trim() && effectiveModel && selectedFileSlug;

  return (
    <div className="flex-1 overflow-y-auto border-r border-border">
      <div className="max-w-xl mx-auto px-6 py-8 space-y-8">

        {/* ─── Header ─────────────────────────────────────────── */}
        <div>
          <h1 className="text-base font-semibold tracking-tight">New Session</h1>
          <p className="text-xs text-muted-foreground mt-1">
            Configure prompt, model, and tools — then run.
          </p>
        </div>

        {/* ─── Model ───────────────────────────────────────────── */}
        <Field label="Model">
          {/* Preset / Custom segmented control */}
          <div className="inline-flex rounded-sm border border-border overflow-hidden mb-3">
            {(["Preset", "Custom ID"] as const).map((label, i) => (
              <button
                key={label}
                type="button"
                onClick={() => setValue("useCustomModel", i === 1)}
                className={cn(
                  "px-3.5 py-1.5 text-xs transition-colors",
                  i === 1 && "border-l border-border",
                  useCustomModel === (i === 1)
                    ? "bg-muted text-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted/40",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {useCustomModel ? (
            <div className="space-y-1.5">
              <Input
                {...register("customModel")}
                placeholder="anthropic/claude-sonnet-4-6"
                className="font-mono"
              />
              <p className="text-[11px] text-muted-foreground">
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
            <div>
              {/* Collapsed trigger */}
              <button
                type="button"
                onClick={() => setModelPickerOpen((v) => !v)}
                className={cn(
                  "w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-sm border transition-all text-left",
                  modelPickerOpen
                    ? "border-ring/60 bg-muted/30 rounded-b-none"
                    : "border-input hover:border-ring/40 hover:bg-muted/20",
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-[10px] text-muted-foreground shrink-0 uppercase tracking-wide font-medium">
                    {selectedModelInfo?.provider ?? "—"}
                  </span>
                  <span className="text-xs font-medium truncate text-foreground">
                    {selectedModelInfo?.name ?? model}
                  </span>
                  {selectedModelInfo && (
                    <span className="text-[10px] font-mono text-muted-foreground/60 shrink-0">
                      {selectedModelInfo.contextK >= 1000
                        ? `${selectedModelInfo.contextK / 1000}M`
                        : `${selectedModelInfo.contextK}K`}
                      {" · "}
                      {formatPrice(selectedModelInfo.inputPerM)}/{formatPrice(selectedModelInfo.outputPerM)}
                    </span>
                  )}
                </div>
                {modelPickerOpen
                  ? <ChevronUp className="size-3.5 text-muted-foreground shrink-0" />
                  : <ChevronDown className="size-3.5 text-muted-foreground shrink-0" />
                }
              </button>

              {/* Expanded picker */}
              {modelPickerOpen && (
                <div className="border border-ring/60 border-t-0 rounded-sm rounded-t-none overflow-hidden">
                  {PROVIDERS.map((provider, pi) => (
                    <div key={provider}>
                      {pi > 0 && <div className="h-px bg-border/60" />}
                      <div className="px-3 py-1.5 bg-muted/30">
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                          {provider}
                        </span>
                      </div>
                      <div className="py-1">
                        {OPENROUTER_MODELS.filter((m) => m.provider === provider).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => { setValue("model", m.id); setModelPickerOpen(false); }}
                            className={cn(
                              "w-full flex items-center justify-between gap-3 px-3 py-2 text-xs transition-colors",
                              model === m.id
                                ? "bg-primary/8 text-primary"
                                : "text-foreground hover:bg-muted/50",
                            )}
                          >
                            <span className="font-medium">{m.name}</span>
                            <span className="text-[10px] font-mono text-muted-foreground/60 shrink-0">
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
            </div>
          )}
        </Field>

        {/* ─── System Prompt ───────────────────────────────────── */}
        <Field label="System Prompt" hint="Read fresh from disk on each run.">
          <Select {...register("selectedFileSlug")}>
            <option value="">— select a prompt file —</option>
            {promptFiles.map((f) => (
              <option key={f.slug} value={f.slug}>{f.name}.md</option>
            ))}
          </Select>
          {promptFiles.length === 0 && (
            <p className="text-[11px] text-muted-foreground mt-1.5">
              No prompt files found. Add{" "}
              <code className="font-mono bg-muted px-1 py-0.5 rounded-sm">.md</code>{" "}
              files to <code className="font-mono bg-muted px-1 py-0.5 rounded-sm">prompts/</code>.
            </p>
          )}
          {selectedFileContent && (
            <div className="mt-2 border border-border/60 bg-muted/15 rounded-sm px-3 py-2 text-[11px] font-mono text-muted-foreground/80 whitespace-pre-wrap max-h-28 overflow-y-auto leading-relaxed">
              {selectedFileContent}
            </div>
          )}
        </Field>

        {/* ─── Task ────────────────────────────────────────────── */}
        <Field label="Task">
          <textarea
            {...register("task")}
            placeholder="Describe what you want the agent to do…"
            className="min-h-[100px] w-full rounded-sm border border-input bg-transparent px-3 py-2.5 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:opacity-50 resize-y dark:bg-input/30 transition-colors leading-relaxed"
          />
        </Field>

        {/* ─── Max iterations ──────────────────────────────────── */}
        <Field label="Max iterations" hint="Resets on continuation. Range: 1–500.">
          <div className="flex items-center gap-3">
            <Input
              type="number"
              min={1}
              max={500}
              {...register("maxIterations", { valueAsNumber: true })}
              className="w-24 font-mono"
            />
          </div>
        </Field>

        {/* ─── Tools ───────────────────────────────────────────── */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Label className="text-xs font-semibold text-foreground/80">Tools</Label>
              <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full font-mono">
                {enabledCount}/{ALL_TOOLS.length}
              </span>
            </div>
            <button
              type="button"
              onClick={toggleAll}
              className="text-[11px] text-primary hover:text-primary/80 transition-colors"
            >
              {allEnabled ? "deselect all" : "select all"}
            </button>
          </div>

          <div className="space-y-5">
            {TOOL_CATEGORIES.map((category) => {
              const tools = ALL_TOOLS.filter((t) => t.category === category);
              const categoryEnabled = tools.filter((t) => isToolEnabled(t.id)).length;
              return (
                <div key={category}>
                  <div className="flex items-center gap-2 mb-2.5">
                    <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                      {category}
                    </span>
                    <span className="text-[10px] text-muted-foreground/50 font-mono">
                      {categoryEnabled}/{tools.length}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {tools.map((tool) => {
                      const enabled = isToolEnabled(tool.id);
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          onClick={() => toggleTool(tool.id)}
                          className={cn(
                            "text-[11px] font-mono px-2.5 py-1 rounded-full border transition-all",
                            enabled
                              ? "bg-primary/10 border-primary/30 text-primary hover:bg-primary/15"
                              : "border-border text-muted-foreground hover:border-foreground/25 hover:text-foreground",
                          )}
                        >
                          {tool.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* ─── Submit ──────────────────────────────────────────── */}
        <div className="pt-4 pb-2">
          <Button
            onClick={onSubmit}
            disabled={!canSubmit}
            className="w-full h-10 gap-2 text-sm font-medium"
          >
            {createSession.isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Starting…
              </>
            ) : (
              <>
                <Play className="size-3.5" />
                Run Agent
              </>
            )}
          </Button>
        </div>

      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div>
        <Label className="text-xs font-semibold text-foreground/80">{label}</Label>
        {hint && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{hint}</p>}
      </div>
      {children}
    </div>
  );
}
