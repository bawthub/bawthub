"use client";

/**
 * VoicePickerPanel — the chat voice picker popup body (TASK-1702, popup since
 * TASK-2138): availability, Speak responses + Volume, search, provider filter
 * and the grouped voice grid, plus the Add voice entry. Pure presentation:
 * ChatVoiceSection owns state and the PopupShell around it.
 *
 * Voices come from the multi-provider /v1/tts/voices catalog, so the grid is
 * grouped by provider.
 */

import React, { useMemo, useState } from "react";
import { Check, ChevronRight, Plus, Search, Square, Star, Users, Volume2, X } from "lucide-react";
import { VoiceRowActions } from "./VoiceRowActions";
import { canRenameVoice } from "./useRenameVoice";
import { useVoiceFavorites, voiceGender, voiceSpeakerSize, voiceTagLine, type VoiceGender } from "./voiceTags";
export { voiceGender } from "./voiceTags";
import { VoicePreviewButton, type VoicePreview } from "@/lib/voiceCatalog/VoicePreviewButton";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";
import { compareProviders, providerLabel } from "@/lib/ttsProviders";
import { MENU_GROUP_HEADING } from "../ComposerMenuSections";

function voiceLabel(voice: MultiProviderVoice): string {
  // Injected rows (a bot default / override not in the catalog) carry no name
  // — fall back to the id so they still read sensibly.
  return voice.name || voice.id;
}

interface VoicePickerPanelProps {
  ttsUp: boolean | null;
  /** The selected voice itself can't be spoken (TASK-1791), not the service. */
  voiceUnavailableReason?: string | null;
  voices: MultiProviderVoice[];
  voicesLoading: boolean;
  /** Whether streaming voice is turned on (the global on/off preference). */
  enabled: boolean;
  /** Flip the on/off preference (also primes the AudioContext when enabling). */
  onToggleEnabled: () => void;
  /** User volume multiplier over the server makeup gain (1 = server default). */
  volume: number;
  /** Set the user volume multiplier. */
  onVolumeChange: (value: number) => void;
  /** True while audio is actively playing/queued. */
  speaking: boolean;
  /** Stop the current turn's playback without turning voice off. */
  onStop: () => void;
  /** The voice currently in effect (override ?? bot default). */
  effectiveVoiceId: string | null;
  /** The voice the bot falls back to without an override (bot ?? global). */
  botDefaultVoice: string | null;
  /** Badge for that voice: "default" (the bot's own) or "global default". */
  defaultLabel: string;
  /** True when an override is active (effective differs from bot default). */
  hasOverride: boolean;
  onSelect: (voiceId: string) => void;
  onUseDefault: () => void;
  onRename?: (voice: MultiProviderVoice, name: string) => Promise<void>;
  /** Removes an added voice (after an inline confirm). Rejects with a reason to show. */
  onDelete?: (voice: MultiProviderVoice) => Promise<void>;
  /** Which rows offer Remove: added voices other than the default. */
  canDelete?: (voice: MultiProviderVoice) => boolean;
  /** TASK-2616: a play button on every row (the voice's fixed sample). */
  preview?: VoicePreview;
  /** Shows Add voice in place of the list. Omitted: no Add entry. */
  onAddVoice?: () => void;
  /** Closes the popup. Omitted: no close button (embedded rendering). */
  onClose?: () => void;
  /** TASK-2597: compact desktop rows for the wide chat menu's Voice column;
   *  the list scrolls within the menu's list height. */
  dense?: boolean;
  /** TASK-2863: the voice call bar has its own volume; show only the voice list. */
  listOnly?: boolean;
  /** TASK-2959: the call settings popup shows the voice list as one row with
   *  the selected voice; tapping it opens the list, and a pick closes it. */
  collapsible?: boolean;
  /** TASK-3472: a plain voice chooser (the voice mixer): this title instead
   *  of "Voice" and the service status, with search and tag filters kept. */
  pickerTitle?: string;
}

/** Desktop density: the touch-size targets shrink to desktop rows. */
const DENSE = "[&_.min-h-11]:min-h-8 [&_.min-w-11]:min-w-8 [&_.w-72]:w-full [&_.px-4]:px-3 [&_.py-3]:py-2";

export default function VoicePickerPanel({
  ttsUp,
  voiceUnavailableReason,
  voices,
  voicesLoading,
  enabled,
  onToggleEnabled,
  volume,
  onVolumeChange,
  speaking,
  onStop,
  effectiveVoiceId,
  botDefaultVoice,
  defaultLabel,
  hasOverride,
  onSelect,
  onUseDefault,
  onRename,
  onDelete,
  canDelete,
  onAddVoice,
  preview,
  onClose,
  dense = false,
  listOnly = false,
  collapsible = false,
  pickerTitle,
}: VoicePickerPanelProps) {
  const [listOpen, setListOpen] = useState(!collapsible);
  const listShown = !collapsible || listOpen;
  const pick = (voiceId: string) => { onSelect(voiceId); if (collapsible) setListOpen(false); };
  const embedded = !onClose;
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const remove = async (voice: MultiProviderVoice) => {
    if (!onDelete) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await onDelete(voice);
      setDeletingKey(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not remove voice");
    } finally { setDeleteBusy(false); }
  };
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<string | null>(null);
  // TASK-2988: narrow a long catalog by the offline scan's tags and by the
  // voices this person starred.
  const [genderFilter, setGenderFilter] = useState<VoiceGender | null>(null);
  const [speakerFilter, setSpeakerFilter] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, toggleFavorite] = useVoiceFavorites();
  // Same person shows every recording of that speaker, so it drops the search
  // text and Favorites that could hide some of them.
  const showSamePerson = (speaker: string) => { setQuery(""); setFavoritesOnly(false); setSpeakerFilter(speaker); };
  const rename = async (voice: MultiProviderVoice) => {
    if (!onRename) return;
    setRenameBusy(true);
    setRenameError(null);
    try {
      await onRename(voice, draftName);
      setEditingId(null);
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "Could not rename voice");
    } finally { setRenameBusy(false); }
  };
  const statusDot =
    ttsUp === null ? "bg-white/30" : ttsUp ? "bg-cyan-400" : "bg-amber-400";
  const statusText = voiceUnavailableReason
    ? "Selected voice unavailable"
    : ttsUp === null
      ? "Checking voice service…"
      : ttsUp
        ? "Voice service ready"
        : "Voice service offline";

  const allGroups = useMemo(() => groupVoicesByProvider(voices), [voices]);
  // A filter for a provider that has since vanished falls back to All.
  const activeProvider = providerFilter && allGroups.some((g) => g.provider === providerFilter) ? providerFilter : null;
  const groups = useMemo(
    () => groupVoicesByProvider(filterPickerVoices(voices, {
      query, provider: activeProvider, gender: genderFilter, speaker: speakerFilter,
      favorites: favoritesOnly ? favorites : null,
    })),
    [voices, query, activeProvider, genderFilter, speakerFilter, favoritesOnly, favorites],
  );
  const matchCount = groups.reduce((n, g) => n + g.voices.length, 0);

  // Only show provider headers and chips when more than one provider is present.
  const multiProvider = allGroups.length > 1;
  // TASK-2934: provider groups all start collapsed; the selected voice's
  // group shows just that voice, which expands the list when tapped. A search
  // or a single-provider chip opens every shown group.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const selectedVoice = voices.find((v) => v.id === effectiveVoiceId) ?? null;
  const narrowed = genderFilter !== null || speakerFilter !== null || favoritesOnly;
  const forceOpen = !multiProvider || query.trim() !== "" || activeProvider !== null || narrowed;
  const tagged = voices.some((v) => voiceGender(v) !== null);
  const isOpen = (provider: string) => forceOpen || (toggled[provider] ?? false);
  const resetLabel = overrideResetLabel(hasOverride, botDefaultVoice);
  const chip = (active: boolean) =>
    `min-h-11 rounded-full px-3 text-caption focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${
      active ? "border border-cyan-300/50 bg-cyan-500/15 text-cyan-50" : "border border-white/15 bg-white/5 text-white/80 hover:bg-white/10 hover:text-white"
    }`;

  const search = (
          <div className="relative w-72 max-w-full">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a voice…"
              aria-label="Find a voice"
              className="min-h-11 w-full rounded-md border border-white/15 bg-black/20 py-2 pl-8 pr-3 text-label placeholder:text-white/35 focus:border-cyan-300/50 focus:outline-none"
            />
          </div>
  );
  const providerChips = multiProvider && (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Provider">
            <button type="button" aria-pressed={activeProvider === null} onClick={() => setProviderFilter(null)} className={chip(activeProvider === null)}>
              All · {voices.length}
            </button>
            {allGroups.map((g) => (
              <button key={g.provider} type="button" aria-pressed={activeProvider === g.provider}
                onClick={() => setProviderFilter(g.provider)} className={chip(activeProvider === g.provider)}>
                {providerLabel(g.provider)} · {g.voices.length}
              </button>
            ))}
          </div>
  );
  const tagChips = (
          <div className="flex flex-wrap gap-1" role="group" aria-label="Narrow voices">
            {tagged && (["female", "male"] as const).map((g) => (
              <button key={g} type="button" aria-pressed={genderFilter === g}
                onClick={() => setGenderFilter(genderFilter === g ? null : g)} className={chip(genderFilter === g)}>
                {g === "female" ? "Female" : "Male"}
              </button>
            ))}
            <button type="button" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)} className={chip(favoritesOnly)}>
              <Star aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />Favorites · {favorites.size}
            </button>
            {speakerFilter && (
              <button type="button" aria-pressed onClick={() => setSpeakerFilter(null)} className={chip(true)} title="Show every speaker again">
                <Users aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />Same person<X aria-hidden="true" className="ml-1 inline h-3.5 w-3.5 align-[-2px]" />
              </button>
            )}
          </div>
  );
  const voiceGrid = (
    <>
      {/* Voice grid — the popup body is the one scroller. No top padding:
          rows would scroll through that gap above the sticky group header. */}
      <div className={`min-h-0 flex-1 overflow-y-auto px-2 pb-2${dense ? "" : " max-sm:overflow-visible"}`} style={dense ? { maxHeight: "clamp(10rem, calc(var(--chat-menu-h) - 24rem), 30rem)" } : undefined}>
        {voicesLoading && voices.length === 0 ? (
          <p className="py-10 text-center text-label text-white/50">Loading voices…</p>
        ) : voices.length === 0 ? (
          <p className="py-10 text-center text-label text-white/45">No voices available.</p>
        ) : matchCount === 0 ? (
          <p className="py-10 text-center text-label text-white/45">
            {favoritesOnly && favorites.size === 0 ? "No favorites yet. Tap the star on a voice to keep it here." : "No voices match."}
          </p>
        ) : (
          groups.map((group) => { const open = isOpen(group.provider); return (
            <div key={group.provider} className="pb-2">
              {multiProvider && (
                <h3 className="sticky top-0 z-10 bg-slate-900 pt-1 shadow-[0_1px_0_rgb(255_255_255/0.08)]">
                  <button type="button" aria-expanded={open}
                    disabled={forceOpen}
                    onClick={() => setToggled((t) => ({ ...t, [group.provider]: !open }))}
                    className="flex min-h-9 w-full items-center gap-1.5 rounded-md px-2 text-left text-caption uppercase tracking-wide text-white/65 hover:bg-white/5 hover:text-white/85 disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
                    <ChevronRight aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
                    <span>{providerLabel(group.provider)}</span>
                    <span className="normal-case text-white/45">· {group.voices.length}</span>
                  </button>
                </h3>
              )}
              {!open && selectedVoice && (selectedVoice.provider || "other") === group.provider && (
                <button type="button" aria-expanded={false} data-testid="collapsed-selected-voice"
                  onClick={() => setToggled((t) => ({ ...t, [group.provider]: true }))}
                  title={`Show all ${providerLabel(group.provider)} voices`}
                  className="flex min-h-11 w-full max-w-72 items-center gap-2 rounded-lg border border-cyan-300/40 bg-cyan-500/15 px-2 py-1.5 text-left text-cyan-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
                  <Check aria-hidden="true" className="h-4 w-4 flex-shrink-0 text-cyan-300" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-label">{voiceLabel(selectedVoice)}</span>
                    {selectedVoice.description && <span className="block truncate text-caption text-white/65">{selectedVoice.description}</span>}
                  </span>
                </button>
              )}
              {/* Auto-fill alone contributes one track to an intrinsic-width
                  panel. Let the rows request their space, then wrap at the frame. */}
              {open && (
              <ul className="grid max-w-full grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-x-2 gap-y-1"
                style={{ width: `calc(${group.voices.length} * 18.5rem - 0.5rem)` }}>
                {group.voices.map((voice) => {
                  const key = `${voice.provider}:${voice.id}`;
                  const selected = voice.id === effectiveVoiceId;
                  const isDefault = voice.id === botDefaultVoice;
                  return (
                    <li key={key} data-voice-id={voice.id} aria-current={selected || undefined}
                      className={`rounded-lg border ${selected ? "border-cyan-300/40 bg-cyan-500/15" : "border-transparent hover:bg-white/5"}`}>
                      <div className="flex items-center">
                        <button type="button" onClick={() => pick(voice.id)} title={voice.id} aria-pressed={selected}
                          className={`flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${selected ? "text-cyan-100" : "text-white/85"}`}>
                          <Check aria-hidden="true" className={`h-4 w-4 flex-shrink-0 ${selected ? "text-cyan-300" : "opacity-0"}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-label">{voiceLabel(voice)}</span>
                            {(voice.description || voiceTagLine(voice)) && <span className="block truncate text-caption text-white/65">{[voiceTagLine(voice), voice.description].filter(Boolean).join(" · ")}</span>}
                          </span>
                          {isDefault && <span className="flex-shrink-0 rounded-full border border-white/15 px-1.5 text-caption uppercase tracking-wide text-white/55">{defaultLabel}</span>}
                        </button>
                        {preview && <VoicePreviewButton preview={preview} voiceId={voice.id} label={voiceLabel(voice)} />}
                        <button type="button" aria-pressed={favorites.has(key)}
                          aria-label={`${favorites.has(key) ? "Unstar" : "Star"} ${voiceLabel(voice)}`} title={favorites.has(key) ? "Starred" : "Star"}
                          onClick={() => toggleFavorite(key)}
                          className={`flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:text-amber-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${favorites.has(key) ? "text-amber-300" : "text-white/40"}`}>
                          <Star aria-hidden="true" className="h-4 w-4" fill={favorites.has(key) ? "currentColor" : "none"} />
                        </button>
                        <VoiceRowActions voiceName={voiceLabel(voice)} actions={[
                          ...(voiceSpeakerSize(voice) > 1 && !speakerFilter ? [{
                            key: "people", icon: "people" as const, count: voiceSpeakerSize(voice), title: "Same person",
                            label: `Show the ${voiceSpeakerSize(voice)} recordings of the same person as ${voiceLabel(voice)}`,
                            onSelect: () => showSamePerson(String(voice.extras?.speaker)),
                          }] : []),
                          ...(onRename && canRenameVoice(voice) ? [{
                            key: "rename", icon: "rename" as const, title: "Rename", label: `Rename ${voiceLabel(voice)}`,
                            onSelect: () => { setDeletingKey(null); setEditingId(key); setDraftName(voiceLabel(voice)); setRenameError(null); },
                          }] : []),
                          ...(onDelete && canDelete?.(voice) ? [{
                            key: "remove", icon: "remove" as const, title: "Remove", label: `Remove ${voiceLabel(voice)}`,
                            onSelect: () => { setEditingId(null); setDeletingKey(key); setDeleteError(null); },
                          }] : []),
                        ]} />
                      </div>
                      {preview?.errorOf(voice.id) && (
                        <p role="alert" className="px-2 pb-1.5 text-caption text-rose-200">{preview.errorOf(voice.id)}</p>
                      )}
                      {deletingKey === key && (
                        <div role="group" aria-label={`Remove ${voiceLabel(voice)}`} className="space-y-2 border-t border-white/10 px-2 py-2">
                          <p className="text-caption text-white/80">
                            Remove {voiceLabel(voice)} from your voices? It goes for every bot.{selected ? " This chat goes back to the default voice." : ""}
                          </p>
                          {(voice.provider === "azure" || voice.provider === "grok") && (
                            <p className="text-caption text-white/60">
                              If it&apos;s your last added {providerLabel(voice.provider)} voice, this list goes back to showing every {providerLabel(voice.provider)} voice, this one included.
                            </p>
                          )}
                          <div className="flex gap-2">
                            <button type="button" disabled={deleteBusy} onClick={() => void remove(voice)}
                              className="min-h-11 rounded-md border border-rose-300/40 bg-rose-500/15 px-3 text-caption text-rose-100 hover:bg-rose-500/25 disabled:opacity-40">
                              {deleteBusy ? "Removing…" : "Remove"}
                            </button>
                            <button type="button" disabled={deleteBusy} onClick={() => setDeletingKey(null)} className="min-h-11 rounded-md px-3 text-caption text-white/70">Cancel</button>
                          </div>
                          {deleteError && <p role="alert" className="text-caption text-rose-200">{deleteError}</p>}
                        </div>
                      )}
                      {editingId === key && (
                        <form onSubmit={(e) => { e.preventDefault(); void rename(voice); }} className="space-y-2 border-t border-white/10 px-2 py-2">
                          <label className="block text-caption text-white/80">Display name
                            <input autoFocus value={draftName} onChange={(e) => setDraftName(e.target.value)} required maxLength={128}
                              className="mt-1 min-h-11 w-full rounded-md border border-white/20 bg-slate-900 px-2 text-reading focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300" />
                          </label>
                          <div className="flex gap-2">
                            <button type="submit" disabled={renameBusy} className="min-h-11 rounded-md border border-cyan-300/30 px-3 text-caption text-cyan-100 disabled:opacity-40">{renameBusy ? "Saving…" : "Save name"}</button>
                            <button type="button" disabled={renameBusy} onClick={() => setEditingId(null)} className="min-h-11 rounded-md px-3 text-caption text-white/70">Cancel</button>
                          </div>
                          {renameError && <p role="alert" className="text-caption text-rose-200">{renameError}</p>}
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
              )}
            </div>
          ); })
        )}
      </div>
    </>
  );
  const resetButton = resetLabel && (
        <button
          type="button"
          onClick={onUseDefault}
          className="min-h-11 w-full shrink-0 border-t border-white/10 px-4 text-left text-caption text-white/70 transition-colors hover:bg-white/5 hover:text-white/90"
        >
          {resetLabel}
        </button>
  );

  return (
    <section aria-label={pickerTitle ?? "Voice"} className={`flex min-h-0 flex-1 flex-col${dense ? ` ${DENSE}` : ""}`}>
      {/* Header: title, service status, Add voice, close */}
      <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-4 py-3">
        <Volume2 aria-hidden="true" className="h-4 w-4 shrink-0 text-cyan-200/80" />
        <h2 className={`text-body font-semibold${pickerTitle ? " flex-1" : ""}`}>{pickerTitle ?? "Voice"}</h2>
        {!pickerTitle && <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusDot}`} />
          <span className="truncate text-caption text-white/75">{statusText}</span>
        </span>}
        {onAddVoice && (
          <button
            type="button"
            onClick={onAddVoice}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md border border-cyan-300/35 bg-cyan-500/10 px-2.5 text-caption text-cyan-100 hover:bg-cyan-500/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            Add voice
          </button>
        )}
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close" className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      {voiceUnavailableReason ? (
        <div role="status" className="shrink-0 border-b border-white/10 px-4 py-2 text-caption leading-snug text-amber-200/80">
          {voiceUnavailableReason}
        </div>
      ) : ttsUp === false && (
        <div className="shrink-0 border-b border-white/10 px-4 py-2 text-caption leading-snug text-amber-200/80">
          The TTS service isn&apos;t reachable, so responses can&apos;t be
          spoken right now.
        </div>
      )}

      {/* Playback + find: Speak responses, Volume, search, provider chips */}
      {!listOnly && <div className={`shrink-0 space-y-2 px-4 py-3${embedded ? "" : " border-b border-white/10"}`}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex min-h-11 items-center gap-2">
            <span className="text-label text-white/90">Speak responses</span>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Toggle streaming voice"
              onClick={onToggleEnabled}
              className={`relative h-5 w-9 flex-shrink-0 rounded-full transition-colors ${
                enabled ? "bg-cyan-500/80" : "bg-white/15"
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                  enabled ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </button>
            {speaking && (
              <button
                type="button"
                onClick={onStop}
                title="Stop playback"
                aria-label="Stop playback"
                className="ml-1 inline-flex min-h-11 items-center gap-1 px-1 text-caption text-cyan-200/90 transition-colors hover:text-cyan-100"
              >
                <Square className="h-3 w-3" />
                Stop
              </button>
            )}
          </div>
          {/* Output volume — user multiplier over the server's makeup gain
              (clamped server-side to 0.5–4× the base gain). Muting is the
              switch's job; this trims loudness within the audible band. */}
          <label className="flex min-h-11 w-72 max-w-full min-w-0 items-center gap-2">
            <span className="text-label text-white/90">Volume</span>
            <input
              type="range"
              min={0.25}
              max={1.5}
              step={0.05}
              value={volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              aria-label="Voice output volume"
              className="min-w-0 flex-1 cursor-pointer accent-cyan-400"
            />
            <span className="w-10 text-right text-caption tabular-nums text-white/50">
              {Math.round(volume * 100)}%
            </span>
          </label>
          {!embedded && !collapsible && search}
          {!embedded && !collapsible && tagChips}
        </div>
        {!embedded && !collapsible && providerChips}
      </div>}
      {pickerTitle && listOnly && !embedded && (
        <div className="shrink-0 space-y-2 border-b border-white/10 px-4 py-3">
          {search}
          {tagChips}
        </div>
      )}
      {/* TASK-2616: in the chat menu, voice settings come before the list. */}
      {embedded && <>
        {resetButton}
        <div className="shrink-0 space-y-2 border-y border-white/10 px-4 py-2">
          <h3 className={MENU_GROUP_HEADING}>Voices</h3>
          {search}
          {providerChips}
          {tagChips}
        </div>
      </>}
      {collapsible && (
        <button type="button" aria-expanded={listOpen} aria-controls="voice-picker-list" data-testid="voice-row"
          onClick={() => setListOpen((o) => !o)}
          className="flex min-h-11 w-full shrink-0 items-center gap-2 border-t border-white/10 px-4 text-left hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
          <span className="text-label text-white/90">Voice</span>
          <span className="min-w-0 flex-1 truncate text-right text-label text-cyan-100">{selectedVoice ? voiceLabel(selectedVoice) : effectiveVoiceId}</span>
          <ChevronRight aria-hidden="true" className={`h-4 w-4 shrink-0 text-white/60 transition-transform ${listOpen ? "rotate-90" : ""}`} />
        </button>
      )}
      {collapsible && listShown && (
        <div className="shrink-0 space-y-2 px-4 py-2">
          {search}
          {providerChips}
          {tagChips}
        </div>
      )}
      {listShown && <div id="voice-picker-list" className="contents">{voiceGrid}</div>}
      {!embedded && listShown && resetButton}
    </section>
  );
}

/**
 * The picker's find: a provider filter plus a case-insensitive match on the
 * display name, id or description. Catalog order is kept.
 */
export function filterPickerVoices(
  voices: readonly MultiProviderVoice[],
  { query, provider, gender = null, speaker = null, favorites = null }: {
    query: string; provider: string | null;
    gender?: VoiceGender | null; speaker?: string | null; favorites?: ReadonlySet<string> | null;
  },
): MultiProviderVoice[] {
  const q = query.trim().toLowerCase();
  return voices.filter((v) =>
    (!provider || (v.provider || "other") === provider)
    && (!gender || voiceGender(v) === gender)
    && (!speaker || v.extras?.speaker === speaker)
    && (!favorites || favorites.has(`${v.provider}:${v.id}`))
    && (!q || [v.name, v.id, v.description].some((s) => s?.toLowerCase().includes(q))));
}

/**
 * Voices grouped by provider in the one provider order /tools/tts uses
 * (TASK-1762/1767); catalog order within a group. Rows the catalog doesn't
 * list (provider "other" or blank) come last.
 */
export function groupVoicesByProvider(
  voices: readonly MultiProviderVoice[],
): { provider: string; voices: MultiProviderVoice[] }[] {
  const byProvider = new Map<string, MultiProviderVoice[]>();
  for (const v of voices) {
    const p = v.provider || "other";
    const group = byProvider.get(p);
    if (group) group.push(v);
    else byProvider.set(p, [v]);
  }
  return Array.from(byProvider.entries())
    .sort(([a], [b]) => Number(a === "other") - Number(b === "other") || compareProviders(a, b))
    .map(([provider, list]) => ({ provider, voices: list }));
}

/**
 * The override reset action (TASK-1702). Always offered while an override is
 * saved: with a base voice it returns to it; without one it clears the only
 * voice, leaving the bot visibly without voice.
 */
export function overrideResetLabel(hasOverride: boolean, baseVoice: string | null): string | null {
  if (!hasOverride) return null;
  return baseVoice ? "Use default voice" : "Clear voice (no default set)";
}
