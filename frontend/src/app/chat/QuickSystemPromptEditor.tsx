"use client";

import { requestJson } from "@/lib/apiClient";
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";
import { Check, Loader2, Maximize2, Minimize2, RotateCcw, Save, Users, X } from "lucide-react";
import { toolsApi, type BotProfileDetail } from "@/app/tools/api";
import { loadRefinePrompt, RefineButton } from "@/app/refine";
import { saveBaseSystemPrompt } from "./saveBaseSystemPrompt";
import ToolDiffViewer from "./ToolDiffViewer";
import { Notice } from "@/lib/ui/Notice";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { ADMIN_ONLY_INSTRUCTIONS } from "@/lib/useIsAdmin";

const REFINE_INSTRUCTION_KEY = "chat.system_prompt_refine_instruction";

// Resolve the exact global registry row on each composer open; no source fallback.
const loadSystemPromptRefineInstruction = (signal: AbortSignal) =>
  loadRefinePrompt(REFINE_INSTRUCTION_KEY, signal);

const CHANGED_ELSEWHERE_MESSAGE = "This was changed somewhere else while you were editing, so yours wasn't saved. Your text is still here. Save again to replace theirs.";
const RESET_FAILED_MESSAGE = "Saved, but the session reset failed. Try again.";

/**
 * What this editor targets (TASK-477):
 *  - `auto`           → resolve from the bot's active persona: edit the persona
 *                       if one is active, otherwise the base system_prompt.
 *  - `base`           → the bot's base system_prompt.
 *  - `persona`        → a specific shared persona (by id).
 *  - `create-persona` → a brand-new shared persona.
 */
export type PromptEditTarget =
  | { kind: "auto" }
  | { kind: "base" }
  | { kind: "persona"; personaId: number }
  | { kind: "create-persona" };

/** Extra info handed back to the opener after a successful save. */
export interface PromptSaveResult {
  createdPersonaId?: number;
}

interface QuickSystemPromptEditorProps {
  selectedBot: string;
  botName: string;
  isAgentBot: boolean;
  /** Defaults to `{ kind: "auto" }` so the "System message" tile edits whichever
   *  prompt (base or active persona) is currently live for the bot. */
  target?: PromptEditTarget;
  onClose: () => void;
  onSaved: (result?: PromptSaveResult) => void;
}

type ResolvedMode = "base" | "persona" | "create";

export default function QuickSystemPromptEditor({
  selectedBot,
  botName,
  isAgentBot,
  target = { kind: "auto" },
  onClose,
  onSaved,
}: QuickSystemPromptEditorProps) {
  const titleId = useId();
  const descriptionId = useId();
  const textareaId = useId();
  const nameId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Resolved after load: what we're actually editing.
  const [mode, setMode] = useState<ResolvedMode>(
    target.kind === "create-persona" ? "create" : target.kind === "persona" ? "persona" : "base",
  );
  const [personaId, setPersonaId] = useState<number | null>(
    target.kind === "persona" ? target.personaId : null,
  );
  const [profile, setProfile] = useState<BotProfileDetail | null>(null);

  const [draft, setDraft] = useState("");
  const [personaTitle, setPersonaTitle] = useState("");
  const [original, setOriginal] = useState("");
  const [originalTitle, setOriginalTitle] = useState("");

  const [loading, setLoading] = useState(target.kind !== "create-persona");
  const [error, setError] = useState<string | null>(null);
  const [savingMode, setSavingMode] = useState<"save" | "reset" | null>(null);
  // Set when the prompt saved but the follow-up session reset failed: the save
  // is committed (draft == saved), so offer a reset-only retry and make sure the
  // opener still hears about the save whichever way the editor closes.
  const [resetFailed, setResetFailed] = useState<{ result?: PromptSaveResult } | null>(null);
  const [fullscreen, setFullscreen] = useState(true);
  const [refinedProposal, setRefinedProposal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const dirty = useMemo(() => {
    if (mode === "create") return personaTitle.trim().length > 0 && draft.trim().length > 0;
    if (mode === "persona") return draft !== original || personaTitle.trim() !== originalTitle;
    return draft !== original;
  }, [mode, draft, original, personaTitle, originalTitle]);
  const busy = loading || savingMode !== null;

  // Escape and Back drop a pending refine proposal before they close the editor.
  useOverlayEscape(refinedProposal !== null, () => { if (savingMode === null) setRefinedProposal(null); });

  // Load the thing we're editing. `create-persona` starts empty (no fetch).
  useEffect(() => {
    if (target.kind === "create-persona") return;
    let cancelled = false;

    const loadPersona = async (id: number) => {
      const persona = await toolsApi.getPersona(id);
      if (cancelled) return;
      setMode("persona");
      setPersonaId(persona.id);
      setPersonaTitle(persona.title || "");
      setOriginalTitle(persona.title || "");
      setDraft(persona.body || "");
      setOriginal(persona.body || "");
      setLoading(false);
    };

    const loadBase = (nextProfile: BotProfileDetail) => {
      // Withheld, not blank: never offer an empty box to save over it.
      if (nextProfile.system_prompt === null) throw new Error(ADMIN_ONLY_INSTRUCTIONS);
      setMode("base");
      setProfile(nextProfile);
      setDraft(nextProfile.system_prompt || "");
      setOriginal(nextProfile.system_prompt || "");
      setLoading(false);
    };

    const run = async () => {
      try {
        if (target.kind === "persona") {
          await loadPersona(target.personaId);
          return;
        }
        // auto | base: fetch the profile first.
        const nextProfile = await toolsApi.getBotProfile(selectedBot);
        if (cancelled) return;
        setProfile(nextProfile);
        if (target.kind === "auto" && nextProfile.prompt_override_id) {
          await loadPersona(nextProfile.prompt_override_id);
        } else {
          loadBase(nextProfile);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load prompt");
        setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBot, target.kind, target.kind === "persona" ? target.personaId : null]);

  useEffect(() => {
    if (loading) return;
    const id = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
    return () => window.cancelAnimationFrame(id);
  }, [loading]);

  const resetAgentSession = async () => {
    await requestJson<unknown>("/api/chat/proxy/v1/chat/session/reset", {
      method: "POST",
      body: JSON.stringify({ bot_id: selectedBot }),
    });
  };

  /** The saved text moved on since this editor opened (another window, or a bot): stop once, and let a second save replace it. */
  const changedElsewhere = (stored: string, storedTitle = originalTitle) => {
    if (stored === original && storedTitle === originalTitle) return false;
    setOriginal(stored);
    setOriginalTitle(storedTitle);
    setError(CHANGED_ELSEWHERE_MESSAGE);
    return true;
  };

  const handleSave = async (saveMode: "save" | "reset") => {
    if (!dirty || busy) return;
    setSavingMode(saveMode);
    setError(null);
    setResetFailed(null);
    try {
      let result: PromptSaveResult | undefined;

      if (mode === "base") {
        if (!profile) return;
        if (changedElsewhere((await toolsApi.getBotProfile(selectedBot)).system_prompt || "")) return;
        const updated = await saveBaseSystemPrompt(selectedBot, draft);
        setProfile(updated);
        setOriginal(updated.system_prompt || "");
        setDraft(updated.system_prompt || "");
      } else if (mode === "persona" && personaId != null) {
        const stored = await toolsApi.getPersona(personaId);
        if (changedElsewhere(stored.body || "", stored.title || "")) return;
        const updated = await toolsApi.updatePersona(personaId, { body: draft, title: personaTitle.trim() });
        setOriginal(updated.body || "");
        setDraft(updated.body || "");
        setOriginalTitle(updated.title || "");
        setPersonaTitle(updated.title || "");
      } else if (mode === "create") {
        const created = await toolsApi.createPersona({ title: personaTitle.trim(), body: draft });
        result = { createdPersonaId: created.id };
      }

      if (saveMode === "reset") {
        try {
          await resetAgentSession();
        } catch (resetErr) {
          console.warn("Session reset failed after prompt save", resetErr);
          setError(RESET_FAILED_MESSAGE);
          setResetFailed({ result });
          return;
        }
      }

      onSaved(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSavingMode(null);
    }
  };

  const retryReset = async () => {
    if (!resetFailed || busy) return;
    setSavingMode("reset");
    setError(null);
    try {
      await resetAgentSession();
      setResetFailed(null);
      onSaved(resetFailed.result);
      onClose();
    } catch (err) {
      console.warn("Session reset retry failed", err);
      setError(RESET_FAILED_MESSAGE);
    } finally {
      setSavingMode(null);
    }
  };

  const closeEditor = () => {
    if (resetFailed) onSaved(resetFailed.result);
    onClose();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSave("save");
    }
  };

  const heading =
    mode === "create" ? "New persona" : mode === "persona" ? "Edit persona" : "Edit system message";
  const subtitle =
    mode === "create" ? (
      <>Shared across every bot — create once, switch to it anywhere.</>
    ) : mode === "persona" ? (
      <>
        Persona <span className="font-medium text-white">{originalTitle || personaTitle || "untitled"}</span>
        <span className="text-[var(--text-tertiary)]"> · shared across all bots</span>
      </>
    ) : (
      <>
        Base prompt for <span className="font-medium text-white">{botName || selectedBot}</span>
        <span className="text-[var(--text-tertiary)]"> · {selectedBot}</span>
      </>
    );

  const showTitleInput = mode === "persona" || mode === "create";
  const saveLabel = mode === "create" ? "Create persona" : mode === "persona" ? "Save persona" : "Save";

  // Phones are always full screen; the toggle only changes desktop geometry.
  return (
    <PopupShell
      labelledBy={titleId}
      describedBy={descriptionId}
      onClose={closeEditor}
      closeDisabled={savingMode !== null}
      overlayClassName="bg-black/60 backdrop-blur-sm"
      panelClassName="!bg-[var(--surface-solid)]"
      presentation={fullscreen ? "fullscreen" : "content"}
    >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border-default)] px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 id={titleId} className="text-reading font-semibold text-[var(--text-primary)]">
              {heading}
            </h2>
            <p id={descriptionId} className="mt-1 text-body text-[var(--text-secondary)]">
              {subtitle}
            </p>
          </div>
          <div className="flex flex-shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setFullscreen((prev) => !prev)}
              className="hidden h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition hover:bg-[var(--surface-2)] hover:text-white sm:inline-flex"
              aria-label={fullscreen ? "Exit full screen" : "Enter full screen"}
              aria-pressed={fullscreen}
              title={fullscreen ? "Exit full screen" : "Full screen"}
            >
              {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={closeEditor}
              disabled={busy}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition hover:bg-[var(--surface-2)] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              aria-label="Close editor"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4 sm:px-6">
          {error && (
            <Notice tone="error" className="mb-4">
              {error}
            </Notice>
          )}

          {showTitleInput && (
            <div className="mb-3 space-y-1.5">
              <label htmlFor={nameId} className="text-body font-medium text-[var(--text-primary)]">
                Persona name
              </label>
              <input
                id={nameId}
                type="text"
                value={personaTitle}
                onChange={(event) => setPersonaTitle(event.target.value)}
                disabled={busy}
                spellCheck={true}
                className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-0)] px-3 py-2 text-body text-white placeholder:text-[var(--text-muted)] outline-none transition focus:border-[var(--focus-border)] focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-50"
                placeholder="e.g. Terse Reviewer, Playful, Deep-Research"
              />
              <p className="flex items-center gap-1.5 text-caption text-amber-300/80">
                <Users className="h-3.5 w-3.5 flex-shrink-0" />
                Personas are shared — edits apply to every bot using this persona.
              </p>
            </div>
          )}

          <div className={fullscreen ? "flex min-h-0 flex-1 flex-col gap-2" : "space-y-2"}>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor={textareaId} className="text-body font-medium text-[var(--text-primary)]">
                {refinedProposal !== null ? "Review refinement" : mode === "base" ? "System message" : "Persona prompt"}
              </label>
              <div className="flex items-center gap-2">
                {refinedProposal === null && (
                  <RefineButton
                    text={draft}
                    botId={selectedBot}
                    instructionLoader={loadSystemPromptRefineInstruction}
                    editableInstruction
                    disabled={busy}
                    onRefined={(refined) => {
                      setError(null);
                      setNotice(null);
                      if (refined.trim() === draft.trim()) {
                        setNotice("Refine produced no changes.");
                      } else {
                        setRefinedProposal(refined);
                      }
                    }}
                    onError={(message) => setError(message)}
                    onInstructionLoaded={() => setError((current) =>
                      current?.startsWith(`Refine prompt ${REFINE_INSTRUCTION_KEY} `) ? null : current,
                    )}
                  />
                )}
                <span className="text-caption tabular-nums text-[var(--text-tertiary)]">
                  {refinedProposal !== null
                    ? `${draft.length} → ${refinedProposal.length} chars`
                    : `${draft.length} chars`}
                </span>
              </div>
            </div>

            {notice && refinedProposal === null && (
              <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-body text-[var(--text-secondary)]">
                {notice}
              </div>
            )}

            {loading ? (
              <div className={`flex items-center justify-center rounded-2xl border border-[var(--border-default)] bg-[var(--surface-0)] text-body text-[var(--text-secondary)]${fullscreen ? " min-h-0 flex-1" : " min-h-[18rem]"}`}>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading current prompt…
              </div>
            ) : refinedProposal !== null ? (
              <>
                <div className={fullscreen ? "min-h-0 flex-1 overflow-y-auto" : ""}>
                  <ToolDiffViewer oldValue={draft} newValue={refinedProposal} fullscreen={fullscreen} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(refinedProposal);
                      setRefinedProposal(null);
                    }}
                    disabled={busy}
                    className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-br from-emerald-500 to-teal-500 px-3 py-1.5 text-body font-medium text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" /> Apply refinement
                  </button>
                  <button
                    type="button"
                    onClick={() => setRefinedProposal(null)}
                    disabled={busy}
                    className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-default)] px-3 py-1.5 text-body text-[var(--text-secondary)] transition hover:bg-[var(--surface-2)] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <X className="h-4 w-4" /> Discard
                  </button>
                  <span className="text-caption text-[var(--text-tertiary)]">
                    Original kept until you apply · <span className="text-emerald-300">green = added</span>, <span className="text-rose-300">red = removed</span>
                  </span>
                </div>
              </>
            ) : (
              <textarea
                id={textareaId}
                ref={textareaRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleKeyDown}
                spellCheck={true}
                className={`w-full rounded-2xl border border-[var(--border-default)] bg-[var(--surface-0)] px-4 py-3 font-mono text-body leading-6 text-white placeholder:text-[var(--text-muted)] outline-none transition focus:border-[var(--focus-border)] focus:ring-2 focus:ring-[var(--focus-ring)]${fullscreen ? " min-h-0 flex-1 resize-none" : " min-h-[18rem]"}`}
                placeholder={mode === "base" ? "Write the bot's system message..." : "Write the persona's system prompt..."}
              />
            )}
            {refinedProposal === null && (
              <p className="text-caption text-[var(--text-tertiary)]">
                Press <kbd className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-caption text-white/80">Ctrl</kbd>/<kbd className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-caption text-white/80">Cmd</kbd> + <kbd className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-caption text-white/80">Enter</kbd> to save.
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-[var(--border-default)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <button
            type="button"
            onClick={closeEditor}
            disabled={busy}
            className="inline-flex items-center justify-center rounded-lg border border-[var(--border-default)] px-4 py-2 text-body text-[var(--text-secondary)] transition hover:bg-[var(--surface-2)] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Cancel
          </button>

          <div className="flex flex-col gap-2 sm:flex-row">
            {isAgentBot && mode !== "create" && (
              <button
                type="button"
                onClick={() => void (resetFailed && !dirty ? retryReset() : handleSave("reset"))}
                disabled={resetFailed && !dirty ? busy : !dirty || busy || refinedProposal !== null}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-400/30 bg-amber-500/12 px-4 py-2 text-body text-amber-100 transition hover:bg-amber-500/18 disabled:cursor-not-allowed disabled:opacity-50"
                title="Save, then reset this bot's agent session so the new prompt applies immediately."
              >
                {savingMode === "reset" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                {resetFailed && !dirty ? "Retry session reset" : <>Save &amp; reset session</>}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleSave("save")}
              disabled={!dirty || busy || refinedProposal !== null}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-br from-blue-500 to-purple-500 px-4 py-2 text-body font-medium text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {savingMode === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {saveLabel}
            </button>
          </div>
        </div>
    </PopupShell>
  );
}
