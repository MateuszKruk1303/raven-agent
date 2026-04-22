"use client";

import { Badge } from "@raven-agent/ui/atoms/badge";
import { Card, CardContent } from "@raven-agent/ui/molecules/card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";
import type { ReuseConfig } from "../page";

const statusVariants = {
  pending:   "secondary",
  running:   "warning",
  completed: "success",
  error:     "destructive",
  stopped:   "secondary",
} as const;

const statusLabels = {
  pending:   "Pending",
  running:   "Running…",
  completed: "Done",
  error:     "Error",
  stopped:   "Stopped",
} as const;

interface SessionListProps {
  onReuseConfig: (session: ReuseConfig) => void;
}

export function SessionList({ onReuseConfig }: SessionListProps) {
  const queryClient = useQueryClient();
  const { data: sessions = [] } = useQuery(trpc.sessions.list.queryOptions());
  const deleteSession = useMutation(trpc.sessions.delete.mutationOptions());

  return (
    <div className="w-80 shrink-0 overflow-y-auto border-l border-border/50 p-4">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-xs font-semibold text-foreground/80">Sessions</h2>
        <button
          onClick={() => queryClient.invalidateQueries(trpc.sessions.list.queryOptions())}
          className="text-[11px] text-muted-foreground hover:text-foreground transition-colors"
        >
          Refresh
        </button>
      </div>

      {sessions.length === 0 ? (
        <p className="text-xs text-muted-foreground py-4 text-center">No sessions yet.</p>
      ) : (
        <div className="space-y-2">
          {sessions.map((s) => {
            const status = s.status as keyof typeof statusVariants;
            return (
              <Card key={s.id} size="sm" className="hover:ring-primary/20 transition-shadow hover:shadow-md">
                <CardContent className="py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <a href={`/agent/${s.id}`} className="flex-1 min-w-0 hover:text-primary transition-colors">
                      <p className="text-xs font-medium line-clamp-2 leading-relaxed">{s.task}</p>
                      <p className="text-[10px] text-muted-foreground font-mono mt-1">{s.model}</p>
                      <p className="text-[10px] text-muted-foreground/60 mt-0.5">{new Date(s.createdAt).toLocaleString()}</p>
                    </a>
                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      <Badge variant={statusVariants[status] ?? "secondary"}>
                        {statusLabels[status] ?? status}
                      </Badge>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => onReuseConfig(s)}
                          title="Reuse configuration"
                          className="text-muted-foreground hover:text-primary text-[11px] px-1 py-0.5 rounded-sm hover:bg-primary/10 transition-colors"
                        >
                          ↺
                        </button>
                        <button
                          onClick={() => {
                            deleteSession.mutate({ id: s.id });
                            queryClient.invalidateQueries(trpc.sessions.list.queryOptions());
                          }}
                          className="text-muted-foreground hover:text-destructive text-[11px] px-1 py-0.5 rounded-sm hover:bg-destructive/10 transition-colors"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
