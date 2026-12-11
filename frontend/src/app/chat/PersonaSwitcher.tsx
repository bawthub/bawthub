"use client";

import React, { useCallback, useEffect, useState } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { toolsApi, type Persona } from "@/app/tools/api";
import QuickSystemPromptEditor, { type PromptEditTarget } from "./QuickSystemPromptEditor";

interface PersonaSwitcherProps {
  selectedBot: string;
  botName: string;
  isAgentBot: boolean;
  onClose: () => void;
  /** Called after any change that affects the bot (switch) so callers can
   *  refresh the cached bots list / active-persona badge. */
  onChanged: () => void;
  /** Called after a successful switch: the backend appends a persona marker
   *  to the open chat, so the caller reloads the tail to show its divider. */
  onSwitched?: () => void;
}

export default function PersonaSwitcher({
  selectedBot,
  botName,
  isAgentBot,
  onClose,
  onChanged,
  onSwitched,
}: PersonaSwitcherProps) {
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [switchingTo, setSwitchingTo] = useState<number | "base" | null>(null);
  const [editorTarget, setEditorTarget] = useState<PromptEditTarget | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  // Agent bots resume a cached SDK session — a persona switch only takes effect
  // after the session resets. Surface a one-tap reset once the user switches.
  const [pendingReset, setPendingReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [profile, list] = await Promise.all([
        toolsApi.getBotProfile(selectedBot),
        toolsApi.listPersonas(),
      ]);
      setActiveId(profile.prompt_override_id ?? null);
      setPersonas(list.personas || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load personas");
    } finally {
      setLoading(false);
    }
  }, [selectedBot]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => { void load(); });
    return () => cancelAnimationFrame(frame);
  }, [load]);

  const switchTo = useCallback(
    async (value: number | null) => {
      const key = value ?? "base";
      if (switchingTo !== null) return;
      const prev = activeId;
      setSwitchingTo(key);
      setError(null);
      setActiveId(value); // optimistic
      try {
        await toolsApi.patchBotProfile(selectedBot, { prompt_override_id: value });
        onChanged();
        onSwitched?.();
        if (isAgentBot) setPendingReset(true);
      } catch (err) {
        setActiveId(prev); // rollback
        setError(err instanceof Error ? err.message : "Failed to switch persona");
      } finally {
        setSwitchingTo(null);
      }
    },
    [activeId, switchingTo, selectedBot, isAgentBot, onChanged, onSwitched],
  );

  const resetSession = useCallback(async () => {
    setResetting(true);
    setError(null);
    try {
      const response = await fetch("/api/chat/proxy/v1/chat/session/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bot_id: selectedBot }),
      });
      if (!response.ok) throw new Error((await response.text().catch(() => "")) || "Reset failed");
      setPendingReset(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset session");
    } finally {
      setResetting(false);
    }
  }, [selectedBot]);

  const deletePersona = useCallback(
    async (id: number) => {
      setDeletingId(id);
      setError(null);
      try {
        await toolsApi.deletePersona(id);
        // If the deleted persona was active for this bot, fall back to base.
        if (activeId === id) {
          await toolsApi.patchBotProfile(selectedBot, { prompt_override_id: null });
          setActiveId(null);
          onChanged();
        }
        setConfirmDeleteId(null);
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to delete persona");
      } finally {
        setDeletingId(null);
      }
    },
    [activeId, selectedBot, onChanged, load],
  );

  const rowBase =
    "group flex items-center gap-3 rounded-xl border px-3 py-2.5 transition text-left";
  const activeRing = "border-[var(--focus-border)] bg-[var(--focus-ring)]/10";
  const idleRing = "border-[var(--border-default)] hover:bg-[var(--surface-2)]";

  return (
    <>
      <PopupShell label="Switch persona" onClose={onClose} presentation="sheet"
        overlayClassName="bg-black/60 backdrop-blur-sm" panelClassName="!border-[var(--border-default)] !bg-[var(--surface-solid)]">
          <div className="flex items-start justify-between gap-4 border-b border-[var(--border-default)] px-5 py-4">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-reading font-semibold text-[var(--text-primary)]">
                <Users className="h-4 w-4" /> Personas
              </h2>
              <p className="mt-1 text-body text-[var(--text-secondary)]">
                Switch the live system prompt for <span className="font-medium text-white">{botName || selectedBot}</span>.
                Personas are shared across bots.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition hover:bg-[var(--surface-2)] hover:text-white"
              aria-label="Close"
              title="Close (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-5 py-4">
            {error && (
              <div className="rounded-xl border border-red-400/35 bg-red-500/10 px-3 py-2 text-body text-red-200">
                {error}
              </div>
            )}

            {pendingReset && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-500/12 px-3 py-2 text-body text-amber-100">
                <span>Agent session must reset for the new persona to apply.</span>
                <button
                  type="button"
                  onClick={() => void resetSession()}
                  disabled={resetting}
                  className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/40 px-2.5 py-1 text-caption font-medium transition hover:bg-amber-500/20 disabled:opacity-50"
                >
                  {resetting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                  Reset now
                </button>
              </div>
            )}

            {loading ? (
              <div className="flex items-center justify-center py-10 text-body text-[var(--text-secondary)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading personas…
              </div>
            ) : (
              <>
                {/* Default (base prompt) row */}
                <div className={`${rowBase} ${activeId == null ? activeRing : idleRing}`}>
                  <button
                    type="button"
                    onClick={() => void switchTo(null)}
                    disabled={switchingTo !== null}
                    className="flex min-w-0 flex-1 items-center gap-3 disabled:cursor-not-allowed"
                  >
                    <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] text-[var(--text-secondary)]">
                      <User className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium text-white">Default</span>
                      <span className="block truncate text-caption text-[var(--text-tertiary)]">The bot&apos;s base system prompt</span>
                    </span>
                    {switchingTo === "base" ? (
                      <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin text-[var(--text-tertiary)]" />
                    ) : activeId == null ? (
                      <Check className="h-4 w-4 flex-shrink-0 text-emerald-400" />
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorTarget({ kind: "base" })}
                    className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-[var(--text-tertiary)] opacity-0 transition hover:bg-[var(--surface-2)] hover:text-white group-hover:opacity-100"
                    aria-label="Edit base prompt"
                    title="Edit base prompt"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Persona rows */}
                {personas.map((persona) => {
                  const isActive = activeId === persona.id;
                  const isConfirming = confirmDeleteId === persona.id;
                  return (
                    <div key={persona.id} className={`${rowBase} ${isActive ? activeRing : idleRing}`}>
                      <button
                        type="button"
                        onClick={() => void switchTo(persona.id)}
                        disabled={switchingTo !== null}
                        className="flex min-w-0 flex-1 items-center gap-3 disabled:cursor-not-allowed"
                      >
                        <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500/30 to-purple-500/30 text-white/90">
                          <Users className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body font-medium text-white">{persona.title}</span>
                          <span className="block truncate text-caption text-[var(--text-tertiary)]">
                            {(persona.body || "").slice(0, 80) || "empty"}
                          </span>
                        </span>
                        {switchingTo === persona.id ? (
                          <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin text-[var(--text-tertiary)]" />
                        ) : isActive ? (
                          <Check className="h-4 w-4 flex-shrink-0 text-emerald-400" />
                        ) : null}
                      </button>

                      {isConfirming ? (
                        <div className="flex flex-shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void deletePersona(persona.id)}
                            disabled={deletingId === persona.id}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-400/40 px-2 py-1 text-caption text-red-200 transition hover:bg-red-500/15 disabled:opacity-50"
                          >
                            {deletingId === persona.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="inline-flex h-7 items-center rounded-lg px-2 text-caption text-[var(--text-tertiary)] hover:text-white"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setEditorTarget({ kind: "persona", personaId: persona.id })}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-tertiary)] opacity-0 transition hover:bg-[var(--surface-2)] hover:text-white group-hover:opacity-100"
                            aria-label={`Edit ${persona.title}`}
                            title="Edit persona"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(persona.id)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-tertiary)] opacity-0 transition hover:bg-red-500/15 hover:text-red-300 group-hover:opacity-100"
                            aria-label={`Delete ${persona.title}`}
                            title="Delete persona"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {personas.length === 0 && (
                  <p className="px-1 py-2 text-body text-[var(--text-tertiary)]">
                    No personas yet. Create one to switch this bot&apos;s voice on the fly.
                  </p>
                )}
              </>
            )}
          </div>

          <div className="border-t border-[var(--border-default)] px-5 py-4">
            <button
              type="button"
              onClick={() => setEditorTarget({ kind: "create-persona" })}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-br from-blue-500 to-purple-500 px-4 py-2 text-body font-medium text-white transition hover:opacity-95"
            >
              <Plus className="h-4 w-4" /> New persona
            </button>
          </div>
      </PopupShell>

      {editorTarget && (
        <QuickSystemPromptEditor
          selectedBot={selectedBot}
          botName={botName}
          isAgentBot={isAgentBot}
          target={editorTarget}
          onClose={() => setEditorTarget(null)}
          onSaved={() => {
            setEditorTarget(null);
            void load();
            onChanged();
          }}
        />
      )}
    </>
  );
}
