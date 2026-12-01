"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Pause, Play, Plus, Search, Trash2, X } from "lucide-react";
import { PopupShell } from "@/lib/ui";
import { DEFAULT_AUDITION_TEXT, auditionKey, type AuditionSource } from "@/lib/voiceCatalog/audition";
import { AZURE_TIER_ORDER, azureTierOf, type AzureCatalogVoice } from "@/lib/voiceCatalog/azureCatalog";
import LocalFolderNav from "@/lib/voiceCatalog/LocalFolderNav";
import { MOSHI_LIBRARIES, referenceSource, type VoiceEntry } from "@/lib/voiceCatalog/moshiVoiceLibrary";
import { PocketConsent } from "@/lib/voiceCatalog/PocketConsent";
import { useLocalVoiceLibrary } from "@/lib/voiceCatalog/useLocalVoiceLibrary";
import { useVoiceAudition } from "@/lib/voiceCatalog/useVoiceAudition";
import { useVoiceLibrary } from "@/lib/voiceCatalog/useVoiceLibrary";
import { libraryRowMode, reconcileTab, voiceBrowserTabs, type VoiceBrowserTab as Tab } from "./voiceBrowserAccess";
/** The provider whose catalog a section's "Add voice" opens. */
export type VoiceCatalogProvider = "moshi" | "azure";

const azureSource = (id: string): AuditionSource => ({ kind: "engine", provider: "azure", voice: id });

/** Voice-row grid shared by the Azure, library and local sections (one viewport-variant class for the split-screen ratchet). */
const VOICE_GRID_CLASS = "grid grid-cols-1 gap-1 sm:grid-cols-2";

type Props = {
  /** Backend URL: every sample is rendered by /v1/tts/audition (TASK-1797). */
  backendServerUrl: string;
  existingPaths: Set<string>;
  /** Moshi embedding suffix from the TTS config (backend owns it). */
  embeddingSuffix: string;
  /** Set of Azure voice IDs already in the favorites list. */
  existingAzureIds: Set<string>;
  /** Pre-fetched Azure catalog (optional). Modal will fetch if not supplied. */
  azureCatalog?: AzureCatalogVoice[];
  /** True when the Azure provider is healthy enough to expose. Hides the
   *  Azure tab when false so we don't show a tab that can't load voices. */
  azureAvailable: boolean;
  /** False when this install can't run Moshi (TASK-2658): no Moshi add or
   *  audition; library recordings stay offered as Pocket clone sources. */
  moshiAvailable: boolean;
  /** Which catalog opens first: the Azure card's "Add voice" opens Azure. */
  initialProvider?: VoiceCatalogProvider;
  /** Adds a Moshi voice: server path, catalog id, display name. */
  onAdd: (path: string, id: string, name: string) => void;
  onRemove: (path: string) => void;
  /** Offered for WAVs with no Moshi embedding; absent when Pocket is off.
   *  Called only after the inline consent checkbox is ticked. */
  onClonePocket?: (voice: VoiceEntry) => void;
  onAddAzure: (voice: AzureCatalogVoice) => void;
  onRemoveAzure: (id: string) => void;
  onClose: () => void;
};

export default function VoiceBrowserModal({
  backendServerUrl,
  existingPaths,
  embeddingSuffix,
  existingAzureIds,
  azureCatalog: azureCatalogProp,
  azureAvailable,
  moshiAvailable,
  initialProvider = "moshi",
  onAdd,
  onRemove,
  onClonePocket,
  onAddAzure,
  onRemoveAzure,
  onClose,
}: Props) {
  const pocketCloneOn = !!onClonePocket;
  const access = useMemo(
    () => ({ moshi: moshiAvailable, pocketClone: pocketCloneOn, azure: azureAvailable }),
    [moshiAvailable, pocketCloneOn, azureAvailable],
  );
  const tabs = voiceBrowserTabs(access);
  const [chosenTab, setTab] = useState<Tab>(initialProvider === "azure" && azureAvailable ? "azure" : "vctk");
  // Capability can change while open (status arrives late, Pocket turns off):
  // fall back to an offered tab rather than keep a stale one's actions.
  const tab = reconcileTab(chosenTab, access);
  const { libraries: voices, libraryErrors, loading, azureVoices, azureLoading, azureError } = useVoiceLibrary({
    backendServerUrl, embeddingSuffix, wantAzure: tab === "azure", wantLibraries: access.moshi || access.pocketClone, azureCatalog: azureCatalogProp,
  });
  const local = useLocalVoiceLibrary(backendServerUrl, tab === "local");
  const [azureGenderFilter, setAzureGenderFilter] = useState<"all" | "Female" | "Male">("all");
  const [azureTierFilter, setAzureTierFilter] = useState<string>("all");
  // Default to en-US since that's the most common starting point; the
  // dropdown is populated dynamically from whatever locales the catalog
  // actually contains so a region with different voices doesn't show empty.
  const [azureLocaleFilter, setAzureLocaleFilter] = useState<string>("en-US");
  const [search, setSearch] = useState("");

  // One audition at a time across tabs, each rendered by its own provider:
  // Moshi from the path, a clone-only recording by Pocket in memory.
  const audition = useVoiceAudition(backendServerUrl);
  const { stop: stopAudio } = audition;
  const moshiSource = (v: VoiceEntry): AuditionSource | null =>
    v.moshiReady && moshiAvailable ? { kind: "engine", provider: "moshi", voice: v.path } : onClonePocket ? { kind: "pocket", entry: v } : null;
  const isPlaying = (src: AuditionSource | null) => !!src && audition.playingKey === auditionKey(src);
  const isLoading = (src: AuditionSource | null) => !!src && audition.loadingKey === auditionKey(src);
  const play = (src: AuditionSource | null) => { if (src) void audition.toggle(src, DEFAULT_AUDITION_TEXT); };

  // Pagination
  const PAGE_SIZE = 30;
  const [page, setPage] = useState(0);

  // Reset page on tab/search/filter change. queueMicrotask wraps the setState
  // so it lives in a callback (react-hooks rule).
  useEffect(() => { queueMicrotask(() => setPage(0)); }, [tab, search, azureGenderFilter, azureTierFilter, azureLocaleFilter]);
  // An audition started under a capability that's since gone stops with it.
  useEffect(() => { queueMicrotask(() => stopAudio()); }, [tab, moshiAvailable, pocketCloneOn, stopAudio]);

  const allVoices = tab === null || tab === "azure" ? [] : tab === "local" ? local.entries : voices[tab];
  const filtered = search.trim()
    ? allVoices.filter((v) => v.label.toLowerCase().includes(search.toLowerCase()) || v.group.toLowerCase().includes(search.toLowerCase()))
    : allVoices;

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageVoices = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const library = MOSHI_LIBRARIES.find((l) => l.key === tab);
  const error = tab === null || tab === "azure" || tab === "local" ? null : libraryErrors[tab] ?? null;
  useEffect(() => { queueMicrotask(() => setPage(0)); }, [local.path]);

  // Grouped libraries (Expresso, Kyutai picks, EARS) render by section.
  const grouped = library?.grouped
    ? pageVoices.reduce<Record<string, VoiceEntry[]>>((acc, v) => {
        (acc[v.group] ??= []).push(v);
        return acc;
      }, {})
    : null;

  // Locales available in the catalog, ordered by descending voice count so
  // the most-populated locale shows first. Computed once per catalog load.
  const azureLocaleOptions = useMemo(() => {
    if (!azureVoices) return [] as Array<{ value: string; label: string; count: number }>;
    const counts = new Map<string, number>();
    for (const v of azureVoices) {
      const loc = v.extras.locale || "—";
      counts.set(loc, (counts.get(loc) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([value, count]) => ({ value, label: value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  }, [azureVoices]);

  // ----- Azure-specific filter / pagination -----
  const azureFiltered = useMemo(() => {
    if (tab !== "azure" || !azureVoices) return [];
    const q = search.trim().toLowerCase();
    return azureVoices.filter((v) => {
      if (azureLocaleFilter !== "all" && v.extras.locale !== azureLocaleFilter) return false;
      if (azureGenderFilter !== "all" && v.extras.gender !== azureGenderFilter) return false;
      if (azureTierFilter !== "all" && azureTierOf(v) !== azureTierFilter) return false;
      if (q) {
        const hay = `${v.id} ${v.name ?? ""} ${v.extras.locale ?? ""} ${v.extras.style_list ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tab, azureVoices, search, azureLocaleFilter, azureGenderFilter, azureTierFilter]);

  const azureTotalPages = Math.max(1, Math.ceil(azureFiltered.length / PAGE_SIZE));
  const azurePageVoices = azureFiltered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  // Group Azure page by tier so the (often long) list reads well even when
  // the user scrolls a single page.
  const azureGrouped = useMemo(() => {
    const map = new Map<string, AzureCatalogVoice[]>();
    for (const v of azurePageVoices) {
      const t = azureTierOf(v);
      if (!map.has(t)) map.set(t, []);
      map.get(t)!.push(v);
    }
    return AZURE_TIER_ORDER.filter((t) => map.has(t.key)).map((t) => ({
      ...t,
      voices: map.get(t.key)!,
    }));
  }, [azurePageVoices]);

  return (
    <PopupShell onClose={onClose} label="Voice Library" zClassName="z-[120]"
      overlayClassName="bg-black/70 backdrop-blur-sm"
      panelClassName="bg-slate-900 sm:rounded-xl"
      dataAttribute="voice-library"
    >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div>
            <h3 className="text-body font-semibold text-white">Voice Library</h3>
            <p className="text-caption text-white/50">
              {tab === "azure" ? "Azure neural voice catalog" : tab === "local" ? "Your local voice library · Pocket clones" : "kyutai/tts-voices on HuggingFace"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Voice Library"
            className="flex h-11 w-11 items-center justify-center rounded-md text-white/50 hover:bg-white/10 hover:text-white/80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs + Search */}
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-white/10 px-5 py-3">
          <div className="flex flex-wrap gap-1 rounded-lg border border-white/10 bg-black/20 p-0.5">
            {tabs.map((t) => {
              const label = MOSHI_LIBRARIES.find((l) => l.key === t)?.label ?? (t === "local" ? "Local" : "Azure");
              const count =
                t === "azure"
                  ? azureVoices?.length ?? null
                  : t === "local" ? null : voices[t].length;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`rounded-md px-3 py-1 text-caption font-medium transition-colors ${
                    tab === t
                      ? "bg-white/12 text-white"
                      : "text-white/50 hover:text-white/75"
                  }`}
                >
                  {label}
                  {count !== null && count > 0 && (
                    <span className="ml-1.5 text-white/30">{count}</span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="relative flex-1 min-w-[160px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/35" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter voices…"
              className="w-full rounded-md border border-white/15 bg-slate-950/60 py-1.5 pl-8 pr-3 text-caption text-white placeholder:text-white/30 focus:border-cyan-300/50 focus:outline-none"
            />
          </div>
          {tab === "azure" && (
            <>
              <select
                value={azureLocaleFilter}
                onChange={(e) => setAzureLocaleFilter(e.target.value)}
                className="rounded-md border border-white/15 bg-slate-950/60 px-2 py-1.5 text-caption text-white focus:border-cyan-300/50 focus:outline-none"
                title="Filter by language / locale"
              >
                <option value="all">All locales ({azureVoices?.length ?? 0})</option>
                {azureLocaleOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} ({opt.count})
                  </option>
                ))}
              </select>
              <select
                value={azureGenderFilter}
                onChange={(e) => setAzureGenderFilter(e.target.value as typeof azureGenderFilter)}
                className="rounded-md border border-white/15 bg-slate-950/60 px-2 py-1.5 text-caption text-white focus:border-cyan-300/50 focus:outline-none"
              >
                <option value="all">All genders</option>
                <option value="Female">Female</option>
                <option value="Male">Male</option>
              </select>
              <select
                value={azureTierFilter}
                onChange={(e) => setAzureTierFilter(e.target.value)}
                className="rounded-md border border-white/15 bg-slate-950/60 px-2 py-1.5 text-caption text-white focus:border-cyan-300/50 focus:outline-none"
              >
                <option value="all">All tiers</option>
                {AZURE_TIER_ORDER.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
            </>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {audition.error && (
            <p role="alert" className="mb-2 rounded-md border border-rose-300/25 bg-rose-500/10 px-3 py-2 text-caption text-rose-200">
              Preview failed: {audition.error.message}
            </p>
          )}
          {tab === "local" && <div className="-mx-2"><LocalFolderNav library={local} query={search} onNavigate={stopAudio} /></div>}
          {tab === null ? (
            <div className="py-10 text-center text-body text-white/40">No voice catalogs are available on this install.</div>
          ) : tab === "azure" ? (
            azureLoading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-body text-white/50">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading Azure catalog…
              </div>
            ) : azureError && (azureVoices?.length ?? 0) === 0 ? (
              <div className="rounded-lg border border-rose-300/25 bg-rose-500/10 px-4 py-3 text-body text-rose-200">
                {azureError}
              </div>
            ) : azureFiltered.length === 0 ? (
              <div className="py-10 text-center text-body text-white/40">No Azure voices match your filter.</div>
            ) : (
              <div className="space-y-4">
                {azureGrouped.map((group) => (
                  <div key={group.key}>
                    <p className="mb-1.5 text-caption font-medium uppercase tracking-wider text-cyan-200/70">
                      {group.label}
                      <span className="ml-1.5 text-white/30">{group.voices.length}</span>
                    </p>
                    <div className={VOICE_GRID_CLASS}>
                      {group.voices.map((v) => (
                        <AzureVoiceRow
                          key={v.id}
                          voice={v}
                          isPlaying={isPlaying(azureSource(v.id))}
                          isLoading={isLoading(azureSource(v.id))}
                          alreadyAdded={existingAzureIds.has(v.id)}
                          onPlay={() => play(azureSource(v.id))}
                          onAdd={() => { onAddAzure(v); stopAudio(); }}
                          onRemove={() => onRemoveAzure(v.id)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : tab === "local" ? (
            filtered.length === 0 ? (
              !local.loading && local.available && !local.error && (
                <div className="py-6 text-center text-body text-white/40">
                  {search.trim() ? "No voices match your filter." : local.folders.length ? "Open a folder to see its voices." : "No WAV files in this folder."}
                </div>
              )
            ) : (
              <div className={VOICE_GRID_CLASS}>
                {pageVoices.map((v) => (
                  <VoiceRow
                    key={v.path}
                    voice={v}
                    isPlaying={isPlaying(moshiSource(v))}
                    isLoading={isLoading(moshiSource(v))}
                    alreadyAdded={false} moshiOn={false}
                    onPlay={moshiSource(v) ? () => play(moshiSource(v)) : undefined}
                    onAdd={() => undefined}
                    onRemove={() => undefined}
                    onClone={onClonePocket && (() => { onClonePocket(v); stopAudio(); })}
                  />
                ))}
              </div>
            )
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-body text-white/50">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading from HuggingFace…
            </div>
          ) : error ? (
            <div className="rounded-lg border border-rose-300/25 bg-rose-500/10 px-4 py-3 text-body text-rose-200">
              {error}
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-body text-white/40">No voices match your filter.</div>
          ) : !library?.grouped ? (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {pageVoices.map((v) => (
                <VoiceRow
                  key={v.path}
                  voice={v}
                  isPlaying={isPlaying(moshiSource(v))}
                  isLoading={isLoading(moshiSource(v))}
                  alreadyAdded={existingPaths.has(v.path)} moshiOn={moshiAvailable}
                  onPlay={moshiSource(v) ? () => play(moshiSource(v)) : undefined}
                  onAdd={() => { onAdd(v.path, v.id, v.label); stopAudio(); }}
                  onRemove={() => onRemove(v.path)}
                  onClone={onClonePocket && (() => { onClonePocket(v); stopAudio(); })}
                />
              ))}
            </div>
          ) : (
            // Sections: emotion (Expresso, EARS) or source folder (Kyutai picks)
            <div className="space-y-4">
              {Object.entries(grouped ?? {}).map(([group, groupVoices]) => (
                <div key={group}>
                  <p className="mb-1.5 text-caption font-medium uppercase tracking-wider text-white/40">{group}</p>
                  <div className={VOICE_GRID_CLASS}>
                    {groupVoices.map((v) => (
                      <VoiceRow
                        key={v.path}
                        voice={v}
                        isPlaying={isPlaying(moshiSource(v))}
                        isLoading={isLoading(moshiSource(v))}
                        alreadyAdded={existingPaths.has(v.path)} moshiOn={moshiAvailable}
                        onPlay={moshiSource(v) ? () => play(moshiSource(v)) : undefined}
                        onAdd={() => { onAdd(v.path, v.id, v.label); stopAudio(); }}
                        onRemove={() => onRemove(v.path)}
                        onClone={onClonePocket && (() => { onClonePocket(v); stopAudio(); })}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Pagination footer (works for any tab using PAGE_SIZE) */}
        {(() => {
          if (tab === "azure") {
            if (azureLoading || azureError || azureTotalPages <= 1) return null;
            return (
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 px-5 py-3">
                <span className="text-caption text-white/40">
                  {azureFiltered.length} voices · page {page + 1} of {azureTotalPages}
                </span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={page === 0}
                    className="rounded-md border border-white/10 p-1.5 text-white/50 hover:bg-white/8 hover:text-white disabled:opacity-30"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(azureTotalPages - 1, p + 1))}
                    disabled={page >= azureTotalPages - 1}
                    className="rounded-md border border-white/10 p-1.5 text-white/50 hover:bg-white/8 hover:text-white disabled:opacity-30"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          }
          if (loading || error || totalPages <= 1) return null;
          return (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 px-5 py-3">
              <span className="text-caption text-white/40">
                {filtered.length} voices · page {page + 1} of {totalPages}
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="rounded-md border border-white/10 p-1.5 text-white/50 hover:bg-white/8 hover:text-white disabled:opacity-30"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  className="rounded-md border border-white/10 p-1.5 text-white/50 hover:bg-white/8 hover:text-white disabled:opacity-30"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })()}
    </PopupShell>
  );
}

type VoiceRowProps = {
  voice: VoiceEntry;
  isPlaying: boolean;
  isLoading: boolean;
  alreadyAdded: boolean;
  /** False when Moshi isn't running: every new row is a Pocket clone source. */
  moshiOn: boolean;
  /** Undefined when nothing can render this recording (clone-only, Pocket off). */
  onPlay?: () => void;
  onAdd: () => void;
  onRemove: () => void;
  /** Clone-only rows (no Moshi embedding): undefined when Pocket is off. */
  onClone?: () => void;
};

function VoiceRow({ voice, isPlaying, isLoading, alreadyAdded, moshiOn, onPlay, onAdd, onRemove, onClone }: VoiceRowProps) {
  // A WAV without a Moshi embedding would play the default voice (TASK-1791),
  // and no recording is a Moshi voice while Moshi isn't running (TASK-2658):
  // Pocket can clone from it, after explicit consent inline (TASK-1797, never pre-checked).
  const cloneOnly = libraryRowMode(voice.moshiReady, alreadyAdded, moshiOn) === "clone";
  const [consenting, setConsenting] = useState(false);
  const [consent, setConsent] = useState(false);
  const handleAction = () => {
    if (cloneOnly) {
      setConsenting(true);
    } else if (alreadyAdded) {
      if (window.confirm(`Remove "${voice.label}" from catalog?`)) onRemove();
    } else {
      onAdd();
    }
  };

  if (consenting && onClone) {
    return (
      <div className="space-y-2 rounded-lg border border-violet-300/30 bg-violet-500/8 px-2.5 py-2">
        <PocketConsent checked={consent} onChange={setConsent} source={referenceSource(voice)} />
        <div className="flex gap-1.5">
          <button type="button" disabled={!consent} onClick={() => { setConsenting(false); setConsent(false); onClone(); }}
            className="rounded-md border border-violet-300/35 bg-violet-500/15 px-2 py-1 text-caption text-violet-100 hover:bg-violet-500/25 disabled:opacity-40">
            Clone via Pocket
          </button>
          <button type="button" onClick={() => { setConsenting(false); setConsent(false); }}
            className="rounded-md px-2 py-1 text-caption text-white/50 hover:text-white/80">Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`group flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${onPlay ? "cursor-pointer" : ""} ${
        isPlaying
          ? "border-cyan-300/35 bg-cyan-500/10"
          : alreadyAdded
            ? "border-emerald-300/20 bg-emerald-500/6 hover:border-rose-300/30 hover:bg-rose-500/6"
            : "border-white/8 bg-white/4 hover:border-white/15 hover:bg-white/7"
      }`}
      onClick={onPlay}
    >
      <button
        type="button"
        disabled={!onPlay}
        onClick={(e) => { e.stopPropagation(); onPlay?.(); }}
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
          isPlaying
            ? "border-cyan-300/40 bg-cyan-500/20 text-cyan-200"
            : "border-white/15 bg-white/6 text-white/60 hover:bg-white/12 hover:text-white"
        }`}
        title={isPlaying ? "Pause" : "Play sample"}
      >
        {isLoading ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : isPlaying ? (
          <Pause className="h-3 w-3" />
        ) : (
          <Play className="h-3 w-3" />
        )}
      </button>
      <span className="min-w-0 flex-1 truncate text-caption text-white/80">{voice.label}</span>
      {cloneOnly ? (
        onClone ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); handleAction(); }}
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-violet-300/30 bg-violet-500/10 px-2 text-caption text-violet-200 hover:bg-violet-500/20"
            title="No Moshi embedding for this recording. Clone it as a Pocket voice instead."
          >
            Clone via Pocket
          </button>
        ) : (
          <span className="shrink-0 text-caption text-white/40" title="No Moshi embedding for this recording; enable Pocket to clone it.">
            Pocket only
          </span>
        )
      ) : (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); handleAction(); }}
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border opacity-0 transition-all group-hover:opacity-100 ${
          alreadyAdded
            ? "border-rose-300/40 bg-rose-500/12 text-rose-300 hover:bg-rose-500/25"
            : "border-white/15 bg-white/6 text-white/60 hover:border-emerald-300/40 hover:bg-emerald-500/15 hover:text-emerald-300"
        }`}
        title={alreadyAdded ? "Remove from catalog" : "Add to catalog"}
      >
        {alreadyAdded ? <Trash2 className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
      </button>
      )}
    </div>
  );
}

// Azure variant — same shape as VoiceRow but surfaces locale/gender chips so
// the user can recognise voices at a glance instead of squinting at IDs.
type AzureVoiceRowProps = {
  voice: AzureCatalogVoice;
  isPlaying: boolean;
  isLoading: boolean;
  alreadyAdded: boolean;
  onPlay: () => void;
  onAdd: () => void;
  onRemove: () => void;
};

function AzureVoiceRow({ voice, isPlaying, isLoading, alreadyAdded, onPlay, onAdd, onRemove }: AzureVoiceRowProps) {
  const displayName = voice.name || voice.id;
  const locale = voice.extras.locale ?? "—";
  const gender = voice.extras.gender;
  const handleAction = () => {
    if (alreadyAdded) {
      if (window.confirm(`Remove "${displayName}" from catalog?`)) onRemove();
    } else {
      onAdd();
    }
  };

  return (
    <div
      className={`group flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
        isPlaying
          ? "border-cyan-300/35 bg-cyan-500/10"
          : alreadyAdded
            ? "border-emerald-300/20 bg-emerald-500/6 hover:border-rose-300/30 hover:bg-rose-500/6"
            : "border-white/8 bg-white/4 hover:border-white/15 hover:bg-white/7"
      }`}
      onClick={onPlay}
      title={voice.id}
    >
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onPlay(); }}
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
          isPlaying
            ? "border-cyan-300/40 bg-cyan-500/20 text-cyan-200"
            : "border-white/15 bg-white/6 text-white/60 hover:bg-white/12 hover:text-white"
        }`}
        title={isPlaying ? "Pause" : "Play sample"}
      >
        {isLoading ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : isPlaying ? (
          <Pause className="h-3 w-3" />
        ) : (
          <Play className="h-3 w-3" />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-caption text-white/85">{displayName}</span>
          <span className="rounded bg-white/10 px-1 py-0.5 text-caption text-white/55">{locale}</span>
          {gender && (
            <span
              className={`rounded px-1 py-0.5 text-caption ${
                gender === "Female"
                  ? "bg-fuchsia-500/15 text-fuchsia-200"
                  : "bg-blue-500/15 text-blue-200"
              }`}
            >
              {gender[0]}
            </span>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); handleAction(); }}
        className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border opacity-0 transition-all group-hover:opacity-100 ${
          alreadyAdded
            ? "border-rose-300/40 bg-rose-500/12 text-rose-300 hover:bg-rose-500/25"
            : "border-white/15 bg-white/6 text-white/60 hover:border-emerald-300/40 hover:bg-emerald-500/15 hover:text-emerald-300"
        }`}
        title={alreadyAdded ? "Remove from catalog" : "Add to catalog"}
      >
        {alreadyAdded ? <Trash2 className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
      </button>
    </div>
  );
}
