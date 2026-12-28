"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { apiError } from "@/lib/apiClient";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  RefreshCw,
  ToggleLeft,
  ToggleRight,
  Trash2,
} from "lucide-react";
import { Notice } from "@/lib/ui/Notice";

import { Select, type SelectOption } from "@/lib/ui";
import { busyClick } from "@/lib/pressFeedback";
import { GESTURE_NAMES, gestureFor } from "./avatar/creature/gestureRules";
import { usePoseAnimations } from "./avatar/pose/poseAnimations";
import { useAvatarStore } from "./useAvatarStore";

export interface AnimationTrigger {
  id: number;
  name: string;
  description: string | null;
  enabled: boolean;
  sort_order: number;
}

// Native bawthub route (TASK-213). Replaced the previous proxy to llm-bawt's
// /api/chat/proxy/v1/avatar/animations. Data lives in bawthub's Prisma DB now.
const API_BASE = "/api/avatar/animation-triggers";

const PLAYS_NOTHING = "Plays nothing on VRM avatars";

/** What a trigger's name plays on a VRM avatar, by the player's own rules. */
export function whatItPlays(name: string, savedNames: string[]): string {
  if (savedNames.includes(name)) return "Plays your saved animation on VRM avatars";
  const gesture = gestureFor(name);
  return gesture ? `Plays ${GESTURE_NAMES[gesture]} on VRM avatars` : PLAYS_NOTHING;
}

/** The names that play something, without the ones other triggers have. A
 *  trigger's own name stays on offer even when nothing plays it any more. */
export function triggerNameOptions(clipNames: string[], savedNames: string[], taken: string[], current?: string): SelectOption[] {
  const gestures = Object.values(GESTURE_NAMES);
  const known = [...new Set([...gestures, ...savedNames, ...clipNames])];
  const options = known.filter((name) => name === current || !taken.includes(name)).map((name) => ({
    value: name, label: name,
    description: gestures.includes(name) && !clipNames.includes(name) ? "Built-in gesture, VRM avatars only" : whatItPlays(name, savedNames),
  }));
  if (!current || known.includes(current)) return options;
  return [{ value: current, label: current, description: `Not an installed animation. ${whatItPlays(current, savedNames)}` }, ...options];
}

export default function AnimationTriggersAdmin() {
  const [triggers, setTriggers] = useState<AnimationTrigger[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const { animationClips, animationsLoaded, fetchAnimations } = useAvatarStore();
  useEffect(() => { void fetchAnimations(); }, [fetchAnimations]);
  const clipNames = animationClips.map((clip) => clip.name);
  const savedNames = usePoseAnimations(true).map((anim) => anim.name);
  const taken = triggers.map((trigger) => trigger.name);
  const saveTimers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  // Edited fields not sent yet. Only these are saved, so a window with an old copy can't undo another's edit.
  const pending = useRef<Map<number, Partial<AnimationTrigger>>>(new Map());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(API_BASE);
      if (!r.ok) throw new Error(String(r.status));
      const data: AnimationTrigger[] = await r.json();
      setTriggers(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  // Kick off the initial fetch via a queueMicrotask callback — state-setting
  // happens off the synchronous effect body, satisfying react-hooks/set-state-in-effect.
  useEffect(() => {
    queueMicrotask(() => { void load(); });
  }, [load]);

  const scheduleSave = useCallback((trigger: AnimationTrigger, patch: Partial<AnimationTrigger>) => {
    pending.current.set(trigger.id, { ...pending.current.get(trigger.id), ...patch });
    const existing = saveTimers.current.get(trigger.id);
    if (existing) clearTimeout(existing);
    const t = setTimeout(async () => {
      const { name, ...rest } = pending.current.get(trigger.id) ?? {};
      pending.current.delete(trigger.id);
      // A name being retyped is blank for a moment; the server keeps the old one.
      const changes = name?.trim() ? { ...rest, name } : rest;
      if (Object.keys(changes).length === 0) return;
      setSaving(prev => new Set(prev).add(trigger.id));
      try {
        const r = await fetch(`${API_BASE}/${trigger.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(changes),
        });
        if (!r.ok) throw await apiError(r, "Save failed");
      } catch (e) {
        // Surface the failure (e.g. 409 duplicate name) and put the row back
        // to what the server actually has, instead of keeping an unsaved edit.
        setError(`${trigger.name}: ${e instanceof Error ? e.message : "Save failed"}`);
        try {
          const lr = await fetch(API_BASE);
          if (lr.ok) {
            const rows: AnimationTrigger[] = await lr.json();
            const serverRow = rows.find(row => row.id === trigger.id);
            if (serverRow) setTriggers(prev => prev.map(row => (row.id === trigger.id ? serverRow : row)));
          }
        } catch {
          // keep the error banner; a manual refresh will resync
        }
      } finally {
        setSaving(prev => { const s = new Set(prev); s.delete(trigger.id); return s; });
      }
    }, 500);
    saveTimers.current.set(trigger.id, t);
  }, []);

  const update = useCallback((id: number, patch: Partial<AnimationTrigger>) => {
    const current = triggers.find(t => t.id === id);
    if (!current) return;
    setTriggers(prev => prev.map(t => (t.id === id ? { ...t, ...patch } : t)));
    scheduleSave({ ...current, ...patch }, patch);
  }, [scheduleSave, triggers]);

  const toggleExpand = (id: number) => {
    setExpanded(prev => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });
  };

  const createTrigger = useCallback(async () => {
    const name = newName;
    if (!name) return;
    setCreating(true);
    try {
      const r = await fetch(API_BASE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, enabled: true, sort_order: 0 }),
      });
      if (!r.ok) throw await apiError(r);
      const row: AnimationTrigger = await r.json();
      setTriggers(prev => [...prev, row]);
      setExpanded(prev => new Set(prev).add(row.id));
      setNewName("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create");
    } finally {
      setCreating(false);
    }
  }, [newName]);

  const deleteTrigger = useCallback(async (id: number) => {
    if (!(await confirmAction({ title: "Delete this animation?", confirmLabel: "Delete animation" }))) return;
    try {
      const r = await fetch(`${API_BASE}/${id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(String(r.status));
      setTriggers(prev => prev.filter(t => t.id !== id));
      setExpanded(prev => { const s = new Set(prev); s.delete(id); return s; });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete");
    }
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8 gap-2 text-white/30">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span className="text-caption">Loading animations...</span>
      </div>
    );
  }

  if (error && triggers.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-6">
        <div className="flex items-center gap-2 text-red-400/80 text-caption">
          <AlertCircle className="w-4 h-4" />
          <span>{error === "503" || error === "404" ? "Backend unavailable" : `Error: ${error}`}</span>
        </div>
        <button
          onClick={(event) => busyClick(event, () => load())}
          className="text-caption text-white/40 hover:text-white/70 flex items-center gap-1 transition-colors"
        >
          <RefreshCw className="w-3 h-3" /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      {/* Inline error banner (non-fatal: still show list) */}
      {error && triggers.length > 0 && (
        <Notice tone="error" size="sm" className="mb-1" onDismiss={() => setError(null)}>{error}</Notice>
      )}

      {triggers.length === 0 && (
        <p className="text-caption text-white/30 text-center py-6 leading-relaxed">
          No animations configured.<br />
          Add one below to get started.
        </p>
      )}

      {triggers.map(t => {
        const isExpanded = expanded.has(t.id);
        const isSaving = saving.has(t.id);
        const plays = whatItPlays(t.name, savedNames);
        return (
          <div
            key={t.id}
            className={`rounded-lg border transition-colors ${t.enabled ? "border-white/10 bg-black/20" : "border-white/5 bg-black/10"}`}
          >
            {/* Header row */}
            <div
              className="flex items-center gap-2 px-3 py-2 cursor-pointer select-none"
              onClick={() => toggleExpand(t.id)}
            >
              {isExpanded
                ? <ChevronDown className="w-3 h-3 text-white/30 shrink-0" />
                : <ChevronRight className="w-3 h-3 text-white/30 shrink-0" />
              }
              <span className="flex-1 min-w-0">
                <span className={`block text-caption font-medium truncate ${t.enabled ? "text-white/80" : "text-white/25"}`}>
                  {t.name}
                </span>
                {animationsLoaded && <span className={`block text-caption truncate ${t.enabled && plays === PLAYS_NOTHING ? "text-amber-400" : "text-white/40"}`}>{plays}</span>}
              </span>
              {isSaving && <Loader2 className="w-3 h-3 animate-spin text-cyan-400/60 shrink-0" />}
              <button
                onClick={e => { e.stopPropagation(); update(t.id, { enabled: !t.enabled }); }}
                className="shrink-0 transition-colors"
                title={t.enabled ? "Disable" : "Enable"}
              >
                {t.enabled
                  ? <ToggleRight className="w-4 h-4 text-cyan-400" />
                  : <ToggleLeft className="w-4 h-4 text-white/20" />
                }
              </button>
            </div>

            {/* Expanded editor */}
            {isExpanded && (
              <div className="px-3 pb-3 flex flex-col gap-2.5 border-t border-white/5 pt-2.5">
                <div>
                  <p className="text-caption text-white/30 mb-1">Animation</p>
                  <Select
                    ariaLabel="Animation"
                    portal
                    triggerClassName="min-h-11 @md:min-h-9"
                    value={t.name}
                    options={triggerNameOptions(clipNames, savedNames, taken, t.name)}
                    onChange={name => update(t.id, { name })}
                  />
                </div>
                <div>
                  <p className="text-caption text-white/30 mb-1">Description — shown to LLM/classifier when choosing</p>
                  <input
                    type="text"
                    value={t.description ?? ""}
                    onChange={e => update(t.id, { description: e.target.value || null })}
                    placeholder="Use when agreeing or confirming..."
                    className="w-full px-2 py-1 bg-black/30 border border-white/10 rounded text-caption text-white/80 placeholder-white/20 focus:outline-none focus:border-cyan-500/40"
                  />
                </div>
                <div className="flex items-center gap-3">
                  <p className="text-caption text-white/30 shrink-0">Order</p>
                  <input
                    type="number"
                    min={0}
                    value={t.sort_order}
                    onChange={e => update(t.id, { sort_order: parseInt(e.target.value) || 0 })}
                    className="w-16 px-2 py-1 bg-black/30 border border-white/10 rounded text-caption text-white/80 focus:outline-none focus:border-cyan-500/40"
                  />
                  <p className="text-caption text-white/20 flex-1">Position in catalog list</p>
                  <button
                    onClick={(event) => busyClick(event, () => deleteTrigger(t.id))}
                    className="shrink-0 text-red-400/60 hover:text-red-400 transition-colors p-1 rounded"
                    title="Delete animation"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* Add new */}
      <form
        onSubmit={e => { e.preventDefault(); void createTrigger(); }}
        className="flex items-center gap-2 mt-2 px-3 py-2 rounded-lg border border-dashed border-white/10 bg-black/10"
      >
        <Plus className="w-3 h-3 text-white/30 shrink-0" />
        <Select
          ariaLabel="Animation to add"
          portal
          className="flex-1 min-w-0"
          triggerClassName="min-h-11 @md:min-h-9"
          placeholder="Choose an animation to add"
          value={newName}
          options={triggerNameOptions(clipNames, savedNames, taken)}
          onChange={setNewName}
        />
        <button
          type="submit"
          disabled={!newName || creating}
          className="shrink-0 px-2 py-1 rounded text-caption uppercase tracking-wider text-cyan-300 border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          {creating ? <Loader2 className="w-3 h-3 animate-spin" /> : "Add"}
        </button>
      </form>
    </div>
  );
}
