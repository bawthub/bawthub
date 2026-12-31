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

/** How long "pinned to X" and "X · Default" stay up. */
const SAVED_NOTE_MS = 6000;
/** "Back to X" takes the place of "Just for now": a repeat this soon is the same press again. */
const REPEAT_MS = 700;

export interface BotAvatar {
  /** The avatar `bot` should wear: the one being tried, else its pin, else the default. */
  path: string;
  pins: AvatarPins;
  /** The avatar pinned to this bot, or null. */
  pin: string | null;
  defaultPath: string;
  /** Worn instead of the pin or the default, just for now. */
  trying: string | null;
  /** "Just for now" was chosen for `trying`, so the notice stops asking. */
  settled: boolean;
  /** Just pinned here. */
  justPinned: boolean;
  /** Just made the default here. */
  justDefault: boolean;
  /** The notice about `trying` was closed or faded; what's worn stays as it is. */
  noteClosed: boolean;
  closeNote: () => void;
  /** Someone picked `path`: worn just for now, nothing saved (TASK-4992). */
  choose: (path: string) => void;
  settle: () => void;
  /** Take the pinned avatar back. A repeat of the press that settled it doesn't. */
  back: () => void;
  /** Make `path` everyone's default. */
  setDefault: (path: string) => void;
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
  const usual = pin ?? defaultPath;
  const trying = forNow && forNow !== usual ? forNow : null;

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
  const [savedNow, setSavedNow] = useState<{ as: "pin" | "default"; path: string } | null>(null);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const clearNotes = useCallback(() => { setSettledFor(null); setSavedNow(null); setClosedFor(null); }, []);
  const closeNote = useCallback(() => setClosedFor(trying), [trying]);

  // Trying ends when the view moves to another bot or closes. Hiding the
  // desktop avatar closes it too.
  useEffect(() => () => { end(bot); clearNotes(); }, [bot, end, clearNotes]);
  const hidden = useAvatarHidden() === true;
  useEffect(() => {
    if (!hidden) return;
    queueMicrotask(() => { end(bot); clearNotes(); });
  }, [hidden, bot, end, clearNotes]);
  useEffect(() => {
    if (!savedNow) return;
    const timer = setTimeout(() => setSavedNow(null), SAVED_NOTE_MS);
    return () => clearTimeout(timer);
  }, [savedNow]);

  const choose = useCallback((next: string) => {
    setSavedNow(null);
    setClosedFor(null);
    if (next !== trying) setSettledFor(null);
    // Back on the usual one, nothing is being tried: a later change of the default is followed.
    if (next === usual) end(bot);
    else wear(bot, next);
  }, [bot, trying, usual, end, wear]);

  // The bot changed its own avatar.
  useEffect(() => onAppEvent("app:avatar-model-changed", (detail) => {
    const change = parseAvatarModelChanged(detail);
    if (change?.scope !== "now" || change.bot !== bot || hidden) return;
    setSettledFor(null);
    choose(change.modelPath);
  }), [bot, hidden, choose]);

  const saveDefault = useCallback((next: string) => {
    setStoredDefault(next);
    set(AVATAR_MODEL_PREF_KEY, next);
  }, [set, setStoredDefault]);
  const setDefault = useCallback((next: string) => {
    clearNotes();
    saveDefault(next);
    end(bot);
    setSavedNow({ as: "default", path: next });
  }, [bot, clearNotes, end, saveDefault]);
  const savePin = useCallback((next: string | null) => {
    clearNotes();
    setEntry(ACCOUNT_PREF_KEYS.avatarPins, bot, next);
    end(bot);
    setSavedNow(next ? { as: "pin", path: next } : null);
  }, [bot, clearNotes, end, setEntry]);

  return {
    path, pins, pin, defaultPath, trying, choose,
    settled: trying !== null && settledFor === trying,
    justPinned: !trying && pin !== null && savedNow?.as === "pin" && savedNow.path === pin,
    // Not once the default was changed again somewhere else.
    justDefault: !trying && !pin && savedNow?.as === "default" && savedNow.path === defaultPath,
    noteClosed: trying !== null && closedFor === trying,
    closeNote,
    settle: () => { settledAt.current = performance.now(); setSettledFor(trying); },
    back: () => {
      const now = performance.now();
      if (now - settledAt.current < REPEAT_MS) settledAt.current = now;
      else end(bot);
    },
    setDefault,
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
