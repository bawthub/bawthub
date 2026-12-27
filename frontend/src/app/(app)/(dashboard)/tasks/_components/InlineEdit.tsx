"use client";

import { useRef, useEffect, type ReactNode, type ClipboardEventHandler } from "react";
import { createPortal } from "react-dom";
import { Pencil } from "lucide-react";
import { Textarea } from "@/lib/ui";
import { EditConflictNotice } from "@/lib/EditConflictNotice";
import { useEditDraft } from "@/lib/useEditDraft";

export default function InlineEdit({
  value,
  placeholder,
  onSave,
  multiline,
  className,
  renderDisplay,
  onPaste,
  noticeSlot,
}: {
  value: string;
  placeholder: string;
  onSave: (val: string) => void;
  multiline?: boolean;
  className?: string;
  renderDisplay?: (val: string) => ReactNode;
  onPaste?: ClipboardEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  /** Where the held-save notice goes when the editor itself is too narrow for it. */
  noticeSlot?: HTMLElement | null;
}) {
  const { editing, start, field, conflict } = useEditDraft(value, onSave, { multiline });
  const ref = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [editing]);

  const enterEdit = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    start();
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

  return (
    <div className="w-full min-w-0 space-y-2">
      {multiline ? (
        <Textarea
          ref={ref as React.RefObject<HTMLTextAreaElement>}
          autoGrow
          minRows={2}
          maxRows={10}
          {...field}
          className={`!rounded-lg !border-blue-400/40 !bg-white/[0.06] !px-2 !py-1 !text-caption`}
          placeholder={placeholder}
          onPaste={onPaste as ClipboardEventHandler<HTMLTextAreaElement> | undefined}
        />
      ) : (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="text"
          {...field}
          className={inputCls}
          placeholder={placeholder}
          onPaste={onPaste as ClipboardEventHandler<HTMLInputElement> | undefined}
        />
      )}
      {noticeSlot ? createPortal(<EditConflictNotice conflict={conflict} />, noticeSlot) : <EditConflictNotice conflict={conflict} />}
    </div>
  );
}
