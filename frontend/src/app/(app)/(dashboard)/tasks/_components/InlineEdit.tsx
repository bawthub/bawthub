"use client";

import { useState, useRef, useEffect, type ReactNode, type ClipboardEventHandler } from "react";
import { Pencil } from "lucide-react";
import { Textarea } from "@/lib/ui";

export default function InlineEdit({
  value,
  placeholder,
  onSave,
  multiline,
  className,
  renderDisplay,
  onPaste,
}: {
  value: string;
  placeholder: string;
  onSave: (val: string) => void;
  multiline?: boolean;
  className?: string;
  renderDisplay?: (val: string) => ReactNode;
  onPaste?: ClipboardEventHandler<HTMLInputElement | HTMLTextAreaElement>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [editing]);

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed !== value) onSave(trimmed);
    setEditing(false);
  };

  const cancel = () => {
    setDraft(value);
    setEditing(false);
  };

  const enterEdit = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    setDraft(value);
    setEditing(true);
  };

  if (!editing) {
    return (
      <div className={`group flex items-start gap-1 text-left w-full min-w-0 ${className ?? ""}`}>
        <div className="min-w-0 flex-1">
          {value ? (
            renderDisplay ? renderDisplay(value) : <span className={`break-words${multiline ? " whitespace-pre-wrap" : ""}`}>{value}</span>
          ) : (
            <span className="text-white/25 italic">{placeholder}</span>
          )}
        </div>
        <button
          type="button"
          onClick={enterEdit}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") enterEdit(e); }}
          className="touch-hit inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-white/40 transition hover:text-white/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
          title="Edit"
          aria-label="Edit"
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
    );
  }

  const inputCls = "w-full rounded-lg border border-blue-400/40 bg-white/[0.06] px-2 py-1 text-caption text-white focus:outline-none";

  if (multiline) {
    return (
      <Textarea
        ref={ref as React.RefObject<HTMLTextAreaElement>}
        autoGrow
        minRows={2}
        maxRows={10}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancel();
          if (e.key === "Enter" && e.metaKey) commit();
        }}
        className={`!rounded-lg !border-blue-400/40 !bg-white/[0.06] !px-2 !py-1 !text-caption`}
        placeholder={placeholder}
        onPaste={onPaste as ClipboardEventHandler<HTMLTextAreaElement> | undefined}
      />
    );
  }

  return (
    <input
      ref={ref as React.RefObject<HTMLInputElement>}
      type="text"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Escape") cancel();
        if (e.key === "Enter") commit();
      }}
      className={inputCls}
      placeholder={placeholder}
      onPaste={onPaste as ClipboardEventHandler<HTMLInputElement> | undefined}
    />
  );
}
