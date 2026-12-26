"use client";

import { useState, type KeyboardEvent } from "react";

export interface EditDraft {
  /** What the value was when editing began. */
  from: string;
  text: string;
}

/**
 * What to save when an in-place edit ends, or null for nothing. Someone else can
 * change the value while the editor is open, so an untouched draft is compared
 * with what it started from: comparing it with the current value would write the
 * old text over theirs.
 */
export function editToSave(draft: EditDraft, current: string): string | null {
  if (draft.text === draft.from) return null;
  const text = draft.text.trim();
  return text === current ? null : text;
}

/** An in-place text editor that saves on blur or Ctrl/Cmd+Enter; Escape discards the draft only. */
export function useEditDraft(value: string, onSave: (text: string) => void, { multiline = false }: { multiline?: boolean } = {}) {
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const commit = () => {
    if (!draft) return;
    const text = editToSave(draft, value);
    setDraft(null);
    if (text !== null) onSave(text);
  };
  return {
    editing: draft !== null,
    start: () => setDraft({ from: value, text: value }),
    field: {
      value: draft?.text ?? value,
      onChange: (e: { target: { value: string } }) => {
        const text = e.target.value;
        setDraft((d) => (d ? { ...d, text } : d));
      },
      onBlur: commit,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          // Handled here, so the popup around the editor stays open.
          e.preventDefault();
          setDraft(null);
        } else if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          commit();
        }
      },
    },
  };
}
