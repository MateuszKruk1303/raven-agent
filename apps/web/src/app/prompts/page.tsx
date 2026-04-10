"use client";

import { Button } from "@raven-agent/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@raven-agent/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@raven-agent/ui/components/dialog";
import { Input } from "@raven-agent/ui/components/input";
import { Label } from "@raven-agent/ui/components/label";
import { Textarea } from "@raven-agent/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/utils/trpc";

interface PromptForm {
  name: string;
  description: string;
  content: string;
}

const EMPTY_FORM: PromptForm = { name: "", description: "", content: "" };

const PRESETS = [
  {
    name: "General Assistant",
    description: "A versatile AI assistant",
    content:
      "You are a helpful, precise, and reliable AI assistant. Complete tasks step by step using available tools when needed. Always verify your work and provide clear, concise answers.",
  },
  {
    name: "Web Research Agent",
    description: "Focused on research and data gathering from the web",
    content:
      "You are a web research agent. Your goal is to gather, analyze, and summarize information from the internet. Use web scraping and HTTP tools to collect data. Always cite your sources and provide structured summaries.",
  },
  {
    name: "File Manager",
    description: "Agent specialized in file operations",
    content:
      "You are a file management agent with access to the filesystem. You help users create, read, update, and organize files. Always confirm destructive operations before executing them.",
  },
];

export default function PromptsPage() {
  const queryClient = useQueryClient();
  const { data: prompts = [], isLoading } = useQuery(trpc.systemPrompts.list.queryOptions());

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<PromptForm>(EMPTY_FORM);

  const createMutation = useMutation(trpc.systemPrompts.create.mutationOptions());
  const updateMutation = useMutation(trpc.systemPrompts.update.mutationOptions());
  const deleteMutation = useMutation(trpc.systemPrompts.delete.mutationOptions());

  const invalidate = () =>
    queryClient.invalidateQueries(trpc.systemPrompts.list.queryOptions());

  const openCreate = (preset?: (typeof PRESETS)[number]) => {
    setEditingId(null);
    setForm(preset ? { name: preset.name, description: preset.description, content: preset.content } : EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (p: (typeof prompts)[number]) => {
    setEditingId(p.id);
    setForm({ name: p.name, description: p.description ?? "", content: p.content });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim() || !form.content.trim()) {
      toast.error("Name and content are required");
      return;
    }
    try {
      if (editingId) {
        await updateMutation.mutateAsync({ id: editingId, ...form });
        toast.success("Prompt updated");
      } else {
        await createMutation.mutateAsync(form);
        toast.success("Prompt created");
      }
      setDialogOpen(false);
      invalidate();
    } catch {
      toast.error("Failed to save prompt");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteMutation.mutateAsync({ id });
      toast.success("Prompt deleted");
      invalidate();
    } catch {
      toast.error("Failed to delete prompt");
    }
  };

  return (
    <div className="p-4 max-w-4xl">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-sm font-semibold">System Prompts</h1>
          <p className="text-xs text-muted-foreground">Manage your system prompt library</p>
        </div>
        <Button onClick={() => openCreate()}>+ New Prompt</Button>
      </div>

      {/* Presets */}
      {prompts.length === 0 && !isLoading && (
        <div className="mb-6">
          <p className="text-xs text-muted-foreground mb-3">
            Get started with a preset:
          </p>
          <div className="grid grid-cols-3 gap-2">
            {PRESETS.map((preset) => (
              <button
                key={preset.name}
                onClick={() => openCreate(preset)}
                className="text-left p-3 border border-dashed border-border hover:border-primary hover:bg-primary/5 transition-colors"
              >
                <p className="text-xs font-medium">{preset.name}</p>
                <p className="text-[10px] text-muted-foreground mt-0.5">{preset.description}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : (
        <div className="space-y-2">
          {prompts.map((p) => (
            <Card key={p.id} size="sm">
              <CardContent className="py-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium">{p.name}</p>
                    {p.description && (
                      <p className="text-[10px] text-muted-foreground mt-0.5">
                        {p.description}
                      </p>
                    )}
                    <p className="text-[10px] text-muted-foreground/70 mt-1 line-clamp-2 font-mono">
                      {p.content}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button variant="ghost" size="xs" onClick={() => openEdit(p)}>
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => handleDelete(p.id)}
                      className="text-destructive"
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Prompt" : "New Prompt"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">Name</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="General Assistant"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Description (optional)</Label>
              <Input
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Short description"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">System Prompt</Label>
              <Textarea
                value={form.content}
                onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
                placeholder="You are a helpful AI assistant…"
                className="min-h-[150px] font-mono text-xs"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={createMutation.isPending || updateMutation.isPending}
            >
              {editingId ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
