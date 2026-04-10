"use client";

import { Button } from "@raven-agent/ui/components/button";
import { Input } from "@raven-agent/ui/components/input";
import { Label } from "@raven-agent/ui/components/label";
import { Textarea } from "@raven-agent/ui/components/textarea";
import { env } from "@raven-agent/env/web";
import { useEffect, useState } from "react";
import { cn } from "@raven-agent/ui/lib/utils";

const APIKEY = "59e98b9d-d0ad-48c2-8f55-51feb2526833";

type Result = { ok: boolean; text: string } | null;

export default function CentralaPage() {
  const [task, setTask] = useState(() =>
    typeof window !== "undefined" ? (localStorage.getItem("centrala_task") ?? "") : ""
  );
  const [answer, setAnswer] = useState(() =>
    typeof window !== "undefined" ? (localStorage.getItem("centrala_answer") ?? "") : ""
  );
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Result>(null);

  const parsedAnswer = (() => {
    try {
      return answer.trim() ? JSON.parse(answer.trim()) : null;
    } catch {
      return undefined; // undefined = invalid JSON
    }
  })();

  const isJsonInvalid = answer.trim() !== "" && parsedAnswer === undefined;

  const previewPayload =
    task.trim() && parsedAnswer !== null && parsedAnswer !== undefined
      ? JSON.stringify({ apikey: APIKEY, task: task.trim(), answer: parsedAnswer }, null, 2)
      : null;

  const canSubmit = task.trim() && parsedAnswer !== null && parsedAnswer !== undefined && !pending;

  async function submit() {
    if (!canSubmit) return;

    setPending(true);
    setResult(null);

    try {
      const res = await fetch(`${env.NEXT_PUBLIC_SERVER_URL}/centrala/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apikey: APIKEY, task: task.trim(), answer: parsedAnswer }),
      });
      const text = await res.text();
      let display: string;
      try {
        display = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        display = text;
      }
      setResult({ ok: res.ok, text: display });
    } catch (e) {
      setResult({ ok: false, text: `Network error: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task, answer, pending]);

  return (
    <div className="p-4 max-w-2xl">
      <div className="mb-4">
        <h1 className="text-sm font-semibold">Centrala / Zgłaszanie Zadań</h1>
        <p className="text-xs text-muted-foreground">
          Wyślij odpowiedź do hub.ag3nts.org. Skrót: Cmd+Enter.
        </p>
      </div>

      <div className="space-y-4">
        {/* API Key */}
        <div className="space-y-1">
          <Label className="text-xs font-medium">API Key</Label>
          <div className="font-mono text-[11px] text-muted-foreground border border-border bg-muted/30 px-3 py-2 break-all">
            {APIKEY}
          </div>
        </div>

        {/* Task */}
        <div className="space-y-1">
          <Label className="text-xs font-medium">Task</Label>
          <Input
            value={task}
            onChange={(e) => { setTask(e.target.value); localStorage.setItem("centrala_task", e.target.value); }}
            placeholder="np. proxy, photos, …"
            className="font-mono"
          />
        </div>

        {/* Answer */}
        <div className="space-y-1">
          <Label className="text-xs font-medium">Answer (JSON)</Label>
          <Textarea
            value={answer}
            onChange={(e) => { setAnswer(e.target.value); localStorage.setItem("centrala_answer", e.target.value); }}
            placeholder='{"url": "...", "sessionID": "..."}'
            className="min-h-[140px] font-mono text-xs"
          />
          {isJsonInvalid && (
            <p className="text-[11px] text-destructive">Niepoprawny JSON</p>
          )}
        </div>

        {/* Payload preview */}
        {previewPayload && (
          <div className="border border-border bg-muted/20 p-3">
            <p className="text-[10px] font-semibold uppercase text-muted-foreground mb-1.5">
              Podgląd payloadu
            </p>
            <pre className="text-[11px] font-mono text-muted-foreground whitespace-pre-wrap">
              {previewPayload}
            </pre>
          </div>
        )}

        <Button onClick={submit} disabled={!canSubmit} className="w-full">
          {pending ? "Wysyłanie…" : "Wyślij"}
        </Button>

        {/* Result */}
        {result && (
          <div
            className={cn(
              "border p-3 text-xs font-mono whitespace-pre-wrap break-words",
              result.ok
                ? "border-green-600/40 bg-green-950/20 text-green-300"
                : "border-destructive/40 bg-destructive/10 text-destructive",
            )}
          >
            {result.text}
          </div>
        )}
      </div>
    </div>
  );
}
