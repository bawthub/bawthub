"use client";

import { useState, useCallback, useRef, useMemo } from "react";
import { X, Loader2, ImagePlus } from "lucide-react";
import { agentsApi, type AgentProject } from "@/app/tasks/api";
import { PopupShell, Select, Textarea } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";
import { useImageAttachments } from "@/app/chat/useImageAttachments";
import ImagePreviewStrip from "@/app/chat/ImagePreviewStrip";

export default function TaskCreateDialog({
  projects,
  defaultProjectId,
  onClose,
  onCreated,
}: {
  projects: AgentProject[];
  defaultProjectId?: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [priority, setPriority] = useState<"MEDIUM" | "URGENT" | "HIGH" | "LOW" | "NONE">("MEDIUM");
  type Priority = typeof priority;
  const projectOptions = useMemo<SelectOption[]>(
    () => [{ value: "", label: "None" }, ...projects.map((p) => ({ value: p.id, label: p.name }))],
    [projects],
  );
  const priorityOptions: SelectOption<Priority>[] = [
    { value: "URGENT", label: "Urgent" },
    { value: "HIGH", label: "High" },
    { value: "MEDIUM", label: "Medium" },
    { value: "LOW", label: "Low" },
    { value: "NONE", label: "None" },
  ];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Task-create dialog owns its own attachment slot; not bot-scoped.
  const imageAttach = useImageAttachments("__agents:task-create");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSave = useCallback(async () => {
    if (!title.trim() || saving) return;

    setSaving(true);
    setError(null);

    try {
      let imageUrls: string[] | undefined;
      if (imageAttach.hasImages) {
        const results = await imageAttach.uploadAll({ projectId: projectId || undefined });
        imageUrls = results.map((r) => r.url);
      }

      await agentsApi.createTask({
        title: title.trim(),
        description: description.trim() || undefined,
        imageUrls,
        priority,
        projectId: projectId || undefined,
      });

      imageAttach.clearImages();
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create task");
    } finally {
      setSaving(false);
    }
  }, [title, description, priority, projectId, saving, imageAttach, onCreated, onClose]);

  return (
    <PopupShell onClose={onClose} closeDisabled={saving} label="New Task" zClassName="z-50"
      overlayClassName="bg-black/60 backdrop-blur-sm"
      panelClassName="bg-slate-950/95 sm:rounded-3xl" dataAttribute="task-create">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <h2 className="text-reading font-semibold text-white">New Task</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close new task"
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 text-white/50 hover:text-white hover:bg-white/10 transition disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:max-h-[70vh]">
          {error && (
            <div className="rounded-xl border border-red-400/30 bg-red-400/10 px-3 py-2 text-caption text-red-300">
              {error}
            </div>
          )}

          <div>
            <label className="block text-caption font-medium text-white/60 mb-1.5">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Refactor task dispatch flow"
              className="w-full rounded-xl border border-white/15 bg-white/[0.04] px-3 py-2 text-body text-white placeholder:text-white/30 focus:border-blue-400/40 focus:outline-none"
              autoFocus
            />
          </div>

          <div
            onDragEnter={imageAttach.handleDragEnter}
            onDragLeave={imageAttach.handleDragLeave}
            onDragOver={imageAttach.handleDragOver}
            onDrop={imageAttach.handleDrop}
            className="relative"
          >
            <label className="block text-caption font-medium text-white/60 mb-1.5">Description (optional)</label>
            <Textarea
              autoGrow
              minRows={4}
              maxRows={12}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onPaste={imageAttach.handlePaste}
              placeholder="Add context, constraints, links, or acceptance criteria..."
              className="tools-emphasis-panel !rounded-xl !border-white/15 !bg-white/[0.04] !px-3 !py-2.5 placeholder:!text-white/30 focus:!border-blue-400/40 focus:!ring-1 focus:!ring-blue-400/20"
            />

            {imageAttach.isDragging && (
              <div className="absolute inset-0 rounded-xl border-2 border-dashed border-blue-400/50 bg-blue-400/10 flex items-center justify-center pointer-events-none">
                <p className="text-body text-blue-300 font-medium">Drop images here</p>
              </div>
            )}

            {imageAttach.hasImages && (
              <div className="mt-2 rounded-xl border border-white/10 bg-white/[0.03]">
                <ImagePreviewStrip
                  images={imageAttach.images}
                  onRemove={imageAttach.removeImage}
                  onAddFiles={imageAttach.addFiles}
                />
              </div>
            )}

            <div className="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 text-caption text-white/40 hover:text-white/70 transition"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                Attach image
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/gif,image/webp"
                className="hidden"
                onChange={imageAttach.handleFileSelect}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-caption font-medium text-white/60 mb-1.5">Project</label>
              <Select
                value={projectId}
                onChange={setProjectId}
                options={projectOptions}
              />
            </div>
            <div>
              <label className="block text-caption font-medium text-white/60 mb-1.5">Priority</label>
              <Select<Priority>
                value={priority}
                onChange={setPriority}
                options={priorityOptions}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-xl border border-white/15 px-4 py-2 text-caption font-medium text-white/60 hover:text-white hover:bg-white/5 transition disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!title.trim() || saving}
            className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-4 py-2 text-caption font-semibold text-emerald-300 hover:bg-emerald-500/25 transition disabled:opacity-40"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Create Task
          </button>
        </div>
    </PopupShell>
  );
}
