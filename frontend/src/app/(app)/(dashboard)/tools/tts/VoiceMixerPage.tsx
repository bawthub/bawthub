"use client";

/**
 * TASK-3472: the Voice mixer page (/voice/voices/mixer), built from Nyx's
 * approved mockup. Blend 2–3 Moshi originals at any ratio, hear the mix or
 * any one voice read the Preview text, and save/edit/delete mixes. A mix is
 * blended per request on the server, so saving needs no TTS restart.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ChevronDown, Loader2, Play, Plus, Square, X } from "lucide-react";

import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { PopupShell, Notice, useSaveSection } from "@/lib/ui";
import { DefaultSpeedButton, SpeedRange } from "@/lib/ui/SpeedRange";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { asSentence } from "@/lib/asSentence";
import { useVoiceCatalog } from "@/app/chat/useChatVoiceControls";
import VoicePickerPanel from "@/app/chat/voice/VoicePickerPanel";
import VoiceRow, { useVoicePanels } from "@/app/chat/voice/VoiceRow";
import { useVoiceManagement, type VoiceManagement } from "@/app/chat/voice/useRenameVoice";
import { catalogVoiceOf, favoritesFirst, savedFavoriteKey, useVoiceFavorites } from "@/app/chat/voice/voiceTags";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import LoadError from "../_components/LoadError";
import ToolsPageShell from "../_components/ToolsPageShell";
import SectionHeader from "../settings/_components/SectionHeader";
import { useDefaultSpeed } from "./defaultSpeed";
import { createTtsSettingsApi, type MoshiVoiceConfig, type TtsVoice } from "./ttsSettingsApi";
import {
  draftFromVoice, evenShares, mixId, mixWeights, rebalance, sameDraft, TWO_VOICE_SHARES, withoutVoice, type MixDraft,
} from "./mixHelpers";
import { useMixPreview, type MixClip } from "./useMixPreview";

type Voice = TtsVoice<MoshiVoiceConfig>;

const SAMPLE_TEXT = "Morning! I had a look at the calendar, and you've got a pretty clear day.";
const COLORS = ["#7dd3fc", "#c4b5fd", "#fdba74"];
const btn = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-body font-medium disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";
const flat = `${btn} text-white/75 hover:bg-white/10 hover:text-white`;
const soft = `${btn} bg-white/5 text-white/85 hover:bg-white/10`;
const primary = `${btn} bg-emerald-700 text-white hover:bg-emerald-600`;

type Dialog =
  | { kind: "pick"; slot: number }
  | { kind: "confirm"; title: string; message: string; label: string; run: () => void }
  | { kind: "saveAs" };

/** A saved voice as the shared lists take it: the catalog's details under the saved ID and name. */
function listVoice(voice: Voice, catalog: MultiProviderVoice[]): MultiProviderVoice {
  const path = voice.config.path_on_server;
  const known = catalogVoiceOf(catalog, { provider: "moshi", id: voice.id, path });
  return {
    ...(known ?? { provider: "moshi", description: voice.config.description ?? null }), id: voice.id, name: voice.name,
    extras: { ...known?.extras, path_on_server: path } as MultiProviderVoice["extras"],
  };
}
const favoriteKeyIn = (catalog: MultiProviderVoice[]) => (voice: MultiProviderVoice) =>
  savedFavoriteKey(catalog, { provider: voice.provider, id: voice.id, path: voice.extras?.path_on_server as string | undefined });
/** Auditions from the picker or My mixes show their state on their own row, not in the main player. */
const ownRow = (key: string | null | undefined) => !!key && /^(pick|lib):/.test(key);

export default function VoiceMixerPage() {
  const backendServerUrl = useBackendServerUrl() ?? "";
  const api = useMemo(() => createTtsSettingsApi(backendServerUrl), [backendServerUrl]);
  const isAdmin = useIsAdmin();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  // Read once: later ?mix= changes come from this page's own loads.
  const [initialMix] = useState(() => params.get("mix"));
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const { voices: catalog, reloadVoices } = useVoiceCatalog(backendServerUrl || null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [base, setBase] = useState<MixDraft | null>(null);
  const [draft, setDraft] = useState<MixDraft | null>(null);
  const [text, setText] = useState(SAMPLE_TEXT);
  const [anchor, setAnchor] = useState<number[] | undefined>();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const player = useMixPreview(backendServerUrl);

  // Originals only: a mix or hand-placed file can't be an ingredient.
  const sources = useMemo(() => (voices ?? []).filter((v) => !v.config.mix && !v.config.local && !v.unavailable_reason), [voices]);
  const mixes = useMemo(() => (voices ?? []).filter((v) => v.config.mix?.length), [voices]);
  const listed = useMemo(() => (voices ?? []).map((v) => listVoice(v, catalog)), [voices, catalog]);
  // Refreshes the lists only; the open draft keeps its edits.
  const reload = useCallback(async () => {
    const [cfg] = await Promise.all([api.getConfig(), reloadVoices().catch(() => null)]);
    setVoices(cfg.providers.moshi.voices as Voice[]);
  }, [api, reloadVoices]);
  const saved = useVoiceManagement(backendServerUrl || null, listed, reload);
  const favorites = useVoiceFavorites();
  const panels = useVoicePanels();
  const nameOf = (id: string) => sources.find((v) => v.id === id)?.name ?? "Pick a voice";
  const site = useDefaultSpeed();
  const speedOf = (id: string) => (voices ?? []).find((v) => v.id === id)?.config.speed ?? null;
  // Sent with every clip: a new speed must not replay the kept one.
  const playedSpeed = (id: string) => speedOf(id) ?? site;
  const pathOf = (id: string) => sources.find((v) => v.id === id)?.config.path_on_server;

  const fresh = useCallback((): MixDraft => ({
    id: "", name: "", parts: sources.slice(0, 2).map((v, i) => ({ voiceId: v.id, share: evenShares(2)[i] })), speed: null,
  }), [sources]);

  useEffect(() => {
    if (!backendServerUrl) return;
    let live = true;
    void (async () => {
      try {
        const cfg = await api.getConfig();
        if (!live) return;
        const all = cfg.providers.moshi.voices as Voice[];
        // First draft: ?mix=<id> opens that mix, else the newest saved one, else a new mix.
        const originals = all.filter((v) => !v.config.mix && !v.config.local && !v.unavailable_reason);
        const saved = all.filter((v) => v.config.mix?.length);
        const wanted = saved.find((m) => m.id === initialMix) ?? saved[0];
        const first: MixDraft = wanted
          ? draftFromVoice(wanted, originals)
          : { id: "", name: "", parts: originals.slice(0, 2).map((v) => ({ voiceId: v.id, share: 50 })), speed: null };
        setVoices(all);
        setBase(first);
        setDraft(first);
      } catch (err) {
        if (live) setLoadError(err instanceof Error ? err : new Error("Couldn't load voices"));
      }
    })();
    return () => { live = false; };
  }, [api, backendServerUrl, initialMix, attempt]);

  const dirty = !!draft && !!base && !sameDraft(draft, base);
  const renamed = !!draft?.id && !!base && draft.name.trim().toLowerCase() !== base.name.trim().toLowerCase();
  // What's open once a delete finishes, not when it was tapped.
  const latest = useRef({ draft, dirty });
  useEffect(() => { latest.current = { draft, dirty }; });
  const load = (next: MixDraft) => {
    player.stop();
    // A picker belongs to the draft it was opened on: close it when another loads.
    setDialog((d) => (d?.kind === "pick" ? null : d));
    setBase(next);
    setDraft(next);
    setLibraryOpen(false);
    setNote(null);
    setParams(next.id ? { mix: next.id } : {}, { replace: true });
  };
  const leave = (run: () => void) => {
    if (!dirty) return run();
    setDialog({ kind: "confirm", title: "Discard changes?", message: "Your unsaved edits will be lost.", label: "Discard", run });
  };
  const edit = (patch: Partial<MixDraft>) => {
    player.stop();
    setNote(null);
    setDraft((d) => (d ? { ...d, ...patch } : d));
  };
  const setShares = (shares: number[]) => draft && edit({ parts: draft.parts.map((p, i) => ({ ...p, share: shares[i] })) });

  const ready = !!draft && draft.parts.every((p) => pathOf(p.voiceId));
  const words = text.trim();
  const mixClip = (): MixClip => ({
    key: "mix",
    body: { voice: draft!.parts[0].voiceId, text: words, mix: draft!.parts.map((p) => ({ voice: p.voiceId, weight: p.share / 100 })), speed: draft!.speed ?? site },
  });
  const soloClip = (voiceId: string): MixClip => ({ key: `solo:${voiceId}`, body: { voice: voiceId, text: words, speed: playedSpeed(voiceId) } });

  const save = async (copyName?: string) => {
    if (!draft || busy) return;
    const name = (copyName ?? draft.name).trim();
    const clash = mixes.some((m) => (copyName !== undefined || renamed || m.id !== draft.id) && m.name.toLowerCase() === name.toLowerCase());
    const problem = !name ? "Give your mix a name." : clash ? "That name is taken. Choose another." : !ready ? "Pick a voice for every slot." : null;
    if (problem) { setNote(problem); return false; }
    // A new name on a saved mix makes a new mix; the original is never overwritten under another name.
    const id = copyName !== undefined || !draft.id || renamed ? mixId(name, new Set((voices ?? []).map((v) => v.id))) : draft.id;
    const old = mixes.find((m) => m.id === id);
    setBusy(true);
    try {
      const saved = await api.putVoice<MoshiVoiceConfig>("moshi", id, {
        name, enabled: old?.enabled ?? true,
        config: { ...old?.config, speed: draft.speed ?? undefined, path_on_server: old?.config.path_on_server ?? `bawthub-mix/${id.slice(4)}.wav`, local: true, mix: mixWeights(draft.parts, pathOf) },
      });
      setVoices((list) => (list ?? []).some((v) => v.id === saved.id) ? list!.map((v) => (v.id === saved.id ? saved as Voice : v)) : [saved as Voice, ...(list ?? [])]);
      load({ ...draft, id: saved.id, name });
      // Every other voice list picks up the new or changed mix.
      void reloadVoices().catch(() => {});
      setNote("Saved. It's in your voice pickers now.");
      return true;
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Couldn't save the mix");
      return false;
    } finally { setBusy(false); }
  };

  // Rename and Delete for My mixes and the picker: the shared rules, plus
  // keeping the open mix in step.
  const manage: VoiceManagement = {
    ...saved,
    rename: async (voice, label, savedId) => {
      const name = label.trim();
      const isMix = mixes.some((m) => m.id === voice.id);
      if (isMix && mixes.some((m) => m.id !== voice.id && m.name.toLowerCase() === name.toLowerCase())) {
        throw new Error("That name is taken. Choose another.");
      }
      await saved.rename(voice, name, savedId);
      if (!isMix || base?.id !== voice.id) return;
      const was = base.name;
      setBase((b) => b && { ...b, name });
      setDraft((d) => (d && d.name === was ? { ...d, name } : d));
    },
    setSpeed: async (voice, speed, savedId) => {
      const open = latest.current.draft;
      const was = open?.id === savedId ? open.speed : speedOf(savedId);
      await saved.setSpeed(voice, speed, savedId);
      if (latest.current.draft?.id === savedId) player.stop();
      setBase((b) => (b?.id === savedId ? { ...b, speed } : b));
      // The slider follows, unless it was moved again during the save.
      setDraft((d) => (d?.id === savedId && d.speed === was ? { ...d, speed } : d));
    },
    remove: async (voice, savedId) => {
      player.stop();
      await saved.remove(voice, savedId);
      const rest = (voices ?? []).filter((v) => v.id !== voice.id);
      const left = sources.filter((v) => v.id !== voice.id);
      const open = latest.current;
      if (voice.id === open.draft?.id && open.dirty) {
        // Unsaved edits outlive the mix they started from, as a new mix.
        setBase(fresh());
        setDraft({ ...open.draft, id: "" });
        setParams({}, { replace: true });
        setNote("Mix deleted. Your edits are still here; save to keep them.");
      } else if (voice.id === open.draft?.id) {
        const next = rest.find((v) => v.config.mix?.length);
        load(next ? draftFromVoice(next, left) : fresh());
      } else {
        // Discard must not bring back a voice that's gone.
        const path = pathOf(voice.id);
        const twin = left.find((v) => v.config.path_on_server === path)?.id;
        setBase((b) => b && withoutVoice(b, voice.id, [...(twin ? [twin] : []), ...left.map((v) => v.id)]));
      }
    },
  };
  const favoriteKey = favoriteKeyIn(catalog);

  const pick = (slot: number, voiceId: string) => {
    if (!draft) return;
    const parts = draft.parts.map((p) => ({ ...p }));
    if (slot === parts.length) {
      parts.push({ voiceId, share: 33 });
      evenShares(3).forEach((s, i) => { parts[i].share = s; });
    } else {
      const at = parts.findIndex((p) => p.voiceId === voiceId);
      if (at !== -1 && at !== slot) parts[at].voiceId = parts[slot].voiceId; // swap
      parts[slot].voiceId = voiceId;
    }
    edit({ parts });
    setDialog(null);
  };
  const removeSlot = (i: number) => {
    if (!draft) return;
    const parts = draft.parts.filter((_, j) => j !== i);
    const first = Math.min(99, Math.max(1, Math.round((100 * parts[0].share) / (parts[0].share + parts[1].share))));
    edit({ parts: parts.map((p, j) => ({ ...p, share: j === 0 ? first : 100 - first })) });
  };

  if (!isAdmin) return (
    <div className="flex flex-col gap-3">
      <SectionHeader title="Voice mixer" description="Blend voices into a new one." />
      <Notice tone="info">Only an admin can mix voices.</Notice>
    </div>
  );
  if (!backendServerUrl || (!voices && !loadError)) {
    return <div className="rounded-xl border border-white/10 bg-black/25 p-6 text-body text-white/70">Loading voice mixer…</div>;
  }
  if (loadError || !draft) {
    return <LoadError what="Voices" load={{
      error: loadError ?? new Error("The voice server gave no answer."), isFetching: false,
      refetch: () => { setLoadError(null); setAttempt((n) => n + 1); },
    }} />;
  }
  if (sources.length < 2) {
    return <div className="rounded-xl border border-white/10 bg-black/25 p-6 text-body text-white/70">The mixer needs at least two Moshi voices. Add some on the Voices page first.</div>;
  }

  const triple = draft.parts.length === 3;
  const mainKey = ownRow(player.playingKey) ? null : player.playingKey;
  const mainLoading = ownRow(player.loadingKey) ? null : player.loadingKey;
  const mainError = player.error && !ownRow(player.error.key) ? player.error.message : null;
  const shownMixes = favoritesFirst(mixes.map((mix) => ({ mix, voice: listVoice(mix, catalog) })), ({ voice }) => favorites.wasStarred(favoriteKey(voice)));
  const mixState = player.loadingKey === "mix" ? "loading" : player.playingKey === "mix" ? "playing" : "idle";
  const soloVoice = player.playingKey?.startsWith("solo:") ? player.playingKey.slice(5) : null;
  const waveColor = soloVoice ? COLORS[draft.parts.findIndex((p) => p.voiceId === soloVoice)] ?? "#6ee7b7" : "#6ee7b7";
  const hint = note ?? (renamed ? `New name: saves as a new mix and keeps “${base?.name}”` : dirty ? "Unsaved changes" : draft.id ? "Saved" : "New mix");

  return (
    <ToolsPageShell className="@container/mixer" header={
      <header className="flex items-center gap-3">
        <button type="button" className={flat} onClick={() => navigate("/voice/voices")}>
          <ArrowLeft className="h-4 w-4" /> Voices
        </button>
        <h1 className="border-l border-white/15 pl-4 text-xl font-semibold text-white">Voice mixer</h1>
        <button type="button" className={`${soft} ml-auto @min-[790px]/mixer:hidden`} aria-expanded={libraryOpen}
          aria-controls="mix-library" onClick={() => setLibraryOpen((o) => !o)}>My mixes</button>
      </header>
    }>
      <DraftGuard dirty={dirty} discard={() => { if (base) load(base); }} />
      <div>
        <div className="grid items-start gap-4 @min-[790px]/mixer:grid-cols-[clamp(260px,26cqw,330px)_minmax(0,1fr)]">
          <aside id="mix-library" className={`rounded-2xl border border-white/10 bg-slate-900/70 p-3 ${libraryOpen ? "" : "hidden"} @min-[790px]/mixer:block`}>
            <div className="flex items-center justify-between px-1 pb-2">
              <h2 className="text-base font-semibold text-white">My mixes <span className="ml-1 text-caption font-normal text-white/50">{mixes.length}</span></h2>
              <button type="button" className={primary} onClick={() => leave(() => load(fresh()))}><Plus className="h-4 w-4" /> New</button>
            </div>
            {mixes.length === 0 && <p className="p-3 text-caption text-white/55">Save a mix to see it here.</p>}
            <div data-voice-list="" tabIndex={-1} className="space-y-1 outline-none">
              {shownMixes.map(({ mix, voice }) => {
                const d = draftFromVoice(mix, sources);
                const on = mix.id === draft.id;
                const key = `lib:${mix.id}`;
                const star = favoriteKey(voice);
                return (
                  <VoiceRow as="div" compact key={mix.id} {...panels.of(mix.id)} name={mix.name} provider="moshi" selected={on}
                    subline={[...d.parts.map((p) => `${nameOf(p.voiceId)} ${p.share}%`), ...(saved.inUse(voice) ? ["In use"] : [])].join(" · ")}
                    detail={
                      <span className="mt-2 flex h-1.5 gap-0.5 overflow-hidden rounded">
                        {d.parts.map((p, i) => <i key={i} style={{ flex: p.share, background: COLORS[i] }} className="rounded-sm" />)}
                      </span>
                    }
                    onSelect={() => (on ? setLibraryOpen(false) : leave(() => load(d)))}
                    play={{
                      state: player.loadingKey === key ? "loading" : player.playingKey === key ? "playing" : "idle",
                      onToggle: () => void player.toggle({ key, body: { voice: mix.id, text: words || SAMPLE_TEXT, speed: playedSpeed(mix.id) } }),
                      error: player.error?.key === key ? player.error.message : null,
                    }}
                    favorite={{ on: favorites.has(star), onToggle: () => favorites.toggle(star) }}
                    managed={{
                      savedId: mix.id, onRename: (name, id) => manage.rename(voice, name, id), onDelete: (id) => manage.remove(voice, id),
                      speed: mix.config.speed, onSpeed: (speed, id) => manage.setSpeed(voice, speed, id),
                    }}
                    deleteBlocked={saved.deleteBlocked(voice)} />
                );
              })}
            </div>
          </aside>

          <section className="relative min-w-0 rounded-2xl border border-white/10 bg-slate-900/70 px-4 pt-4 @min-[790px]/mixer:px-6 @min-[790px]/mixer:pt-5">
            {/* Controls under the picker sheet can't take focus while it's open. */}
            <div inert={dialog?.kind === "pick"}>
            <div className="mb-4 flex items-center gap-3">
              <label htmlFor="mix-name" className="text-caption text-white/65">Mix name</label>
              <input id="mix-name" value={draft.name} maxLength={54} autoComplete="off" placeholder="Name your mix"
                onChange={(e) => { setNote(null); setDraft({ ...draft, name: e.target.value }); }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void save(); }}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-white/15 bg-slate-950 px-3 text-base font-semibold text-white" />
            </div>

            <div className="@container/preview rounded-xl border border-white/10 bg-slate-950/60 p-3 @min-[520px]/mixer:p-4">
              <div className="flex items-center justify-between">
                <label htmlFor="mix-text" className="text-body font-semibold text-white">Preview text</label>
                <button type="button" className={`${flat} px-1 text-caption text-sky-200`} disabled={text === SAMPLE_TEXT}
                  onClick={() => { player.stop(); setText(SAMPLE_TEXT); }}>Use sample</button>
              </div>
              <textarea id="mix-text" rows={3} value={text} maxLength={400} placeholder="Type what you want to hear…"
                onChange={(e) => { player.stop(); setText(e.target.value); }}
                className="mb-3 mt-1 block min-h-[90px] w-full resize-y rounded-lg border border-slate-500 bg-slate-900 px-3 py-2 text-base text-white" />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button type="button" aria-label={mixState === "idle" ? "Play mix" : "Stop playback"} disabled={!ready || !words}
                  onClick={() => void player.toggle(mixClip())}
                  className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full disabled:opacity-50 @min-[520px]/mixer:h-14 @min-[520px]/mixer:w-14 ${mixState === "idle" ? "bg-emerald-900 text-emerald-300 hover:bg-emerald-800" : "bg-rose-900 text-rose-200"}`}>
                  {mixState === "loading" ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" /> : mixState === "playing" ? <Square className="h-5 w-5 fill-current" /> : <Play className="h-6 w-6 fill-current" />}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between">
                    <strong className="text-body text-white">
                      {mainLoading ? "Mixing…" : mixState === "playing" ? "Playing mix" : soloVoice ? `${nameOf(soloVoice)} solo` : "Play mix"}
                    </strong>
                    <small className="text-caption text-white/55">{mainKey && player.seconds ? `${player.seconds.toFixed(1)} s` : ""}</small>
                  </div>
                  <div aria-hidden="true" className="mt-1 flex h-8 items-center gap-px overflow-hidden @min-[520px]/mixer:h-10 @min-[520px]/mixer:gap-0.5">
                    {mainKey && player.wave.map((h, i) => (
                      <i key={i} className="min-w-0 flex-1 rounded"
                        style={{ height: `${Math.max(10, h)}%`, background: i < player.wave.length * player.progress ? "white" : waveColor, opacity: i < player.wave.length * player.progress ? 1 : 0.64 }} />
                    ))}
                  </div>
                </div>
                {/* Beside the waveform only where its 96 bars keep their width. */}
                <div className="basis-full @min-[680px]/preview:basis-64">
                  <SpeedRange sayNormal text="Mix speed" label="Mix speed" speed={draft.speed ?? site} onChange={(speed) => edit({ speed })} />
                  <div className="flex justify-end">
                    <DefaultSpeedButton speed={site} inUse={draft.speed === null} onClick={() => edit({ speed: null })} />
                  </div>
                </div>
              </div>
              {(mainError || !words) && <p role="status" className="mt-2 text-caption text-amber-200">{mainError ?? "Type something to hear, or choose Use sample."}</p>}
            </div>

            <div className="flex items-center justify-between pb-1 pt-3">
              <h2 className="text-base font-semibold text-white">Moshi voices</h2>
              {triple && <button type="button" className={`${flat} text-sky-200`} onClick={() => setShares(evenShares(3))}>Even split</button>}
            </div>
            {draft.parts.map((p, i) => {
              const solo = player.playingKey === `solo:${p.voiceId}` || player.loadingKey === `solo:${p.voiceId}`;
              const name = nameOf(p.voiceId);
              return (
                <div key={i} style={{ ["--c" as string]: COLORS[i] }}
                  className="grid grid-cols-[minmax(0,1fr)_46px_44px_44px] items-center gap-x-2 border-t border-white/10 py-2 @min-[520px]/mixer:grid-cols-[120px_minmax(0,1fr)_46px_44px_44px] @min-[520px]/mixer:py-3 @min-[940px]/mixer:grid-cols-[152px_minmax(0,1fr)_52px_44px_44px] @min-[940px]/mixer:gap-x-2.5">
                  <button type="button" aria-label={`Change ${name}`} onClick={() => setDialog({ kind: "pick", slot: i })} className={`${soft} min-w-0 justify-start px-2.5`}>
                    <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: COLORS[i] }} />
                    <span className="truncate">{name}</span>
                    <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-white/60" />
                  </button>
                  <input type="range" min={1} max={triple ? 98 : 99} value={p.share} aria-label={`${name} share`} aria-valuetext={`${p.share} percent`}
                    onPointerDown={() => setAnchor(draft.parts.map((x) => x.share))} onPointerUp={() => setAnchor(undefined)} onBlur={() => setAnchor(undefined)}
                    onChange={(e) => setShares(rebalance(draft.parts.map((x) => x.share), i, Number(e.target.value), anchor))}
                    className="col-span-full row-start-2 h-11 w-full cursor-pointer @min-[520px]/mixer:col-span-1 @min-[520px]/mixer:row-start-auto"
                    style={{ accentColor: COLORS[i], touchAction: "pan-y" }} />
                  <output className="text-right text-base font-semibold" style={{ color: COLORS[i] }}>{p.share}%</output>
                  <button type="button" aria-label={solo ? "Stop playback" : `Play ${name} solo`} disabled={!pathOf(p.voiceId) || !words}
                    onClick={() => void player.toggle(soloClip(p.voiceId))}
                    className="flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40" style={{ color: COLORS[i], background: `color-mix(in srgb, ${COLORS[i]} 12%, transparent)` }}>
                    {player.loadingKey === `solo:${p.voiceId}` ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : solo ? <Square className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
                  </button>
                  {triple
                    ? <button type="button" aria-label={`Remove ${name}`} onClick={() => removeSlot(i)} className={`${flat} w-11 px-0`}><X className="h-4 w-4" /></button>
                    : <span />}
                </div>
              );
            })}
            <div className="mb-3 mt-1 flex flex-wrap items-center justify-between gap-1.5">
              {!triple && (
                <div className="flex flex-1 gap-1 @min-[520px]/mixer:flex-none">
                  {TWO_VOICE_SHARES.map((n) => (
                    <button key={n} type="button" aria-pressed={draft.parts[0].share === n} onClick={() => setShares([n, 100 - n])}
                      className={`${btn} flex-auto px-2.5 text-caption ${draft.parts[0].share === n ? "bg-slate-600 text-white" : "bg-white/5 text-white/80 hover:bg-white/10"}`}>{n}/{100 - n}</button>
                  ))}
                </div>
              )}
              {!triple && sources.length > 2 && (
                <button type="button" className={`${flat} text-caption text-sky-200`} onClick={() => setDialog({ kind: "pick", slot: draft.parts.length })}>
                  <Plus className="h-4 w-4" /> Third voice
                </button>
              )}
            </div>

            <div className="sticky bottom-0 -mx-4 grid grid-cols-[1fr_auto_auto] items-center gap-1 rounded-b-2xl border-t border-white/10 bg-slate-900/95 px-3 py-2.5 backdrop-blur @min-[520px]/mixer:flex @min-[790px]/mixer:-mx-6 @min-[790px]/mixer:px-5">
              <small role="status" className="col-span-full min-h-5 break-words text-caption text-white/60 @min-[520px]/mixer:flex-1">{hint}</small>
              <button type="button" className={`${flat} justify-self-start`} disabled={!draft.id || busy} onClick={() => setDialog({ kind: "saveAs" })}>Save as…</button>
              <button type="button" className={flat} disabled={!dirty || busy} onClick={() => base && load(base)}>Discard</button>
              <button type="button" className={`${primary} min-w-20`} disabled={busy || (!dirty && !!draft.id)} onClick={() => void save()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : renamed ? "Save new" : "Save"}
              </button>
            </div>
            </div>
            {dialog?.kind === "pick" && (
              <MixPicker slot={dialog.slot} draft={draft} sources={sources} catalog={catalog} manage={manage} text={words || SAMPLE_TEXT}
                player={player} onPick={pick} onClose={() => { player.stop(); setDialog(null); }} />
            )}
          </section>
        </div>
      </div>

      {dialog?.kind === "confirm" && (
        <SmallDialog title={dialog.title} onClose={() => setDialog(null)}>
          <p className="my-3 break-words text-body text-white/75">{dialog.message}</p>
          <div className="flex justify-end gap-2">
            <button type="button" className={soft} onClick={() => setDialog(null)}>Cancel</button>
            <button type="button" className={`${btn} bg-rose-800 text-rose-100 hover:bg-rose-700`} onClick={() => { setDialog(null); dialog.run(); }}>{dialog.label}</button>
          </div>
        </SmallDialog>
      )}
      {dialog?.kind === "saveAs" && (
        <SaveAsDialog initial={`${draft.name.slice(0, 47)} copy`} error={note} busy={busy} onClose={() => setDialog(null)}
          onSave={async (name) => { if (await save(name)) setDialog(null); }} />
      )}
    </ToolsPageShell>
  );
}

function SmallDialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <PopupShell onClose={onClose} label={title} panelClassName="!bg-slate-800 w-[min(420px,95vw)] rounded-2xl p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-white">{title}</h2>
        <button type="button" aria-label="Close" onClick={onClose} className={`${flat} w-11 px-0`}><X className="h-4 w-4" /></button>
      </div>
      {children}
    </PopupShell>
  );
}

/** Leaving the page asks before an unsaved mix is lost. Inside the page shell, which holds the question. */
function DraftGuard(section: { dirty: boolean; discard: () => void }) {
  useSaveSection(section);
  return null;
}

function SaveAsDialog({ initial, error, busy, onClose, onSave }: { initial: string; error: string | null; busy: boolean; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(initial);
  return (
    <SmallDialog title="Save as" onClose={onClose}>
      <p className="my-3 text-body text-white/75">Keep the original and name this version.</p>
      <input autoFocus value={name} maxLength={54} aria-label="New mix name" onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !busy) onSave(name); }}
        className="min-h-11 w-full rounded-lg border border-white/15 bg-slate-950 px-3 text-base font-semibold text-white" />
      {error && <p role="status" className="mt-2 text-caption text-amber-200">{error}</p>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className={soft} onClick={onClose}>Cancel</button>
        <button type="button" className={primary} disabled={busy} onClick={() => onSave(name)}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </SmallDialog>
  );
}

/** The app's shared voice picker, narrowed to Moshi originals; auditions read the Preview text. */
function MixPicker({ slot, draft, sources, catalog, manage, text, player, onPick, onClose }: {
  slot: number; draft: MixDraft; sources: Voice[]; catalog: MultiProviderVoice[]; manage: VoiceManagement; text: string;
  player: ReturnType<typeof useMixPreview>; onPick: (slot: number, voiceId: string) => void; onClose: () => void;
}) {
  const site = useDefaultSpeed();
  const adding = slot === draft.parts.length;
  const inMix = new Set(draft.parts.map((p) => p.voiceId));
  const list: MultiProviderVoice[] = sources
    .filter((s) => !adding || !inMix.has(s.id))
    .map((s) => listVoice(s, catalog));
  const key = (id: string) => `pick:${id}`;
  const preview = {
    stateOf: (id: string) => (player.loadingKey === key(id) ? "loading" as const : player.playingKey === key(id) ? "playing" as const : "idle" as const),
    errorOf: (id: string) => (player.error?.key === key(id) ? player.error.message : null),
    toggle: (id: string) => void player.toggle({ key: key(id), body: { voice: id, text, speed: sources.find((s) => s.id === id)?.config.speed ?? site } }),
    stop: player.stop,
    available: true,
  };
  return (
    <PaneSheet onClose={onClose} label={adding ? "Third voice" : "Choose a voice"}>
      {player.error?.key.startsWith("pick:") && (
        <p role="alert" className="shrink-0 border-b border-white/10 bg-rose-500/10 px-4 py-2 text-caption text-rose-200">
          Couldn&apos;t play {list.find((v) => key(v.id) === player.error!.key)?.name ?? "that voice"}: {asSentence(player.error.message)} Tap play to try again.
        </p>
      )}
      <VoicePickerPanel listOnly ttsUp voices={list} voicesLoading={false} enabled onToggleEnabled={() => {}} volume={1}
        onVolumeChange={() => {}} speaking={false} onStop={() => {}} effectiveVoiceId={adding ? null : draft.parts[slot]?.voiceId ?? null}
        botDefaultVoice={null} defaultLabel="" hasOverride={false} onSelect={(id) => onPick(slot, id)} onUseDefault={() => {}}
        manage={manage} markInUse favoriteKey={favoriteKeyIn(catalog)}
        inUse={(v) => (inMix.has(v.id) ? `Choose a different voice for this mix before deleting ${v.name}.` : null)}
        preview={preview} onClose={onClose} pickerTitle={adding ? "Third voice" : "Choose a voice"} />
    </PaneSheet>
  );
}

/**
 * The picker opens over the mixer card, not the window: in split screen the
 * chat beside it stays visible and the list keeps the card's width (TASK-3472).
 * Escape or Back closes it and focus returns to the voice button that opened it.
 */
function PaneSheet({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useOverlayEscape(true, onClose);
  useBackClosesViewer();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "nearest" });
    return () => opener?.focus?.({ preventScroll: true });
  }, []);
  return (
    <div ref={ref} role="dialog" aria-modal="false" aria-label={label} tabIndex={-1}
      className="absolute inset-0 z-20 flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-900 text-white shadow-2xl outline-none">
      {children}
    </div>
  );
}
