"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchLocalListing, localVoiceEntry, type LocalListing } from "./localVoiceLibrary";
import type { VoiceEntry } from "./moshiVoiceLibrary";

/** One folder of the local voice library, fetched while `enabled`. */
export function useLocalVoiceLibrary(backendServerUrl: string, enabled: boolean) {
  const [path, setPath] = useState("");
  // Keyed by the folder it answers: while another folder loads, the old
  // folder's rows must not show (or be actionable) under the new breadcrumb.
  const [loaded, setLoaded] = useState<{ path: string; listing: LocalListing } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listing = loaded?.path === path ? loaded.listing : null;

  useEffect(() => {
    if (!enabled || !backendServerUrl) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) { setLoading(true); setError(null); } });
    fetchLocalListing(backendServerUrl, path)
      .then((next) => { if (!cancelled) setLoaded({ path, listing: next }); })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoaded(null);
        setError(err instanceof Error ? err.message : "Local library unavailable");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [backendServerUrl, enabled, path]);

  const entries = useMemo<VoiceEntry[]>(
    () => (listing?.files ?? []).map((f) => localVoiceEntry(backendServerUrl, f)),
    [backendServerUrl, listing],
  );

  return {
    path,
    open: (next: string) => { setError(null); setPath(next); },
    folders: listing?.folders ?? [],
    entries,
    available: listing?.available ?? true,
    loading: loading || (enabled && !listing && !error),
    error,
  };
}

export type LocalVoiceLibrary = ReturnType<typeof useLocalVoiceLibrary>;
