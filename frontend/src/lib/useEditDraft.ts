"use client";

import { useContext, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { KeepTextContext, offerUnsavedText } from "./unsavedText";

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

/** A save held back because the value changed elsewhere; `EditConflictNotice` shows it. */
export interface EditConflict {
  /** The value saved now. */
  theirs: string;
  keepMine: () => void;
  useTheirs: () => void;
}

/**
 * An in-place text editor that saves on blur or Ctrl/Cmd+Enter; Escape discards the draft only.
 * When someone else changed the value meanwhile, the save is held and the text
 * stays: only a button in the notice, or the save key again, replaces theirs.
 */
export function useEditDraft(value: string, onSave: (text: string) => void, { multiline = false }: { multiline?: boolean } = {}) {
  const [draft, setDraft] = useState<EditDraft | null>(null);
  /** The newer value the user was last told about, while their save is held. */
  const [held, setHeld] = useState<string | null>(null);
  const close = () => {
    setDraft(null);
    setHeld(null);
  };
  const save = () => {
    const text = draft && editToSave(draft, value);
    close();
    if (text !== null) onSave(text);
  };
  const commit = (again: boolean) => {
    if (!draft) return;
    const changedElsewhere = value !== draft.from && editToSave(draft, value) !== null;
    if (changedElsewhere && !(again && held === value)) setHeld(value);
    else save();
  };
  // Held text stays on offer even if the value goes back to what it was: the
  // field has lost focus by then, so nothing else would save it.
  const conflict: EditConflict | null = draft && held !== null && editToSave(draft, value) !== null
    ? { theirs: value, keepMine: save, useTheirs: close } : null;

  // Closing the popup, leaving the page or losing the record takes the editor with it: offer unsaved text back.
  const unsaved = draft && editToSave(draft, value) !== null ? { text: draft.text, held: conflict !== null } : null;
  const unsavedRef = useRef(unsaved);
  const keep = useContext(KeepTextContext);
  const keepRef = useRef(keep);
  useEffect(() => { unsavedRef.current = unsaved; keepRef.current = keep; });
  useEffect(() => () => {
    if (!unsavedRef.current) return;
    const { text, held: wasHeld } = unsavedRef.current;
    if (keepRef.current?.(text)) return;
    offerUnsavedText(text, wasHeld ? "Your edit wasn't saved, because the text was changed somewhere else." : undefined);
  }, []);

  return {
    editing: draft !== null,
    conflict,
    start: () => setDraft({ from: value, text: value }),
    field: {
      value: draft?.text ?? value,
      onChange: (e: { target: { value: string } }) => {
        const text = e.target.value;
        setDraft((d) => (d ? { ...d, text } : d));
      },
      onBlur: () => commit(false),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          // Handled here, so the popup around the editor stays open.
          e.preventDefault();
          close();
        } else if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          commit(true);
        }
      },
    },
  };
}
