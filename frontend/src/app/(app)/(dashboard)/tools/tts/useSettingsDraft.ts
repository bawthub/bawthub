import { useCallback, useState } from "react";

import { useSaveSection } from "@/lib/ui/SaveBar";

import { applyEdits, pendingDelta, settleEdits, type Edits } from "./settingsEdits";
import type { PatchResult } from "./ttsSettingsApi";

export type SaveStatus = { state: "idle" | "saving" | "saved" | "error"; message?: string };

/**
 * Draft/save state for one provider's settings section (TASK-946).
 *
 * The draft is the saved baseline plus only the keys the user touched
 * (see settingsEdits.ts). A refresh replaces the baseline; untouched fields
 * follow it, touched fields keep the user's value, and a save sends only the
 * touched keys — so a stale draft can never revert another tab's change.
 */
export function useSettingsDraft<S extends object>(
  savedFromServer: S,
  save: (delta: Partial<S>) => Promise<PatchResult<S>>,
  options: {
    savedMessage?: (result: PatchResult<S>) => string;
    onSaved?: (settings: S) => void;
  } = {},
) {
  const { savedMessage = () => "Saved.", onSaved } = options;
  const [baseline, setBaseline] = useState(savedFromServer);
  const [edits, setEdits] = useState<Edits<S>>({});
  const [status, setStatus] = useState<SaveStatus>({ state: "idle" });

  // Adopt a new server snapshot (initial load / refresh). Edits are untouched.
  const [lastServer, setLastServer] = useState(savedFromServer);
  if (lastServer !== savedFromServer) {
    setLastServer(savedFromServer);
    setBaseline(savedFromServer);
  }

  const draft = applyEdits(baseline, edits);
  const delta = pendingDelta(baseline, edits);
  const dirty = Object.keys(delta).length > 0;

  const set = useCallback(<K extends keyof S>(key: K, value: S[K]) => {
    setEdits((prev) => ({ ...prev, [key]: value }));
    setStatus((prev) => (prev.state === "saving" ? prev : { state: "idle" }));
  }, []);

  const commit = async (): Promise<boolean> => {
    if (!dirty || status.state === "saving") return status.state !== "saving";
    const sent = delta;
    setStatus({ state: "saving" });
    try {
      const result = await save(sent);
      setBaseline(result.settings);
      setEdits((prev) => settleEdits(prev, sent));
      setStatus({ state: "saved", message: savedMessage(result) });
      onSaved?.(result.settings);
      return true;
    } catch (error) {
      setStatus({ state: "error", message: error instanceof Error ? error.message : "Save failed" });
      return false;
    }
  };
  const discard = () => setEdits({});
  // Every provider section saves from the page's one save bar (TASK-3230).
  useSaveSection({ dirty, save: commit, discard });

  return { draft, baseline, set, dirty, status, save: commit, discard };
}

export type SettingsDraft<S extends object> = ReturnType<typeof useSettingsDraft<S>>;
