"use client";

/**
 * Voice browser (TASK-3711, was the Add voice sheet of TASK-1797): every voice
 * this install can add, grouped by provider, with one search, preview line,
 * filter row and Scan across all of them. The Voices page and the chat voice
 * menu both render this one component; each passes what differs (a back
 * button, who "Add & use" switches, provider tools).
 *
 * Hear each voice rendered by its provider, then Add (keep the current voice)
 * or Add & use (switch the bot). Each provider renders in bounded batches;
 * Scan still advances across every matching voice.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, Loader2, Radio, Search, Square } from "lucide-react";
import { facetOptions, filterAddableVoices, pocketCloneRow, visibleAddableVoices, type AddableVoice, type AddProvider, type VoiceFacetFilter } from "@/app/voiceCatalog/addableVoices";
import LocalFolderNav from "@/app/voiceCatalog/LocalFolderNav";
import { useLocalVoiceLibrary } from "@/app/voiceCatalog/useLocalVoiceLibrary";
import { auditionKey, DEFAULT_AUDITION_TEXT, MAX_AUDITION_CHARS } from "@/app/voiceCatalog/audition";
import { useVoiceAudition } from "@/app/voiceCatalog/useVoiceAudition";
import { useVoiceScan } from "@/app/voiceCatalog/useVoiceScan";
import AddVoiceRow, { type AddMode, type ManageVoice } from "./AddVoiceRow";
import PocketUploadCard from "./PocketUploadCard";
import { VOICE_CLONING_SETTINGS_PATH } from "@/app/voiceCloning/cloningApi";
import { useAddVoice, type AddedVoice, type SharedTtsConfig } from "./useAddVoice";
import { voiceActions, useVoiceManagement } from "./useRenameVoice";
import { useVoicePanels } from "./VoiceRow";
import { favoritesFirst, savedFavoriteKey, useVoiceFavorites } from "./voiceTags";
import { useVoiceCatalog } from "../useChatVoiceControls";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";

/** Compact on a mouse, a full touch target on a finger (TASK-3711: no huge desktop buttons). */
export const VOICE_CTRL = "min-h-8 pointer-coarse:min-h-11";
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";
const PILL = `${VOICE_CTRL} rounded-full border px-3 text-caption ${FOCUS}`;
export const TOOL_BUTTON = `inline-flex ${VOICE_CTRL} items-center gap-1.5 rounded-md border border-white/15 px-2.5 text-caption text-white/80 hover:bg-white/10 hover:text-white ${FOCUS}`;
const BATCH = 30;
const ORDER: readonly AddProvider[] = ["moshi", "pocket", "azure", "grok"];

export const PROVIDER_LABEL: Record<AddProvider, string> = { moshi: "Moshi", pocket: "Pocket clones", azure: "Azure", grok: "Grok" };

/** What a caller adds per provider: the card's hint and the section's tools. */
export type ProviderExtras = Partial<Record<AddProvider, { hint?: string; tools?: ReactNode }>>;

/** What the page adds to its saved voices (TASK-4958). With it, hidden voices are listed too. */
export type VoiceDetailsSource = {
  problem: (provider: AddProvider, savedId: string) => string | null;
  /** `guard`: the open editor's own "may I close?", asked before anything replaces it. `onDirty`: it has unsaved changes, so its row stays listed. */
  render: (provider: AddProvider, savedId: string, guard: DetailsGuard, onDirty: (dirty: boolean) => void) => ReactNode;
};
export type DetailsGuard = { current: (() => Promise<boolean>) | null };

export default function VoiceBrowser({ backendServerUrl, onAdded, onUse, onBack, backLabel = "Back to voices", useWith, extras = {}, details, onOpenCloning, shared, onLeave }: {
  backendServerUrl: string;
  /** Called after a save; `use` asks the caller to switch its bot to it. */
  onAdded: (added: AddedVoice, use: boolean) => Promise<void>;
  /** Switch a bot to a voice. Absent when there's no bot to switch: rows offer Add only. */
  onUse?: (row: AddableVoice) => Promise<void>;
  /** The chat menu's way back to its voice list. */
  onBack?: () => void;
  backLabel?: string;
  /** Who "Add & use" switches (a bot picker on the page, the bot's name in the menu). */
  useWith?: ReactNode;
  extras?: ProviderExtras;
  details?: VoiceDetailsSource;
  /** Already on the Voices page: open its cloning settings instead of following the link. */
  onOpenCloning?: () => void;
  /** The page's saved TTS config, so its settings windows and these rows stay one. */
  shared?: SharedTtsConfig;
  /** Before a row's link leaves for another page (the menu closes itself). */
  onLeave?: () => void;
}) {
  const { rows, markHidden, pocketIds, loadingBy, failedBy, azureLoading, errors, moshiOn, azureOn, grokOn, pocketOn, pocketNeedsCloning, unavailable, needs, sourcesKnown, add, registerPocket, savedOf, refresh, addedCount, hiddenCount } = useAddVoice(backendServerUrl, shared, { showHidden: !!details });
  const { voices: catalog, reloadVoices } = useVoiceCatalog(backendServerUrl);
  const reload = useCallback(() => Promise.all([reloadVoices(), refresh()]), [reloadVoices, refresh]);
  const manage = useVoiceManagement(backendServerUrl, catalog, reload);
  const favorites = useVoiceFavorites();
  const panels = useVoicePanels();
  const detailsGuard = useRef<(() => Promise<boolean>) | null>(null);
  const [detailsDirty, setDetailsDirty] = useState(false);
  // By saved voice, so a panel stays with it when it moves to another row (hidden, or a new path).
  const panelKey = (row: AddableVoice) => {
    const saved = savedOf(row);
    return saved ? `${row.provider}:${saved.id}` : row.key;
  };
  const panelOf = (row: AddableVoice) => {
    const { panel, onPanel } = panels.of(panelKey(row));
    return { panel, onPanel: (next: typeof panel) => {
      const mayClose = detailsGuard.current;
      if (!mayClose) onPanel(next);
      else void mayClose().then((ok) => { if (ok) onPanel(next); });
    } };
  };
  // TASK-2658: offer only sources this install can run; `unavailable` says why
  // the rest are missing. Nothing until the install's status has loaded.
  const pocketShown = pocketOn || pocketNeedsCloning;
  const offeredKey = !sourcesKnown ? "" : [moshiOn && "moshi", pocketShown && "pocket", azureOn && "azure", grokOn && "grok"].filter(Boolean).join();
  // A source that's off still lists its saved voices, so they can be renamed or removed.
  const providerKey = !sourcesKnown ? "" : ORDER.filter((p) => offeredKey.split(",").includes(p) || addedCount[p] + (hiddenCount?.[p] ?? 0) > 0).join();
  const providers = useMemo(() => providerKey.split(",").filter(Boolean) as AddProvider[], [providerKey]);
  // Pocket clones come from Kyutai's online samples or the local library (TASK-2133).
  const [pocketSource, setPocketSource] = useState<"kyutai" | "local">("kyutai");
  const localMode = providers.includes("pocket") && pocketOn && pocketSource === "local";
  const local = useLocalVoiceLibrary(backendServerUrl, localMode);
  const audition = useVoiceAudition(backendServerUrl);
  const [visible, setVisible] = useState<Partial<Record<AddProvider, number>>>({});
  const [query, setQuery] = useState("");
  const [facets, setFacets] = useState<VoiceFacetFilter>({});
  const [text, setText] = useState(DEFAULT_AUDITION_TEXT);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [cloning, setCloning] = useState(false);

  const sourceRows = useMemo(() => {
    const on = offeredKey.split(",");
    const all = !localMode ? rows
      : [...rows.filter((row) => row.provider !== "pocket"), ...local.entries.map((e) => markHidden(pocketCloneRow(e, pocketIds)))];
    // An added voice goes by its saved name, so a rename shows (and is found) here.
    return all.filter((row) => row.added || row.hidden || on.includes(row.provider))
      .map((row) => { const name = savedOf(row)?.name; return name && name !== row.label ? { ...row, label: name } : row; });
  }, [localMode, local.entries, pocketIds, markHidden, rows, offeredKey, savedOf]);
  const offered = useMemo(() => providers.flatMap((p) => filterAddableVoices(sourceRows, { provider: p, query: "" })),
    [sourceRows, providers]);
  // Facet menus list what the offered rows have, before facet filters.
  const accents = useMemo(() => facetOptions(offered, "accent"), [offered]);
  const styles = useMemo(() => facetOptions(offered, "style"), [offered]);
  const hasGender = offered.some((row) => row.gender);
  const favoriteKeyOf = useCallback((row: AddableVoice) => {
    const saved = savedOf(row);
    return saved && savedFavoriteKey(catalog, { provider: row.provider, id: saved.id, path: (saved.config as { path_on_server?: string }).path_on_server });
  }, [savedOf, catalog]);
  const { wasStarred } = favorites;
  // Starred voices lead each provider's list; the rest keep their order.
  const byProvider = useMemo(() => Object.fromEntries(providers.map((p) => [p, favoritesFirst(
    filterAddableVoices(sourceRows, { provider: p, query, ...facets }),
    (row) => { const key = favoriteKeyOf(row); return !!key && wasStarred(key); },
  )])) as Partial<Record<AddProvider, AddableVoice[]>>,
    [sourceRows, providers, query, facets, favoriteKeyOf, wasStarred]);
  const filtered = useMemo(() => providers.flatMap((p) => byProvider[p] ?? []), [providers, byProvider]);
  const line = text.trim() || DEFAULT_AUDITION_TEXT;
  // A saved voice whose source is off stays listed, but nothing tries to play it.
  const playable = useMemo(() => filtered.filter((row) => !needs[row.provider]), [filtered, needs]);
  const scan = useVoiceScan(audition, playable, line);
  const resetBrowse = () => { scan.stopScan(); setVisible({}); };
  const setFacet = (next: VoiceFacetFilter) => { resetBrowse(); setFacets((prev) => ({ ...prev, ...next })); };

  const rootRef = useRef<HTMLElement>(null);
  const jump = (p: AddProvider) => rootRef.current?.querySelector(`[data-voice-provider="${p}"]`)
    ?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  useEffect(() => {
    if (!scan.scanning || !scan.selectedKey) return;
    rootRef.current
      ?.querySelector(`[data-voice-key="${CSS.escape(scan.selectedKey)}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [scan.scanning, scan.selectedKey]);
  // A source that stops being offered takes its Scan and preview with it.
  const lastOffered = useRef(offeredKey);
  useEffect(() => {
    if (lastOffered.current === offeredKey) return;
    const dropped = lastOffered.current.split(",").some((p) => p && !offeredKey.split(",").includes(p));
    lastOffered.current = offeredKey;
    if (dropped) { scan.stopScan(); audition.stop(); }
  }, [offeredKey, scan, audition]);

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

  const manageOf = (row: AddableVoice): ManageVoice | undefined => {
    const saved = savedOf(row);
    if (!saved) return undefined;
    const config = saved.config as { path_on_server?: string; mix?: unknown[] };
    const voice: MultiProviderVoice = { id: saved.id, name: saved.name, provider: row.provider, description: null, extras: { path_on_server: config.path_on_server } };
    const star = favoriteKeyOf(row)!;
    return {
      deleteBlocked: manage.deleteBlocked(voice),
      favorite: { on: favorites.has(star), onToggle: () => favorites.toggle(star) },
      mixHref: config.mix?.length ? `/voice/voices/mixer?mix=${encodeURIComponent(saved.id)}` : undefined,
      onLeave,
      managed: voiceActions(manage, voice, saved.id),
      details: details && (() => details.render(row.provider, saved.id, detailsGuard, setDetailsDirty)),
      problem: details?.problem(row.provider, saved.id),
    };
  };

  const anyLoading = providers.some((p) => loadingBy[p]);
  // "0 voices" above a row kept for its unsaved details would be wrong; "0 matches" isn't.
  const narrowed = !!query.trim() || Object.values(facets).some(Boolean);
  const countLabel = (n: number) => narrowed ? `${n} match${n === 1 ? "" : "es"}` : `${n} voice${n === 1 ? "" : "s"}`;
  const sectionBody = (p: AddProvider) => {
    const list = byProvider[p] ?? [];
    const count = visible[p] ?? BATCH;
    const shown = visibleAddableVoices(list, count, scan.selectedKey);
    // Unsaved details live in their row: it leads the list when a filter or a shorter list would drop it.
    const editing = detailsDirty && sourceRows.find((row) => row.provider === p && panels.of(panelKey(row)).panel === "details");
    if (editing && !shown.some((row) => row.key === editing.key)) shown.unshift(editing);
    // TASK-2664: no dead upload form; point at turning cloning on.
    const turnOnCloning = p === "pocket" && pocketNeedsCloning && (
        <div data-pocket-turn-on-cloning="" className="space-y-2 px-2 py-4 text-label text-white/70">
          <p>Copying a voice from a recording needs voice cloning, which isn&apos;t on yet. It takes a free Hugging Face token.</p>
          <a href={VOICE_CLONING_SETTINGS_PATH} onClick={(e) => { if (onOpenCloning) { e.preventDefault(); onOpenCloning(); } else onBack?.(); }}
            className={`inline-flex ${VOICE_CTRL} items-center rounded-full bg-violet-500/20 px-4 text-violet-100 hover:bg-violet-500/30 ${FOCUS}`}>
            Turn on voice cloning
          </a>
        </div>
    );
    if (turnOnCloning && list.length === 0) return turnOnCloning;
    const pocketLocal = p === "pocket" && localMode;
    return <>
      {turnOnCloning}
      {((p === "grok" && grokOn) || (p === "azure" && azureOn)) && (
        <p className="px-2 pb-1 text-caption text-white/55">After adding your first voice here, the chat picker shows only added voices from this provider. You can browse the rest here anytime.</p>
      )}
      {p === "pocket" && cloning && (
        <PocketUploadCard audition={audition} line={line} register={registerPocket} onAdded={onAdded} />
      )}
      {pocketLocal && (
        <LocalFolderNav library={local} query={query} onNavigate={() => { scan.stopScan(); audition.stop(); setVisible((v) => ({ ...v, pocket: BATCH })); }} />
      )}
      {(pocketLocal ? local.loading && list.length === 0 && local.folders.length === 0 : loadingBy[p]) ? (
        <p className="flex items-center gap-2 px-2 py-4 text-label text-white/50">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading voices…
        </p>
      ) : shown.length === 0 ? (
        pocketLocal ? (
          local.available && !local.error && !local.loading && (
            <p className="px-2 py-3 text-label text-white/45">
              {query.trim() ? "No voices match." : local.folders.length ? "Open a folder to see its voices." : "No WAV files in this folder."}
            </p>
          )
        ) : <p className="px-2 py-3 text-label text-white/45">{p === "azure" && azureLoading ? "Loading Azure voices…"
          : failedBy[p] && !rows.some((row) => row.provider === p) ? "Couldn't load these voices." : "No voices match."}</p>
      ) : (
        <>
          {/* TASK-3017: columns follow the browser's own width, so each row keeps room for its name. */}
          <ul data-voice-list="" tabIndex={-1} className="grid items-start outline-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-x-2 gap-y-0.5">
            {shown.map((row) => (
              <AddVoiceRow
                key={row.key}
                row={row}
                unavailable={needs[row.provider]}
                selected={scan.selectedKey === row.key}
                playing={audition.playingKey === auditionKey(row.audition)}
                loading={audition.loadingKey === auditionKey(row.audition)}
                auditionError={audition.error?.key === auditionKey(row.audition) ? audition.error.message : null}
                busy={busyKey === row.key}
                onPlay={() => {
                  if (scan.scanning) scan.stopScan();
                  scan.select(row.key);
                  void audition.toggle(row.audition, line);
                }}
                onEngage={() => { if (scan.scanning) scan.stopScan(); }}
                onAdd={(mode) => onAdd(row, mode)}
                manage={manageOf(row)}
                {...panelOf(row)}
                onUse={onUse ? () => void run(row, () => onUse(row)) : undefined}
              />
            ))}
          </ul>
          {count < list.length && (
            <button type="button" className={`mx-auto mt-2 flex ${VOICE_CTRL} items-center rounded-md border border-cyan-300/30 px-4 text-label text-cyan-100 hover:bg-cyan-500/10 ${FOCUS}`}
              onClick={() => setVisible((v) => ({ ...v, [p]: count + BATCH }))}>
              Show more · {list.length - count} remaining
            </button>
          )}
        </>
      )}
    </>;
  };

  return (
    <section ref={rootRef} aria-label="Voices" data-voice-browser="" className="flex min-w-0 flex-col gap-3">
      {onBack && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={onBack} aria-label={backLabel} title={backLabel}
            className={`-ml-1 flex ${VOICE_CTRL} min-w-8 items-center justify-center rounded-md text-white/75 hover:bg-white/10 hover:text-white pointer-coarse:min-w-11 ${FOCUS}`}>
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h2 className="text-body font-semibold">Voices</h2>
        </div>
      )}

      {providers.length > 0 && (
        <div className="@container">
        <nav aria-label="Providers" className="grid grid-cols-2 gap-2 @[48rem]:grid-cols-4">
          {providers.map((p) => (
            <button key={p} type="button" onClick={() => jump(p)}
              className={`flex min-w-0 items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-left hover:bg-white/[0.06] ${FOCUS}`}>
              <span className="min-w-0 flex-1">
                <span className="block text-label font-semibold text-white/90">{PROVIDER_LABEL[p]} <span className="font-normal text-white/55">· {addedCount[p]} added</span></span>
                {extras[p]?.hint && <span className="block text-caption text-white/55">{extras[p]?.hint}</span>}
              </span>
              <ArrowDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-cyan-300/80" />
            </button>
          ))}
        </nav>
        </div>
      )}

      <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="text-body font-semibold">Add voice</h3>
          <span className="flex-1 whitespace-nowrap text-caption text-white/60">
            {!sourcesKnown ? (errors.length ? "" : "Loading…") : countLabel(filtered.length)}{anyLoading && sourcesKnown ? " · loading more" : ""}
          </span>
          {useWith}
          <button
            type="button"
            disabled={!scan.scanning && playable.length === 0}
            onClick={() => (scan.scanning ? scan.stopScan() : void scan.startScan())}
            aria-pressed={scan.scanning}
            className={`inline-flex ${VOICE_CTRL} items-center gap-1.5 rounded-md border px-2.5 text-caption ${FOCUS} disabled:opacity-40 ${
              scan.scanning ? "border-rose-300/40 bg-rose-500/15 text-rose-100" : "border-cyan-300/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20"
            }`}
          >
            {scan.scanning ? <><Square className="h-3 w-3" /> Stop</> : <><Radio className="h-3.5 w-3.5" /> Scan</>}
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="relative min-w-[12rem] flex-[1_1_14rem]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" />
            <input
              type="search"
              value={query}
              onChange={(e) => { resetBrowse(); setQuery(e.target.value); }}
              placeholder="Search voices…"
              aria-label="Search voices"
              className={`w-full ${VOICE_CTRL} rounded-md border border-white/15 bg-black/20 pl-8 pr-3 text-label placeholder:text-white/35 focus:border-cyan-300/50 focus:outline-none`}
            />
          </div>
          <label className="block min-w-[12rem] flex-[1_1_16rem] text-caption text-white/50">
            Preview line
            <input
              value={text}
              maxLength={MAX_AUDITION_CHARS}
              onChange={(e) => setText(e.target.value)}
              className={`mt-1 w-full ${VOICE_CTRL} rounded-md border border-white/15 bg-black/20 px-2.5 text-caption text-white/85 focus:border-cyan-300/50 focus:outline-none`}
            />
          </label>
          {offered.length > 0 && (
            <div data-voice-facets="" className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter voices">
              {hasGender && (["female", "male"] as const).map((g) => (
                <button key={g} type="button" aria-pressed={facets.gender === g}
                  onClick={() => setFacet({ gender: facets.gender === g ? undefined : g })}
                  className={`${PILL} ${facets.gender === g ? "border-cyan-300/40 bg-cyan-500/15 text-cyan-50" : "border-white/10 text-white/70 hover:text-white"}`}>
                  {g === "female" ? "Female" : "Male"}
                </button>
              ))}
              <button type="button" aria-pressed={!!facets.addedOnly}
                onClick={() => setFacet({ addedOnly: !facets.addedOnly })}
                className={`${PILL} ${facets.addedOnly ? "border-emerald-300/40 bg-emerald-500/15 text-emerald-50" : "border-white/10 text-white/70 hover:text-white"}`}>
                Added
              </button>
              {accents.length > 1 && (
                <select aria-label="Accent" value={facets.accent ?? ""} onChange={(e) => setFacet({ accent: e.target.value || undefined })}
                  className={`${PILL} max-w-[11rem] border-white/10 bg-black/20 text-white/80 focus:border-cyan-300/50 focus:outline-none`}>
                  <option value="">Any accent</option>
                  {accents.map((a) => <option key={a.value} value={a.value}>{a.value} ({a.count})</option>)}
                </select>
              )}
              {styles.length > 1 && (
                <select aria-label="Style" value={facets.style ?? ""} onChange={(e) => setFacet({ style: e.target.value || undefined })}
                  className={`${PILL} max-w-[11rem] border-white/10 bg-black/20 text-white/80 focus:border-cyan-300/50 focus:outline-none`}>
                  <option value="">Any style</option>
                  {styles.map((st) => <option key={st.value} value={st.value}>{st.value} ({st.count})</option>)}
                </select>
              )}
            </div>
          )}
        </div>
        {unavailable.length > 0 && (
          <ul data-add-voice-unavailable="" className="space-y-0.5 text-caption leading-snug text-white/55">
            {unavailable.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        )}
      </div>

      {(saveError || errors.length > 0) && (
        <div role="alert" className="space-y-0.5 px-1 text-caption text-rose-200">
          {saveError && <p>{saveError}</p>}
          {errors.map((e) => <p key={e} className="text-amber-200/80">{e}</p>)}
        </div>
      )}

      {providers.length === 0 ? (
        <p className="py-8 text-center text-label text-white/55">
          {!sourcesKnown ? (errors.length ? "Voice sources couldn't be loaded." : "Loading voice sources…")
            : "This install can't add new voices right now. Your current voices still work."}
        </p>
      ) : providers.map((p) => (
        <section key={p} data-voice-provider={p} aria-label={PROVIDER_LABEL[p]} className="min-w-0 scroll-mt-2">
          <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-white/10 px-1 pb-1.5">
            <h3 className="text-body font-semibold">{PROVIDER_LABEL[p]}</h3>
            <span className="flex-1 whitespace-nowrap text-caption text-white/55">
              {loadingBy[p] ? "loading" : countLabel((byProvider[p] ?? []).length)}
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              {p === "pocket" && pocketOn && (
                <>
                  <span className="flex items-center gap-0.5 rounded-full border border-white/10 p-0.5" role="group" aria-label="Voice source">
                    {([["kyutai", "Kyutai samples"], ["local", "Local"]] as const).map(([key, label]) => (
                      <button key={key} type="button" aria-pressed={pocketSource === key}
                        onClick={() => { scan.stopScan(); audition.stop(); setVisible((v) => ({ ...v, pocket: BATCH })); setPocketSource(key); }}
                        className={`${VOICE_CTRL} rounded-full px-2.5 text-caption ${FOCUS} ${pocketSource === key ? "bg-violet-500/20 text-violet-100" : "text-white/70 hover:text-white"}`}>
                        {label}
                      </button>
                    ))}
                  </span>
                  <button type="button" aria-expanded={cloning} onClick={() => setCloning((v) => !v)} className={TOOL_BUTTON}>Clone voice</button>
                </>
              )}
              {extras[p]?.tools}
            </span>
          </div>
          {sectionBody(p)}
        </section>
      ))}
    </section>
  );
}
