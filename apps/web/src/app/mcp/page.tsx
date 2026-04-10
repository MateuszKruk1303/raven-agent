"use client";

import { Badge } from "@raven-agent/ui/components/badge";
import { Button } from "@raven-agent/ui/components/button";
import { Card, CardContent } from "@raven-agent/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@raven-agent/ui/components/dialog";
import { Input } from "@raven-agent/ui/components/input";
import { Label } from "@raven-agent/ui/components/label";
import { Select } from "@raven-agent/ui/components/select";
import { Switch } from "@raven-agent/ui/components/switch";
import { Textarea } from "@raven-agent/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";

const SERVER_URL = process.env.NEXT_PUBLIC_SERVER_URL ?? "http://localhost:3000";

interface McpForm {
  name: string;
  description: string;
  type: "sse" | "stdio" | "local";
  url: string;
  command: string;
  port: string;
  fsRoot: string;
}

const EMPTY_FORM: McpForm = {
  name: "",
  description: "",
  type: "sse",
  url: "",
  command: "",
  port: "",
  fsRoot: "",
};

type LiveStatus = Record<string, "running" | "stopped">;

export default function McpPage() {
  const queryClient = useQueryClient();
  const { data: servers = [], isLoading } = useQuery(trpc.mcpServers.list.queryOptions());

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<McpForm>(EMPTY_FORM);
  const [liveStatus, setLiveStatus] = useState<LiveStatus>({});
  const [spawning, setSpawning] = useState<Record<string, boolean>>({});

  const createMutation = useMutation(trpc.mcpServers.create.mutationOptions());
  const updateMutation = useMutation(trpc.mcpServers.update.mutationOptions());
  const deleteMutation = useMutation(trpc.mcpServers.delete.mutationOptions());
  const toggleMutation = useMutation(trpc.mcpServers.toggle.mutationOptions());

  const invalidate = () => queryClient.invalidateQueries(trpc.mcpServers.list.queryOptions());

  // Fetch live status of local servers
  const refreshStatus = useCallback(async (serverList: typeof servers) => {
    const localIds = serverList.filter((s) => s.type === "local").map((s) => s.id);
    if (localIds.length === 0) return;
    try {
      const res = await fetch(`${SERVER_URL}/mcp/live-status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverIds: localIds }),
      });
      if (res.ok) setLiveStatus(await res.json());
    } catch {
      // ignore
    }
  }, []);

  // Poll live status every 5 s
  const serversRef = useRef(servers);
  serversRef.current = servers;
  useEffect(() => {
    const interval = setInterval(() => refreshStatus(serversRef.current), 5000);
    return () => clearInterval(interval);
  }, [refreshStatus]);

  useEffect(() => {
    if (servers.length > 0) refreshStatus(servers);
  }, [servers, refreshStatus]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openCreateFilesMcp = () => {
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      name: "files-mcp",
      description: "Sandboxed filesystem access",
      type: "local",
      command: "files-mcp",
      port: "3030",
    });
    setDialogOpen(true);
  };

  const openEdit = (s: (typeof servers)[number]) => {
    setEditingId(s.id);
    const envVars = (s.envVars ?? {}) as Record<string, string>;
    setForm({
      name: s.name,
      description: s.description ?? "",
      type: (s.type as McpForm["type"]) ?? "sse",
      url: s.url ?? "",
      command: s.command ?? "",
      port: s.port ? String(s.port) : "",
      fsRoot: envVars["FS_ROOT"] ?? "",
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) { toast.error("Name is required"); return; }
    if (form.type === "sse" && !form.url.trim()) { toast.error("URL is required for SSE type"); return; }
    if (form.type === "stdio" && !form.command.trim()) { toast.error("Command is required for stdio type"); return; }
    if (form.type === "local") {
      if (!form.command.trim()) { toast.error("App name is required"); return; }
      if (!form.port || isNaN(parseInt(form.port, 10))) { toast.error("Port is required for local servers"); return; }
      if (!form.fsRoot.trim()) { toast.error("FS Root is required for local servers"); return; }
    }

    const envVars: Record<string, string> = {};
    if (form.type === "local" && form.fsRoot.trim()) envVars["FS_ROOT"] = form.fsRoot.trim();

    const data = {
      name: form.name,
      description: form.description || undefined,
      type: form.type,
      url: form.type === "local"
        ? `http://localhost:${form.port}/mcp`
        : form.url || undefined,
      command: form.command || undefined,
      port: form.port ? parseInt(form.port, 10) : undefined,
      envVars: Object.keys(envVars).length > 0 ? envVars : undefined,
    };

    try {
      if (editingId) {
        await updateMutation.mutateAsync({ id: editingId, ...data });
        toast.success("MCP server updated");
      } else {
        await createMutation.mutateAsync(data);
        toast.success("MCP server added");
      }
      setDialogOpen(false);
      invalidate();
    } catch {
      toast.error("Failed to save server");
    }
  };

  const handleDelete = async (id: string) => {
    if (liveStatus[id] === "running") {
      await fetch(`${SERVER_URL}/mcp/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverId: id }),
      }).catch(() => {});
    }
    try {
      await deleteMutation.mutateAsync({ id });
      toast.success("Server removed");
      invalidate();
    } catch {
      toast.error("Failed to remove server");
    }
  };

  const handleToggle = async (id: string, isEnabled: boolean) => {
    try {
      await toggleMutation.mutateAsync({ id, isEnabled });
      invalidate();
    } catch {
      toast.error("Failed to toggle server");
    }
  };

  const handleSpawn = async (server: (typeof servers)[number]) => {
    if (!server.port) { toast.error("No port configured"); return; }
    if (!server.command) { toast.error("No app name configured"); return; }
    setSpawning((s) => ({ ...s, [server.id]: true }));
    try {
      const envVars = (server.envVars ?? {}) as Record<string, string>;
      const res = await fetch(`${SERVER_URL}/mcp/spawn`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serverId: server.id,
          appName: server.command,
          port: server.port,
          envVars,
        }),
      });
      if (!res.ok) {
        let message = `Server error (${res.status})`;
        try {
          const body = await res.json() as { error?: string };
          message = body.error ?? message;
        } catch {
          message = await res.text().catch(() => message);
        }
        throw new Error(message);
      }
      toast.success(`${server.name} started on port ${server.port}`);
      await refreshStatus(servers);
    } catch (err) {
      toast.error(`Failed to start: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSpawning((s) => ({ ...s, [server.id]: false }));
    }
  };

  const handleStop = async (server: (typeof servers)[number]) => {
    setSpawning((s) => ({ ...s, [server.id]: true }));
    try {
      await fetch(`${SERVER_URL}/mcp/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverId: server.id }),
      });
      toast.success(`${server.name} stopped`);
      setLiveStatus((s) => ({ ...s, [server.id]: "stopped" }));
    } catch {
      toast.error("Failed to stop server");
    } finally {
      setSpawning((s) => ({ ...s, [server.id]: false }));
    }
  };

  return (
    <div className="p-4 max-w-3xl">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-sm font-semibold">MCP Servers</h1>
          <p className="text-xs text-muted-foreground">
            Configure and launch Model Context Protocol servers
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={openCreateFilesMcp}>
            + files-mcp
          </Button>
          <Button onClick={openCreate}>+ Add Server</Button>
        </div>
      </div>

      <div className="mb-4 p-3 border border-border bg-muted/20 text-xs text-muted-foreground">
        <p className="font-medium text-foreground mb-1">Server types</p>
        <ul className="space-y-0.5">
          <li>
            <span className="font-mono text-foreground">sse</span> — connect to a remote HTTP/SSE
            server by URL
          </li>
          <li>
            <span className="font-mono text-foreground">local</span> — spawn an app from{" "}
            <span className="font-mono text-foreground">apps/</span> on a selected port
          </li>
        </ul>
      </div>

      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : servers.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border">
          <p className="text-xs text-muted-foreground mb-2">No MCP servers configured</p>
          <Button variant="outline" size="sm" onClick={openCreate}>
            Add your first server
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {servers.map((s) => {
            const isLocal = s.type === "local";
            const status = isLocal ? (liveStatus[s.id] ?? "stopped") : null;
            const isBusy = spawning[s.id];

            return (
              <Card key={s.id} size="sm">
                <CardContent className="py-3">
                  <div className="flex items-center gap-3">
                    <Switch
                      checked={s.isEnabled}
                      onCheckedChange={(v) => handleToggle(s.id, v)}
                      disabled={toggleMutation.isPending}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-medium">{s.name}</span>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {s.type}
                        </Badge>
                        {isLocal && s.command && (
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {s.command}
                          </Badge>
                        )}
                        {s.isEnabled && <Badge variant="success">Enabled</Badge>}
                        {isLocal && status === "running" && (
                          <Badge variant="success">Running :{s.port}</Badge>
                        )}
                        {isLocal && status === "stopped" && (
                          <Badge variant="outline" className="text-muted-foreground">
                            Stopped
                          </Badge>
                        )}
                      </div>
                      {s.description && (
                        <p className="text-[10px] text-muted-foreground">{s.description}</p>
                      )}
                      <p className="text-[10px] font-mono text-muted-foreground/70 truncate mt-0.5">
                        {s.url ?? "—"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {isLocal && (
                        <>
                          {status === "stopped" ? (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => handleSpawn(s)}
                              disabled={isBusy}
                            >
                              {isBusy ? "Starting…" : "Start"}
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              size="xs"
                              className="text-destructive"
                              onClick={() => handleStop(s)}
                              disabled={isBusy}
                            >
                              {isBusy ? "Stopping…" : "Stop"}
                            </Button>
                          )}
                        </>
                      )}
                      <Button variant="ghost" size="xs" onClick={() => openEdit(s)}>
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-destructive"
                        onClick={() => handleDelete(s.id)}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit MCP Server" : "Add MCP Server"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">Name</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Files MCP"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Description (optional)</Label>
              <Input
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Provides filesystem access"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Type</Label>
              <Select
                value={form.type}
                onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as McpForm["type"] }))}
              >
                <option value="sse">SSE / HTTP (remote server)</option>
                <option value="local">Local (spawn from apps/)</option>
                <option value="stdio">Stdio (local process, direct)</option>
              </Select>
            </div>

            {form.type === "sse" && (
              <div className="space-y-1">
                <Label className="text-xs">Server URL</Label>
                <Input
                  value={form.url}
                  onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                  placeholder="http://localhost:3001/mcp"
                />
              </div>
            )}

            {form.type === "stdio" && (
              <div className="space-y-1">
                <Label className="text-xs">Command</Label>
                <Textarea
                  value={form.command}
                  onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
                  placeholder="bun run /path/to/mcp-server/src/index.ts"
                  className="min-h-[60px] font-mono text-xs"
                />
              </div>
            )}

            {form.type === "local" && (
              <>
                <div className="space-y-1">
                  <Label className="text-xs">App name</Label>
                  <Input
                    value={form.command}
                    onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
                    placeholder="files-mcp"
                    className="font-mono text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Directory name under <span className="font-mono">apps/</span> — must contain{" "}
                    <span className="font-mono">src/http.ts</span>
                  </p>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Port</Label>
                  <Input
                    type="number"
                    value={form.port}
                    onChange={(e) => setForm((f) => ({ ...f, port: e.target.value }))}
                    placeholder="3030"
                    min={1024}
                    max={65535}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">FS Root directory</Label>
                  <Input
                    value={form.fsRoot}
                    onChange={(e) => setForm((f) => ({ ...f, fsRoot: e.target.value }))}
                    placeholder="/Users/you/projects"
                    className="font-mono text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Directory the agent will have sandboxed access to (sets{" "}
                    <span className="font-mono">FS_ROOT</span>)
                  </p>
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={createMutation.isPending || updateMutation.isPending}
            >
              {editingId ? "Update" : "Add"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
