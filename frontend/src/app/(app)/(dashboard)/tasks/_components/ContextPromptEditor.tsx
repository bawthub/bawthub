"use client";

import { useState, useCallback } from "react";
import { ChevronDown, ChevronRight, Pencil, Save, Loader2, X } from "lucide-react";
import { agentsApi } from "@/app/tasks/api";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { Textarea } from "@/lib/ui";

export default function ContextPromptEditor({
  projectId,
  value,
  onUpdated,
  defaultExpanded = false,
}: {
  projectId: string;
  value: string;
  onUpdated: (newValue: string) => void;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(value);
  const [saving, setSaving] = useState(false);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      await agentsApi.updateProject(projectId, { contextPrompt: editValue });
      onUpdated(editValue);
      setEditing(false);
    } catch (err) {
      // Keep the editor open with the unsaved text so nothing is lost.
      notifyRequestFailure(err, "Couldn't save the project context", { source: "Tasks" });
    } finally {
      setSaving(false);
    }
  }, [projectId, editValue, onUpdated]);

  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex items-center gap-2 text-caption font-medium text-white/60 hover:text-white/80 transition mb-2"
      >
        {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Context Prompt
        {!expanded && value && (
          <span className="text-caption text-white/30 ml-1">
            ({value.length} chars)
          </span>
        )}
      </button>

      {expanded && (
        editing ? (
          <div className="space-y-2">
            <Textarea
              autoGrow
              minRows={6}
              maxRows={20}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              className="!rounded-xl !border-white/15 !bg-white/[0.04] !px-3 !py-2 !text-caption font-mono focus:!border-blue-400/40"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-3 py-1.5 text-caption font-medium text-emerald-300 hover:bg-emerald-500/25 transition disabled:opacity-40"
              >
                {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                Save
              </button>
              <button
                type="button"
                onClick={() => { setEditing(false); setEditValue(value); }}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-3 py-1.5 text-caption text-white/50 hover:text-white hover:bg-white/5"
              >
                <X className="h-3 w-3" /> Cancel
              </button>
            </div>
          </div>
        ) : (
          <div
            role="button"
            tabIndex={0}
            onClick={() => { setEditing(true); setEditValue(value); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { setEditing(true); setEditValue(value); } }}
            className="relative w-full text-left rounded-xl border border-white/8 bg-black/20 px-3 py-2 hover:border-white/20 hover:bg-white/[0.03] transition cursor-text group/ctx"
            title="Click to edit"
          >
            {value ? (
              <CoreMarkdown content={value} className="markdown-body chat-markdown chat-compact text-caption text-white/70 leading-relaxed" />
            ) : (
              <span className="text-caption text-white/30 italic">(empty)</span>
            )}
            <span className="absolute top-2 right-2 opacity-0 group-hover/ctx:opacity-100 inline-flex items-center gap-1 rounded-lg border border-white/15 bg-slate-900/90 px-2 py-1 text-caption text-white/60 transition pointer-events-none">
              <Pencil className="h-3 w-3" /> Edit
            </span>
          </div>
        )
      )}
    </div>
  );
}
