"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Send, Sparkles, X } from "lucide-react";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useRefineText } from "./useRefineText";
import { loadRefinePrompt } from "./refineText";

export interface RefineButtonProps {
  /** The current text to refine (usually the editor's draft value). */
  text: string;
  /** Explicit instruction, or omit to load the registry default. */
  instruction?: string;
  /** Optional registry loader, invoked on every composer open. Overrides instruction. */
  instructionLoader?: (signal: AbortSignal) => Promise<string>;
  /** Explicit model override; otherwise maintenance_model is used. */
  model?: string;
  /** The bot whose text this is. */
  botId?: string;
  /** Open a composer to edit the instruction before sending. */
  editableInstruction?: boolean;
  onRefined: (refined: string) => void;
  onError?: (message: string) => void;
  onInstructionLoaded?: () => void;
  disabled?: boolean;
  label?: string;
  title?: string;
  className?: string;
}

/** Shared refinement control with a live registry instruction and editable draft. */
export default function RefineButton({
  text,
  instruction,
  instructionLoader,
  model,
  botId,
  editableInstruction = false,
  onRefined,
  onError,
  onInstructionLoaded,
  disabled = false,
  label = "Refine",
  title = "Refine with AI",
  className = "",
}: RefineButtonProps) {
  const { refine, isRefining, error } = useRefineText();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [instructionDraft, setInstructionDraft] = useState(instruction ?? "");
  const editedRef = useRef(false);
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);
  const lookupRef = useRef<AbortController | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      lookupRef.current?.abort();
    };
  }, []);

  const run = useCallback(async (usedInstruction: string | undefined) => {
    if (disabled || isRefining || !text.trim()) return;
    const outcome = await refine({ text, instruction: usedInstruction, model, botId });
    if (!mountedRef.current) return;
    if (outcome.text != null) onRefined(outcome.text);
    else if (outcome.error) onError?.(outcome.error);
  }, [disabled, isRefining, text, model, botId, refine, onRefined, onError]);

  const handleButtonClick = useCallback(async () => {
    if (open) { setOpen(false); return; }
    if (!editableInstruction && !instructionLoader) {
      void run(instruction);
      return;
    }
    if (loadingRef.current) return;
    loadingRef.current = true;
    const controller = new AbortController();
    lookupRef.current = controller;
    setLoading(true);
    setLookupError(null);
    try {
      const liveInstruction = instructionLoader
        ? await instructionLoader(controller.signal)
        : instruction ?? await loadRefinePrompt("refine.default_instruction", controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      if (!liveInstruction.trim()) throw new Error("Refine instruction is unavailable or empty.");
      if (editableInstruction) {
        if (!editedRef.current || !instructionDraft.trim()) {
          setInstructionDraft(liveInstruction);
          editedRef.current = false;
        }
        onInstructionLoaded?.();
        setOpen(true);
      } else {
        void run(liveInstruction);
      }
    } catch (caught) {
      if (controller.signal.aborted || !mountedRef.current) return;
      const message = caught instanceof Error ? caught.message : "Refine instruction is unavailable.";
      setLookupError(message);
      onError?.(message);
    } finally {
      loadingRef.current = false;
      if (lookupRef.current === controller) lookupRef.current = null;
      if (mountedRef.current) setLoading(false);
    }
  }, [open, editableInstruction, instruction, instructionLoader, instructionDraft, run, onInstructionLoaded, onError]);

  const submitComposer = useCallback(() => {
    if (disabled || loading || isRefining || !text.trim() || !instructionDraft.trim()) return;
    setOpen(false);
    void run(instructionDraft.trim());
  }, [disabled, loading, isRefining, text, instructionDraft, run]);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => composerRef.current?.focus());
    const onMouseDown = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.cancelAnimationFrame(id);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [open]);

  useOverlayEscape(editableInstruction && open, () => setOpen(false));

  const isDisabled = disabled || loading || isRefining || !text.trim();
  const displayError = lookupError || error;

  return (
    <div ref={wrapperRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => { void handleButtonClick(); }}
        disabled={isDisabled}
        aria-busy={loading || isRefining}
        aria-expanded={editableInstruction ? open : undefined}
        title={displayError ? `Refine failed: ${displayError}` : title}
        className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-3 py-1 text-caption font-medium text-[var(--text-secondary)] transition hover:bg-[var(--surface-2)] hover:text-white disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
      >
        {loading || isRefining ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          : <Sparkles className={`h-3.5 w-3.5 ${displayError ? "text-red-300" : "text-purple-300"}`} aria-hidden />}
        {label ? <span>{loading ? "Loading…" : isRefining ? "Refining…" : label}</span> : null}
      </button>
      {displayError && !open && (
        <p className="absolute right-0 top-full z-popup mt-1 w-[min(92vw,30rem)] rounded-lg bg-slate-900 p-2 text-caption text-red-200 shadow-lg" role="alert">
          {displayError}
        </p>
      )}

      {editableInstruction && open && (
        <div
          className="absolute right-0 top-full z-popup mt-2 w-[min(92vw,30rem)] rounded-xl border border-white/15 bg-slate-900/95 p-3 text-left shadow-2xl backdrop-blur"
          role="dialog"
          aria-label="Refine instruction"
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault(); submitComposer();
            }
          }}
        >
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-caption font-medium text-white/80">Refine instruction</span>
            <button type="button" onClick={() => setOpen(false)} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-white/50 transition hover:bg-white/10 hover:text-white" aria-label="Close"><X className="h-3.5 w-3.5" /></button>
          </div>
          <textarea
            ref={composerRef}
            value={instructionDraft}
            onChange={(event) => { setInstructionDraft(event.target.value); editedRef.current = true; }}
            spellCheck={false}
            rows={4}
            aria-label="Refine instruction text"
            className="w-full resize-y rounded-lg border border-white/15 bg-slate-950/60 px-3 py-2 text-reading leading-6 text-white/90 placeholder:text-white/25 outline-none focus:border-[var(--focus-border)] focus:ring-2 focus:ring-[var(--focus-ring)]"
            placeholder="Describe how to rewrite the text…"
          />
          {displayError && <p className="mt-1 text-caption text-red-300" role="alert">{displayError}</p>}
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-caption text-white/40">Edits the message sent with your text · ⌘/Ctrl+Enter</span>
            <button type="button" onClick={submitComposer} disabled={isDisabled || !instructionDraft.trim()} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-gradient-to-br from-blue-500 to-purple-500 px-3 text-caption font-medium text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50">
              {isRefining ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Refine
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
