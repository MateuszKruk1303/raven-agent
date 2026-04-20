"use client";

import { Badge } from "@raven-agent/ui/components/badge";
import { Card, CardContent } from "@raven-agent/ui/components/card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";
import type { ReuseConfig } from "../page";

const statusColors = {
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
                      <p className="text-[10px] text-muted-foreground font-mono mt-0.5">{s.model}</p>
                      <p className="text-[10px] text-muted-foreground mt-0.5">{new Date(s.createdAt).toLocaleString()}</p>
                    </a>
                    <div className="flex items-center gap-1 shrink-0">
                      <Badge variant={statusColors[status] ?? "secondary"}>
                        {statusLabels[status] ?? status}
                      </Badge>
                      <button
                        onClick={() => onReuseConfig(s)}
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
  );
}
