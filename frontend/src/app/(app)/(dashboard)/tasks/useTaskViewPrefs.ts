"use client";

// TASK-1386: a /tasks view's saved options, per user. The server preference
// is the authority; this browser keeps a per-user copy so a cold load opens
// on the user's view before the server answers. Values from before this
// change sit under global (not per-user) localStorage keys: only the first
// account that claimed this browser's unscoped preferences imports them, once,
// and they are then removed. Another user on the same browser never sees them.

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { usePreferences } from "@/lib/preferences";
import { legacyPreferenceOwner } from "@/lib/legacyPreferenceOwner";
import { useAppStore } from "@/app/useAppStore";

export function localViewPrefsKey(key: string, user: string): string {
  return `bawthub-view-prefs:${key}:${user}`;
}

/**
 * The saved value to open on. `server` is undefined while the preferences
 * load and null when none is saved. Once loaded the server wins; until then
 * this browser's per-user copy does. The legacy value fills in only where
 * nothing per-user exists yet (it is being imported).
 */
export function pickSavedView<T>(server: T | null | undefined, local: T | null, legacy: T | null): T | null {
  if (server !== undefined) return server ?? legacy;
  return local ?? legacy;
}

function readLocal<T>(storageKey: string, read: (v: unknown) => T | null): T | null {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? read(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeLocal(storageKey: string, value: unknown): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the server copy still saves.
  }
}

export interface TaskViewPrefsOptions<T> {
  /** Server preference key. */
  key: string;
  /** A stored value as T; null when it isn't one. */
  read: (value: unknown) => T | null;
  /** The pre-TASK-1386 global value; null when none is stored. */
  readLegacy: () => T | null;
  /** Global keys removed once the legacy value is imported. */
  legacyKeys: readonly string[];
  /**
   * Put the saved value (null: none, use defaults) into the view's state.
   * `opening` is true when the user, the load state or `urlKey` changed:
   * the view applies its URL params over the saved value then. False is a
   * save made elsewhere, applied as is.
   */
  apply: (saved: T | null, opening: boolean) => void;
  /** The view's URL params, so a link opened later still wins. */
  urlKey: string;
}

/** Returns `save`: write a user's change to their copy and the server. */
export function useTaskViewPrefs<T>({ key, read, readLegacy, legacyKeys, apply, urlKey }: TaskViewPrefsOptions<T>) {
  const user = useAppStore((s) => s.selectedUser);
  const { get, set, owner, loading, loadError, initialize } = usePreferences();
  const localKey = localViewPrefsKey(key, user);

  const server = loading ? undefined : read(get<unknown>(key, null));
  const claimed = !!owner && owner !== "_anonymous" && legacyPreferenceOwner() === owner;
  const legacy = claimed ? readLegacy() : null;
  const saved = pickSavedView(server, readLocal(localKey, read), legacy);

  // The view opens (saved value, then the link's params over it) when the
  // user, the load state or the link changes. After that, a saved value
  // changed elsewhere (another tab or device) is applied as is: it is a newer
  // choice than the link. The user's own save is skipped, so nothing comes
  // back over the pick just made.
  // Not the legacy value's presence: its cleanup lands on a later render,
  // which may be the user's own pick, and must not re-open the view. An
  // imported value arrives as a saved-content change instead.
  const opening = `${user}|${server === undefined ? "cache" : "loaded"}|${urlKey}`;
  const savedJson = JSON.stringify(saved);
  const latest = useRef({ saved, apply, opening, savedJson });
  useLayoutEffect(() => {
    latest.current = { saved, apply, opening, savedJson };
  });
  const opened = useRef<string | null>(null);
  const ownSave = useRef<string | null>(null);
  useLayoutEffect(() => {
    const { saved: next, apply: run, opening: o, savedJson: json } = latest.current;
    if (opened.current !== o) {
      opened.current = o;
      ownSave.current = null;
      run(next, true);
    } else if (json !== ownSave.current) {
      run(next, false);
    }
  }, [opening, savedJson]);

  // Keep this browser's copy on the server's, for the next cold load.
  const serverJson = server ? JSON.stringify(server) : null;
  useEffect(() => {
    if (serverJson !== null) writeLocal(localKey, JSON.parse(serverJson));
  }, [serverJson, localKey]);

  // The one-time import of the global legacy value.
  const legacyJson = legacy ? JSON.stringify(legacy) : null;
  const hasServer = server !== undefined && server !== null;
  useEffect(() => {
    if (loading || loadError || legacyJson === null) return;
    const clear = () => {
      for (const k of legacyKeys) {
        try { localStorage.removeItem(k); } catch { /* Storage unavailable: retry next load. */ }
      }
    };
    if (hasServer) {
      clear();
      return;
    }
    // A failed import keeps the legacy value for the next load.
    void initialize(key, JSON.parse(legacyJson)).then(clear, () => undefined);
  }, [loading, loadError, legacyJson, hasServer, initialize, key, legacyKeys]);

  return useCallback((value: T) => {
    ownSave.current = JSON.stringify(read(value));
    writeLocal(localKey, value);
    set(key, value);
  }, [localKey, set, key, read]);
}
