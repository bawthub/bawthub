import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { useAvatarForNow } from "@/lib/avatarForNow";
import { AVATAR_MODEL_PREF_KEY, parseAvatarModelChanged } from "@/lib/avatarModelLive";
import { avatarPins, pinnedAvatar, type AvatarPins } from "@/lib/avatarPins";
import { useAvatarHidden } from "@/lib/desktopMode";
import { usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { useAppStore } from "@/lib/useAppStore";
import { DEFAULT_AVATAR_MODEL, useAvatarStore } from "../useAvatarStore";

/** How long "pinned to X" stays up. */
const PINNED_NOTE_MS = 6000;
/** "Back to X" takes the place of "Just for now": a repeat this soon is the same press again. */
const REPEAT_MS = 700;

export interface BotAvatar {
  /** The avatar `bot` should wear: the one being tried, else its pin, else the default. */
  path: string;
  pins: AvatarPins;
  /** The avatar pinned to this bot, or null. */
  pin: string | null;
  defaultPath: string;
  /** Worn instead of the pin, just for now. */
  trying: string | null;
  /** "Just for now" was chosen for `trying`, so the notice stops asking. */
  settled: boolean;
  /** The default before this view changed it. */
  undoTo: string | null;
  /** Just pinned here. */
  justPinned: boolean;
  /** The notice about `trying` was closed or faded; what's worn stays as it is. */
  noteClosed: boolean;
  closeNote: () => void;
  /** Someone picked `path`: a pinned bot tries it on, otherwise it becomes the default. */
  choose: (path: string) => void;
  settle: () => void;
  /** Take the pinned avatar back. A repeat of the press that settled it doesn't. */
  back: () => void;
  undo: () => void;
  pinTo: (path: string) => void;
  unpin: () => void;
  /** `path` is gone from this install. Returns what to show instead, if anything. */
  forget: (path: string) => string | null;
}

/** TASK-4741: which avatar the view's bot wears, and every way to change it. */
export function useBotAvatar(bot: string): BotAvatar {
  const prefs = usePreferences();
  const { set, setEntry } = prefs;
  const { availableModels: models, modelsLoaded, fetchModels } = useAvatarStore();
  // This browser's own copy stands in until the server's arrives, and may be
  // out of date (picked on another device).
  const storedDefault = useAppStore((s) => s.selectedAvatarModel);
  const setStoredDefault = useAppStore((s) => s.setSelectedAvatarModel);
  const defaultPath = prefs.get<string>(AVATAR_MODEL_PREF_KEY, "") || storedDefault || DEFAULT_AVATAR_MODEL;
  const savedPins = prefs.get<unknown>(ACCOUNT_PREF_KEYS.avatarPins, null);
  const pins = useMemo(() => avatarPins(savedPins), [savedPins]);
  const pin = pinnedAvatar(pins, bot);

  const forNow = useAvatarForNow((s) => s.byBot[bot]);
  const wear = useAvatarForNow((s) => s.wear);
  const end = useAvatarForNow((s) => s.end);
  const trying = pin && forNow && forNow !== pin ? forNow : null;

  // One this install doesn't list may have been added since: look once more,
  // then the next choice stands in. The saved choice stays as it was picked.
  const [missing, setMissing] = useState<readonly string[]>([]);
  const usable = (path: string) => !modelsLoaded || !missing.includes(path) || models.some((m) => m.path === path);
  const standIn = models.find((m) => m.path === DEFAULT_AVATAR_MODEL)?.path ?? models[0]?.path ?? DEFAULT_AVATAR_MODEL;
  const path = [trying, pin, defaultPath].find((p) => p && usable(p)) ?? standIn;
  const unlisted = modelsLoaded && !models.some((m) => m.path === path) && !missing.includes(path) ? path : null;
  useEffect(() => {
    if (!unlisted) return;
    void Promise.resolve(fetchModels(true)).then(() => setMissing((m) => [...m, unlisted]));
  }, [unlisted, fetchModels]);

  const [settledFor, setSettledFor] = useState<string | null>(null);
  const settledAt = useRef(-Infinity);
  const [changed, setChanged] = useState<{ from: string; to: string } | null>(null);
  const [pinnedNow, setPinnedNow] = useState<string | null>(null);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const clearNotes = useCallback(() => { setSettledFor(null); setChanged(null); setPinnedNow(null); setClosedFor(null); }, []);
  const closeNote = useCallback(() => { setClosedFor(trying); setChanged(null); }, [trying]);

  // Trying ends, and Undo goes, when the view moves to another bot or closes.
  // Hiding the desktop avatar closes it too.
  useEffect(() => () => { end(bot); clearNotes(); }, [bot, end, clearNotes]);
  const hidden = useAvatarHidden() === true;
  useEffect(() => {
    if (!hidden) return;
    queueMicrotask(() => { end(bot); clearNotes(); });
  }, [hidden, bot, end, clearNotes]);
  useEffect(() => {
    if (!pinnedNow) return;
    const timer = setTimeout(() => setPinnedNow(null), PINNED_NOTE_MS);
    return () => clearTimeout(timer);
  }, [pinnedNow]);

  // The bot changed its own avatar while it has one pinned.
  useEffect(() => onAppEvent("app:avatar-model-changed", (detail) => {
    const change = parseAvatarModelChanged(detail);
    if (change?.scope !== "now" || change.bot !== bot || !pin || hidden) return;
    setSettledFor(null);
    setClosedFor(null);
    wear(bot, change.modelPath);
  }), [bot, pin, hidden, wear]);

  const saveDefault = useCallback((next: string) => {
    setStoredDefault(next);
    set(AVATAR_MODEL_PREF_KEY, next);
  }, [set, setStoredDefault]);
  const choose = useCallback((next: string) => {
    setPinnedNow(null);
    setClosedFor(null);
    if (pin) {
      if (next !== trying) setSettledFor(null);
      wear(bot, next);
      return;
    }
    if (next !== defaultPath) setChanged({ from: defaultPath, to: next });
    saveDefault(next);
  }, [bot, pin, trying, defaultPath, saveDefault, wear]);
  const savePin = useCallback((next: string | null) => {
    clearNotes();
    setEntry(ACCOUNT_PREF_KEYS.avatarPins, bot, next);
    end(bot);
    setPinnedNow(next);
  }, [bot, clearNotes, end, setEntry]);

  return {
    path, pins, pin, defaultPath, trying, choose,
    settled: trying !== null && settledFor === trying,
    // Not once the default was changed again somewhere else.
    undoTo: !pin && changed?.to === defaultPath ? changed.from : null,
    justPinned: !trying && pin !== null && pinnedNow === pin,
    noteClosed: trying !== null && closedFor === trying,
    closeNote,
    settle: () => { settledAt.current = performance.now(); setSettledFor(trying); },
    back: () => {
      const now = performance.now();
      if (now - settledAt.current < REPEAT_MS) settledAt.current = now;
      else end(bot);
    },
    undo: () => { if (changed) saveDefault(changed.from); setChanged(null); },
    pinTo: savePin,
    unpin: () => savePin(null),
    forget: (gone) => {
      const next = models.find((m) => m.path !== gone)?.path ?? null;
      if (forNow === gone) end(bot);
      // The server unpins it from every bot; this one shouldn't wait for word of that.
      if (pin === gone) savePin(null);
      if (defaultPath === gone && next) saveDefault(next);
      const left = [trying, pin, defaultPath].find((p) => p && p !== gone && models.some((m) => m.path === p));
      return left ?? next;
    },
  };
}
