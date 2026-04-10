"use client";

import { Badge } from "@raven-agent/ui/components/badge";
import { Card, CardContent } from "@raven-agent/ui/components/card";
import { Switch } from "@raven-agent/ui/components/switch";
import { env } from "@raven-agent/env/web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";

const categoryLabels: Record<string, string> = {
  network: "Network",
  utility: "Utility",
  builtin: "Built-in",
};

export default function ToolsPage() {
  const queryClient = useQueryClient();
  const { data: tools = [], isLoading } = useQuery(trpc.tools.list.queryOptions());

  const seedMutation = useMutation(trpc.tools.seed.mutationOptions());
  const toggleMutation = useMutation(trpc.tools.toggle.mutationOptions());

  // Seed tools from server on first load
  useEffect(() => {
    if (tools.length === 0 && !isLoading) {
      fetch(`${env.NEXT_PUBLIC_SERVER_URL}/agent/builtin-tools`)
        .then((r) => r.json())
        .then((builtins) =>
          seedMutation.mutateAsync(builtins).then(() =>
            queryClient.invalidateQueries(trpc.tools.list.queryOptions()),
          ),
        )
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading]);

  const handleToggle = async (id: string, isEnabled: boolean) => {
    try {
      await toggleMutation.mutateAsync({ id, isEnabled });
      queryClient.invalidateQueries(trpc.tools.list.queryOptions());
    } catch {
      toast.error("Failed to update tool");
    }
  };

  const categories = [...new Set(tools.map((t) => t.category))];

  return (
    <div className="p-4 max-w-3xl">
      <div className="mb-4">
        <h1 className="text-sm font-semibold">Tools</h1>
        <p className="text-xs text-muted-foreground">
          Enable or disable built-in tools. Enabled tools can be selected when starting agent sessions.
        </p>
      </div>

      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : (
        <div className="space-y-4">
          {categories.map((cat) => (
            <div key={cat}>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-[10px] font-semibold uppercase text-muted-foreground">
                  {categoryLabels[cat] ?? cat}
                </span>
                <div className="flex-1 h-px bg-border" />
              </div>
              <div className="space-y-1.5">
                {tools
                  .filter((t) => t.category === cat)
                  .map((tool) => (
                    <Card key={tool.id} size="sm">
                      <CardContent className="py-3">
                        <div className="flex items-center gap-3">
                          <Switch
                            checked={tool.isEnabled}
                            onCheckedChange={(v) => handleToggle(tool.id, v)}
                            disabled={toggleMutation.isPending}
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium">{tool.displayName}</span>
                              <Badge variant="outline" className="font-mono">
                                {tool.name}
                              </Badge>
                            </div>
                            <p className="text-[10px] text-muted-foreground mt-0.5">
                              {tool.description}
                            </p>
                          </div>
                          <Badge variant={tool.isEnabled ? "success" : "secondary"}>
                            {tool.isEnabled ? "Enabled" : "Disabled"}
                          </Badge>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
              </div>
            </div>
          ))}

          {tools.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No tools found. Make sure the server is running.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
