"use client";

/**
 * Add voice (TASK-1797), shown in place of the chat voice list. Search and
 * pick a provider before browsing, hear each voice rendered by its provider,
 * then Add (keep the current voice) or Add & use (switch this bot). Rows render
 * in bounded batches; Scan still advances across every matching voice.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Loader2, Radio, Search, Square } from "lucide-react";
import { facetOptions, filterAddableVoices, pocketCloneRow, visibleAddableVoices, type AddableVoice, type AddProvider, type VoiceFacetFilter } from "@/lib/voiceCatalog/addableVoices";
import LocalFolderNav from "@/lib/voiceCatalog/LocalFolderNav";
import { useLocalVoiceLibrary } from "@/lib/voiceCatalog/useLocalVoiceLibrary";
import { DEFAULT_AUDITION_TEXT, MAX_AUDITION_CHARS } from "@/lib/voiceCatalog/audition";
import { useVoiceAudition } from "@/lib/voiceCatalog/useVoiceAudition";
import { useVoiceScan } from "@/lib/voiceCatalog/useVoiceScan";
import AddVoiceRow, { type AddMode } from "./AddVoiceRow";
import PocketUploadCard from "./PocketUploadCard";
import { VOICE_CLONING_SETTINGS_PATH } from "@/lib/voiceCloning/cloningApi";
import { useAddVoice, type AddedVoice } from "./useAddVoice";

export default function AddVoiceSheet({ backendServerUrl, onAdded, onUse, onClose, initialProvider = null, closeLabel = "Back to voices" }: {
  backendServerUrl: string;
  /** Provider to open on (voice admin's per-provider Add voice). */
  initialProvider?: AddProvider | null;
  /** The header's leading button: back to the chat voice list, or close. */
  closeLabel?: string;
  /** Called after a save; `use` asks the caller to switch this bot to it. */
  onAdded: (added: AddedVoice, use: boolean) => Promise<void>;
  /** An already-added row's Use: same switch, no save. Absent where there
   *  is no bot to switch (voice admin): rows offer Add only. */
  onUse?: (row: AddableVoice) => Promise<void>;
  onClose: () => void;
}) {
  const [picked, setProvider] = useState<AddProvider | null>(initialProvider);
  // `picked` drives what loads; `provider` (below) is what the sheet shows.
  const { rows, pocketIds, loading: catalogLoading, azureLoading, errors, moshiOn, azureOn, grokOn, pocketOn, pocketNeedsCloning, unavailable, sourcesKnown, add, registerPocket } = useAddVoice(backendServerUrl, picked);
  // TASK-2658: offer only sources this install can run; `unavailable` says why
  // the rest are missing. No chip until the install's status has loaded, so a
  // source can't be picked before it is known to work.
  const chips: { key: AddProvider; label: string }[] = !sourcesKnown ? [] : [
    ...(moshiOn ? [{ key: "moshi" as const, label: "Moshi" }] : []),
    ...(pocketOn || pocketNeedsCloning ? [{ key: "pocket" as const, label: "Pocket clones" }] : []),
    ...(azureOn ? [{ key: "azure" as const, label: "Azure" }] : []),
    ...(grokOn ? [{ key: "grok" as const, label: "Grok" }] : []),
  ];
  // A pick that stops being offered shows nothing actionable from this render on.
  const provider = picked && chips.some((chip) => chip.key === picked) ? picked : null;
  const dropped = picked !== null && provider === null;
  // Pocket clones come from Kyutai's online samples or the local library (TASK-2133).
  const [pocketSource, setPocketSource] = useState<"kyutai" | "local">("kyutai");
  const localMode = provider === "pocket" && pocketSource === "local";
  const local = useLocalVoiceLibrary(backendServerUrl, localMode);
  const audition = useVoiceAudition(backendServerUrl);
  const [visibleCount, setVisibleCount] = useState(30);
  const [query, setQuery] = useState("");
  // TASK-2993: browse facets; cleared when the provider or source changes.
  const [facets, setFacets] = useState<VoiceFacetFilter>({});
  const [text, setText] = useState(DEFAULT_AUDITION_TEXT);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const sourceRows = useMemo(
    () => (localMode ? local.entries.map((e) => pocketCloneRow(e, pocketIds)) : rows),
    [localMode, local.entries, pocketIds, rows],
  );
  // Facet menus list what this provider's rows offer, before facet filters.
  const providerRows = useMemo(() => filterAddableVoices(sourceRows, { provider, query: "" }), [sourceRows, provider]);
  const accents = useMemo(() => facetOptions(providerRows, "accent"), [providerRows]);
  const styles = useMemo(() => facetOptions(providerRows, "style"), [providerRows]);
  const hasGender = providerRows.some((row) => row.gender);
  const filtered = useMemo(
    () => filterAddableVoices(sourceRows, { provider, query, ...facets }),
    [sourceRows, provider, query, facets],
  );
  const setFacet = (next: VoiceFacetFilter) => { scan.stopScan(); setVisibleCount(30); setFacets((prev) => ({ ...prev, ...next })); };
  const loading = localMode ? local.loading && filtered.length === 0 && local.folders.length === 0 : catalogLoading;
  const line = text.trim() || DEFAULT_AUDITION_TEXT;
  const scan = useVoiceScan(audition, filtered, line);
  // Scan can reach every match, but only its active row joins the visible batch.
  // Mounting every preceding match would grow to the full catalog during Scan.
  const shown = visibleAddableVoices(filtered, visibleCount, scan.selectedKey);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!scan.scanning || !scan.selectedKey) return;
    listRef.current
      ?.querySelector(`[data-voice-key="${CSS.escape(scan.selectedKey)}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [scan.scanning, scan.selectedKey]);
  // TASK-3017: with only one provider on offer, open straight onto its voices.
  const onlyChip = chips.length === 1 ? chips[0].key : null;
  useEffect(() => {
    if (picked === null && onlyChip) queueMicrotask(() => setProvider(onlyChip));
  }, [picked, onlyChip]);
  // Stop its Scan and preview, and clear the pick so its voices stop loading.
  useEffect(() => {
    if (!dropped) return;
    scan.stopScan();
    audition.stop();
    queueMicrotask(() => setProvider(null));
  }, [dropped, scan, audition]);

  const run = async (row: AddableVoice, work: () => Promise<void>) => {
    scan.stopScan();
    setSaveError(null);
    setBusyKey(row.key);
    try {
      await work();
    } catch (err) {
      setSaveError(`${row.label}: ${err instanceof Error ? err.message : "Could not add voice"}`);
    } finally {
      setBusyKey(null);
    }
  };
  const onAdd = (row: AddableVoice, mode: AddMode) =>
    void run(row, async () => { await onAdded(await add(row), mode === "use"); });

  // TASK-2616: in the chat menu and the voice popup, adding happens in place
  // of the voice list (Back returns to it) rather than on a stacked layer.
  const content = <>
        <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-4 py-3">
          <button type="button" onClick={onClose} aria-label={closeLabel} title={closeLabel}
            className="-ml-2 flex min-h-11 min-w-11 items-center justify-center rounded-md text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h2 className="text-body font-semibold">Add voice</h2>
          <span className="flex-1 text-caption text-white/75">
            {!provider ? "Choose a provider" : loading ? "Loading voices…" : `${filtered.length} voice${filtered.length === 1 ? "" : "s"}`}
          </span>
          <button
            type="button"
            disabled={!scan.scanning && filtered.length === 0}
            onClick={() => (scan.scanning ? scan.stopScan() : void scan.startScan())}
            aria-pressed={scan.scanning}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-md border px-2.5 text-caption focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40 ${
              scan.scanning ? "border-rose-300/40 bg-rose-500/15 text-rose-100" : "border-cyan-300/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20"
            }`}
          >
            {scan.scanning ? <><Square className="h-3 w-3" /> Stop</> : <><Radio className="h-3.5 w-3.5" /> Scan</>}
          </button>
        </div>
        <div className="shrink-0 space-y-2 border-b border-white/10 px-4 py-3">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-end">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" />
            <input
              type="search"
              value={query}
              onChange={(e) => { scan.stopScan(); setVisibleCount(30); setQuery(e.target.value); }}
              placeholder="Search voices…"
              aria-label="Search voices"
              className="w-full rounded-md border border-white/15 bg-black/20 py-2 pl-8 pr-3 text-label placeholder:text-white/35 focus:border-cyan-300/50 focus:outline-none"
            />
          </div>
          <label className="block text-caption text-white/50">
            Preview line
            <input
              value={text}
              maxLength={MAX_AUDITION_CHARS}
              onChange={(e) => setText(e.target.value)}
              className="mt-1 w-full rounded-md border border-white/15 bg-black/20 px-2.5 py-1.5 text-caption text-white/85 focus:border-cyan-300/50 focus:outline-none"
            />
          </label>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Provider">
            {chips.map((chip) => (
              <button key={chip.key} type="button" aria-pressed={provider === chip.key} onClick={() => { scan.stopScan(); setVisibleCount(30); setFacets({}); setProvider(chip.key); }}
                className={`min-h-11 rounded-full px-3 text-caption focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${provider === chip.key ? "border border-cyan-300/50 bg-cyan-500/15 text-cyan-50" : "border border-white/15 bg-white/5 text-white/80 hover:bg-white/10 hover:text-white"}`}>
                {chip.label}
              </button>
            ))}
          </div>
          {provider && providerRows.length > 0 && (
            <div data-voice-facets="" className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter voices">
              {hasGender && (["female", "male"] as const).map((g) => (
                <button key={g} type="button" aria-pressed={facets.gender === g}
                  onClick={() => setFacet({ gender: facets.gender === g ? undefined : g })}
                  className={`min-h-11 rounded-full border px-3 text-caption focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${facets.gender === g ? "border-cyan-300/40 bg-cyan-500/15 text-cyan-50" : "border-white/10 text-white/70 hover:text-white"}`}>
                  {g === "female" ? "Female" : "Male"}
                </button>
              ))}
              <button type="button" aria-pressed={!!facets.addedOnly}
                onClick={() => setFacet({ addedOnly: !facets.addedOnly })}
                className={`min-h-11 rounded-full border px-3 text-caption focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${facets.addedOnly ? "border-emerald-300/40 bg-emerald-500/15 text-emerald-50" : "border-white/10 text-white/70 hover:text-white"}`}>
                Added
              </button>
              {accents.length > 1 && (
                <select aria-label="Accent" value={facets.accent ?? ""} onChange={(e) => setFacet({ accent: e.target.value || undefined })}
                  className="min-h-11 max-w-[11rem] rounded-full border border-white/10 bg-black/20 px-3 text-caption text-white/80 focus:border-cyan-300/50 focus:outline-none">
                  <option value="">Any accent</option>
                  {accents.map((a) => <option key={a.value} value={a.value}>{a.value} ({a.count})</option>)}
                </select>
              )}
              {styles.length > 1 && (
                <select aria-label="Style" value={facets.style ?? ""} onChange={(e) => setFacet({ style: e.target.value || undefined })}
                  className="min-h-11 max-w-[11rem] rounded-full border border-white/10 bg-black/20 px-3 text-caption text-white/80 focus:border-cyan-300/50 focus:outline-none">
                  <option value="">Any style</option>
                  {styles.map((st) => <option key={st.value} value={st.value}>{st.value} ({st.count})</option>)}
                </select>
              )}
            </div>
          )}
          {unavailable.length > 0 && (
            <ul data-add-voice-unavailable="" className="space-y-0.5 text-caption leading-snug text-white/55">
              {unavailable.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          )}
          {provider === "pocket" && pocketOn && (
            <div className="flex flex-wrap items-center gap-1 rounded-full border border-white/10 p-0.5 w-fit" role="group" aria-label="Voice source">
              {([["kyutai", "Kyutai samples"], ["local", "Local"]] as const).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={pocketSource === key}
                  onClick={() => { scan.stopScan(); audition.stop(); setVisibleCount(30); setFacets({}); setPocketSource(key); }}
                  className={`min-h-11 rounded-full px-3 text-caption focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${pocketSource === key ? "bg-violet-500/20 text-violet-100" : "text-white/70 hover:text-white"}`}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
        {(saveError || errors.length > 0) && (
          <div role="alert" className="shrink-0 space-y-0.5 border-b border-white/10 px-4 py-2 text-caption text-rose-200">
            {saveError && <p>{saveError}</p>}
            {errors.map((e) => <p key={e} className="text-amber-200/80">{e}</p>)}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {(provider === "grok" || provider === "azure") && (
            <p className="px-2 pb-2 text-caption text-white/70">After adding your first voice here, the chat picker shows only added voices from this provider. You can browse the rest here anytime.</p>
          )}
          {provider === "pocket" && pocketNeedsCloning && (
            // TASK-2664: no dead upload form; point at turning cloning on.
            <div data-pocket-turn-on-cloning="" className="space-y-2 px-2 py-6 text-center text-label text-white/70">
              <p>Copying a voice from a recording needs voice cloning, which isn&apos;t on yet. It takes a free Hugging Face token.</p>
              <a href={VOICE_CLONING_SETTINGS_PATH} onClick={onClose}
                className="inline-flex min-h-11 items-center rounded-full bg-violet-500/20 px-4 text-violet-100 hover:bg-violet-500/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
                Turn on voice cloning
              </a>
            </div>
          )}
          {provider === "pocket" && pocketOn && !localMode && (
            <PocketUploadCard audition={audition} line={line} register={registerPocket} onAdded={onAdded} />
          )}
          {localMode && (
            <LocalFolderNav library={local} query={query}
              onNavigate={() => { scan.stopScan(); audition.stop(); setVisibleCount(30); }} />
          )}
          {provider === "pocket" && pocketNeedsCloning ? null : !provider ? (
            <p className="py-10 text-center text-label text-white/55">
              {!sourcesKnown ? (errors.length ? "Voice sources couldn't be loaded." : "Loading voice sources…")
                : chips.length === 0 ? "This install can't add new voices right now. Your current voices still work." : "Choose a provider to browse voices."}
            </p>
          ) : loading ? (
            <p className="flex items-center justify-center gap-2 py-10 text-label text-white/50">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading voices…
            </p>
          ) : filtered.length === 0 ? (
            localMode ? (
              local.available && !local.error && !local.loading && (
                <p className="py-6 text-center text-label text-white/45">
                  {query.trim() ? "No voices match." : local.folders.length ? "Open a folder to see its voices." : "No WAV files in this folder."}
                </p>
              )
            ) : (
            <p className="py-10 text-center text-label text-white/45">
              {azureLoading ? "Loading Azure voices…" : "No voices match."}
            </p>
            )
          ) : (
            <>
            <ul ref={listRef} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-x-2 gap-y-0.5">{/* TASK-3017: columns follow the sheet's own width, so each row keeps room for its name */}
              {shown.map((row) => (
                <AddVoiceRow
                  key={row.key}
                  row={row}
                  selected={scan.selectedKey === row.key}
                  playing={audition.playingKey === row.key}
                  loading={audition.loadingKey === row.key}
                  auditionError={audition.error?.key === row.key ? audition.error.message : null}
                  busy={busyKey === row.key}
                  onPlay={() => {
                    if (scan.scanning) scan.stopScan();
                    scan.select(row.key);
                    void audition.toggle(row.audition, line);
                  }}
                  onEngage={() => { if (scan.scanning) scan.stopScan(); }}
                  onAdd={(mode) => onAdd(row, mode)}
                  onUse={onUse ? () => void run(row, () => onUse(row)) : undefined}
                />
              ))}
            </ul>
            {visibleCount < filtered.length && (
              <button type="button" className="mx-auto mt-3 flex min-h-11 items-center rounded-md border border-cyan-300/30 px-4 text-body text-cyan-100 hover:bg-cyan-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
                onClick={() => setVisibleCount((count) => count + 30)}>
                Show more · {filtered.length - visibleCount} remaining
              </button>
            )}
            </>
          )}
        </div>
  </>;

  return <section aria-label="Add voice" data-add-voice="" className="flex min-h-0 flex-1 flex-col">{content}</section>;
}
