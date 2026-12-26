"use client";

import { useEffect, useState } from "react";
import { fetchAzureCatalog, type AzureCatalogVoice } from "./azureCatalog";
import { MOSHI_LIBRARIES, fetchLibraryFiles, type MoshiLibraryKey, type VoiceEntry } from "./moshiVoiceLibrary";

export type LibraryVoices = Record<MoshiLibraryKey, VoiceEntry[]>;
const EMPTY_LIBRARIES: LibraryVoices = { vctk: [], expresso: [], kyutai: [], ears: [] };

/**
 * Voices that can be added: the kyutai/tts-voices libraries (Moshi rows, and
 * clone-only recordings for Pocket) plus the Azure catalog once `wantAzure`.
 * Per-library errors: one unreachable folder doesn't blank the others.
 */
export function useVoiceLibrary({ backendServerUrl, embeddingSuffix, wantAzure, wantLibraries = true, azureCatalog }: {
  backendServerUrl: string;
  /** Null until the TTS config (which owns the suffix) has loaded. */
  embeddingSuffix: string | null;
  wantAzure: boolean;
  /** Chat Add defers the remote libraries until Moshi or Pocket is chosen. */
  wantLibraries?: boolean;
  /** Pre-fetched Azure catalog; skips the fetch. */
  azureCatalog?: AzureCatalogVoice[];
}) {
  const [libraries, setLibraries] = useState<LibraryVoices>(EMPTY_LIBRARIES);
  const [libraryErrors, setLibraryErrors] = useState<Partial<Record<MoshiLibraryKey, string>>>({});
  const [loading, setLoading] = useState(true);
  const [azureVoices, setAzureVoices] = useState<AzureCatalogVoice[] | null>(azureCatalog ?? null);
  const [azureLoading, setAzureLoading] = useState(false);
  const [azureError, setAzureError] = useState<string | null>(null);

  useEffect(() => {
    if (!wantLibraries || embeddingSuffix === null) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) setLoading(true); });
    void Promise.allSettled(
      MOSHI_LIBRARIES.map(async (lib) => lib.parse(await fetchLibraryFiles(lib), lib.dir, embeddingSuffix)),
    ).then((results) => {
      if (cancelled) return;
      const next: LibraryVoices = { ...EMPTY_LIBRARIES };
      const errors: Partial<Record<MoshiLibraryKey, string>> = {};
      results.forEach((r, i) => {
        const key = MOSHI_LIBRARIES[i].key;
        if (r.status === "fulfilled") next[key] = r.value;
        else errors[key] = r.reason instanceof Error ? r.reason.message : "Failed to load voices";
      });
      setLibraries(next);
      setLibraryErrors(errors);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [embeddingSuffix, wantLibraries]);

  useEffect(() => {
    if (!wantAzure || azureVoices !== null || !backendServerUrl) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) { setAzureLoading(true); setAzureError(null); } });
    fetchAzureCatalog(backendServerUrl, true)
      .then((voices) => { if (!cancelled) setAzureVoices(voices); })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAzureVoices([]);
        setAzureError(err instanceof Error ? err.message : "Could not load Azure voices");
      })
      .finally(() => { if (!cancelled) setAzureLoading(false); });
    return () => { cancelled = true; };
  }, [wantAzure, azureVoices, backendServerUrl]);

  return { libraries, libraryErrors, loading: wantLibraries && loading, azureVoices, azureLoading, azureError };
}
