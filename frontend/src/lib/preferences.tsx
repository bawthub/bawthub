"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ACCOUNT_PREF_KEYS, PREFERENCE_ORDER_HEADER } from "@/lib/prefKeys";
import { useAppStore } from "@/lib/useAppStore";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { RequestError } from "@/lib/requestError";
import { randomUuid } from "@/lib/randomUuid";
import { onAppResync } from "@/lib/appResync";
import { AVATAR_MODEL_PREF_KEY, parseAvatarModelChanged } from "@/lib/avatarModelLive";
import { avatarPins } from "@/lib/avatarPins";
import { claimLegacyPreferenceOwner } from "./legacyPreferenceOwner";
import { onAppEvent } from "./appEvents";
import { readLastKnown, saveLastKnown } from "./lastKnown";
import { renamedPreference, renamedPreferences } from "./renamedBotPreferences";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PreferencesContextValue {
  /** Get a preference value. While `loading`, it is what this browser last saw. Returns defaultValue if missing. */
  get<T>(key: string, defaultValue: T): T;
  /** Set a preference value. Writes through to the server. */
  set(key: string, value: unknown): void;
  /** Remove a preference. */
  remove(key: string): void;
  /** Change ONE entry of an object-valued preference (null removes it). The
   * server merges it, so a stale local copy can't drop other entries. */
  setEntry(key: string, entry: string, value: unknown): void;
  /** Canonical server owner, not the selected-user hint; null until resolved. */
  owner: string | null;
  /** A failed/timed-out bootstrap. Loading remains true for one-shot writers. */
  loadError: boolean;
  /** Atomically import a legacy value only if this owner's key is absent. */
  initialize(key: string, value: unknown): Promise<unknown>;
  /** True until a server snapshot has loaded successfully. A failed load keeps
   * this true (and retries): one-shot "apply saved prefs / write defaults"
   * consumers must never mistake an unreachable server for an empty one. */
  loading: boolean;
}

export const PreferencesContext = createContext<PreferencesContextValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

/** Debounce period for batching multiple set() calls into one PUT. */
const FLUSH_DELAY_MS = 300;
/** Where the last loaded snapshot is kept in this browser. */
const LAST_KNOWN_NAME = "preferences";
/** The browser refuses a request that outlives its page above 64 KiB in total. */
const KEEPALIVE_MAX_BYTES = 60_000;

/** Send a write so that closing the page can't cancel it, when it is small enough. */
function sendWrite(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<Response> {
  const small = !init.body || new TextEncoder().encode(init.body).length <= KEEPALIVE_MAX_BYTES;
  return fetch(url, { ...init, keepalive: small });
}

/** Back-off before retrying a failed initial preferences load. */
const LOAD_RETRY_MS = 3000;
const LOAD_TIMEOUT_MS = 5000;
const PREFERENCES_CHANNEL_NAME = "bawthub-preferences";
const SUBJECT_HEADER = "X-BawtHub-Subject";

/** Name the selected subject (active user) whose preferences these are. The
 * server honors it only for unauthenticated requests, per its configured
 * policy; a signed-in actor always wins (server/lib/identity/subject.ts). */
function subjectHeaders(subject: string = useAppStore.getState().selectedUser): Record<string, string> {
  const value = subject.trim();
  return value && !value.includes("@") ? { [SUBJECT_HEADER]: value } : {};
}

type PreferenceSyncPayload =
  | { operation: "set"; key: string; value: unknown }
  | { operation: "remove"; key: string };

/** A local or cross-tab edit, stamped with the subject it was made for. */
type PreferenceMutation = PreferenceSyncPayload & { mutationId: string; subject: string };
type PreferenceSyncMessage =
  | (PreferenceMutation & { sourceId: string })
  | { operation: "settled"; key: string; subject: string; mutationId: string; sourceId: string };

/** Map key for per-subject bookkeeping: the same key for two subjects is two entries. */
function scopedKey(subject: string, key: string): string {
  return `${subject}\u0000${key}`;
}

/** The entries made for `subject`, keyed by plain preference key. */
function forSubject<T extends { key: string; subject: string }>(
  entries: ReadonlyMap<string, T>,
  subject: string,
): Map<string, T> {
  const out = new Map<string, T>();
  for (const entry of entries.values()) if (entry.subject === subject) out.set(entry.key, entry);
  return out;
}

/** Per-subject key revisions, keyed by plain preference key. */
function subjectRevisions(revisions: ReadonlyMap<string, number>, subject: string): Map<string, number> {
  const prefix = scopedKey(subject, "");
  const out = new Map<string, number>();
  for (const [k, v] of revisions) if (k.startsWith(prefix)) out.set(k.slice(prefix.length), v);
  return out;
}

function mergeOutstanding(
  server: Record<string, unknown>,
  remote: ReadonlyMap<string, PreferenceSyncPayload>,
  local: ReadonlyMap<string, PreferenceSyncPayload>,
): Record<string, unknown> {
  return mergePreferences(mergePreferences(server, remote), local);
}

function mergePreferences(
  server: Record<string, unknown>,
  outstanding: ReadonlyMap<string, PreferenceSyncPayload>,
): Record<string, unknown> {
  const next = { ...server };
  for (const mutation of outstanding.values()) {
    if (mutation.operation === "set") next[mutation.key] = mutation.value;
    else delete next[mutation.key];
  }
  return next;
}

/** Keys whose local view changed (edit, cross-tab message, or settled write)
 * after `revision` — i.e. after a GET snapshot was requested. */
function keysChangedSince(keyRevisions: ReadonlyMap<string, number>, revision: number): Set<string> {
  const keys = new Set<string>();
  for (const [key, keyRevision] of keyRevisions) if (keyRevision > revision) keys.add(key);
  return keys;
}

/** Apply a server snapshot without rolling back keys that changed while it was
 * in flight. Only those keys keep their current value (or absence); every
 * other key takes the server value. Dropping the whole snapshot instead left
 * the initial load empty whenever any mount-time write raced it. */
function applyRefresh(
  server: Record<string, unknown>,
  current: Record<string, unknown>,
  changedSince: ReadonlySet<string>,
): Record<string, unknown> {
  const next = { ...server };
  for (const key of changedSince) {
    if (key in current) next[key] = current[key];
    else delete next[key];
  }
  return next;
}

function shouldApplyRemote(key: string, outstanding: ReadonlyMap<string, unknown>): boolean {
  return !outstanding.has(key);
}

function acknowledgeRemote(
  remote: Map<string, { mutationId: string; sourceId: string }>,
  ack: { key: string; mutationId: string; sourceId: string },
): boolean {
  const current = remote.get(ack.key);
  if (current?.mutationId !== ack.mutationId || current.sourceId !== ack.sourceId) return false;
  remote.delete(ack.key);
  return true;
}

/**
 * What consumers may see. A snapshot loaded for another subject (the user
 * before a switch) is never shown: until the new subject's GET lands, report
 * loading with no stored values so callers use defaults.
 */
function subjectView(
  store: Record<string, unknown>,
  storeSubject: string | null,
  selectedUser: string,
  loading: boolean,
): { store: Record<string, unknown>; loading: boolean } {
  if (storeSubject !== null && storeSubject !== selectedUser) return { store: {}, loading: true };
  return { store, loading };
}

export { acknowledgeRemote, applyRefresh, keysChangedSince, mergeOutstanding, mergePreferences, scopedKey, shouldApplyRemote, subjectHeaders, subjectRevisions, subjectView, forSubject };

function isPreferenceSyncMessage(value: unknown): value is PreferenceSyncMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Partial<PreferenceSyncMessage>;
  return (
    typeof message.sourceId === "string" &&
    typeof message.mutationId === "string" &&
    typeof message.key === "string" &&
    typeof message.subject === "string" &&
    (message.operation === "set" || message.operation === "remove" || message.operation === "settled")
  );
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  // One snapshot per subject: a load or edit for one subject can never read
  // or keep another subject's values.
  // It starts from what this browser last saw, still "loading", so a page draws
  // as they left it instead of in its defaults (TASK-4753).
  const [stores, setStores] = useState<Record<string, Record<string, unknown>>>(() => {
    const subject = useAppStore.getState().selectedUser;
    const last = readLastKnown<Record<string, unknown>>(subject, LAST_KNOWN_NAME);
    return last && typeof last === "object" && !Array.isArray(last) ? { [subject]: last } : {};
  });
  const updateStore = useCallback(
    (subject: string, update: (prev: Record<string, unknown>) => Record<string, unknown>) =>
      setStores((all) => ({ ...all, [subject]: update(all[subject] ?? {}) })),
    [],
  );
  const [loading, setLoading] = useState(true);
  // The subject `store` was loaded for; null before the first snapshot.
  const [storeSubject, setStoreSubject] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [failedSubject, setFailedSubject] = useState<string | null>(null);
  const initializingRef = useRef(new Map<string, Promise<unknown>>());

  // Keep the newest local intent until its request succeeds. A second edit to
  // the same key stays queued while an earlier request is in flight.
  const pendingRef = useRef(new Map<string, PreferenceMutation>());
  const outstandingRef = useRef(new Map<string, PreferenceMutation>());
  const remoteRef = useRef(new Map<string, PreferenceMutation & { sourceId: string }>());
  const flushingRef = useRef(false);
  const batchCountRef = useRef(0);
  // Consecutive failed saves; the retry delay doubles with each (1 s to 1 min).
  const saveFailuresRef = useRef(0);
  const revisionRef = useRef(0);
  const keyRevisionRef = useRef(new Map<string, number>());
  // Record that a key's local view changed so an in-flight GET skips it.
  // Maps below are keyed by scopedKey(subject, key) so one subject's
  // unsettled edits never replay into another subject's snapshot.
  const markChanged = useCallback((subject: string, key: string) => {
    revisionRef.current++;
    keyRevisionRef.current.set(scopedKey(subject, key), revisionRef.current);
  }, []);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [syncSourceId] = useState(() => randomUuid());
  const syncChannelRef = useRef<BroadcastChannel | null>(null);

  // Load all preferences on mount and whenever the selected subject changes,
  // then refresh whenever this window regains focus. The latter keeps dev/prod
  // tabs (different origins, so no shared BroadcastChannel) from sending
  // requests with stale in-memory toggles.
  const selectedUser = useAppStore((s) => s.selectedUser);
  useEffect(() => {
    let cancelled = false;
    let loadId = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      const requestId = ++loadId;
      const revision = revisionRef.current;
      try {
        const res = await fetch("/api/preferences", {
          cache: "no-store", headers: subjectHeaders(selectedUser), signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`${res.status}`);
        const data = await res.json();
        // Only the latest GET may apply. Keys edited, broadcast, or settled
        // after it started keep their newer local value; the rest load.
        if (!cancelled && requestId === loadId &&
            data && typeof data === "object" && !Array.isArray(data) && !data.error) {
          const changed = keysChangedSince(subjectRevisions(keyRevisionRef.current, selectedUser), revision);
          const remote = forSubject(remoteRef.current, selectedUser);
          const outstanding = forSubject(outstandingRef.current, selectedUser);
          // Keys this subject changed since the GET started keep their local
          // value; everything else, including a previous subject's
          // values, comes from the server.
          updateStore(selectedUser, (prev) =>
            mergeOutstanding(applyRefresh(data as Record<string, unknown>, prev, changed), remote, outstanding),
          );
          const resolvedOwner = res.headers.get("X-BawtHub-Preference-Owner");
          // Claim once before exposing the hydrated snapshot to lazy migrations.
          claimLegacyPreferenceOwner(resolvedOwner);
          setOwner(resolvedOwner);
          setStoreSubject(selectedUser);
          setFailedSubject(null);
          setLoading(false);
        } else if (!cancelled && requestId === loadId) {
          throw new Error("Invalid preferences snapshot");
        }
      } catch (err) {
        console.warn("Failed to load preferences:", err);
        // Stay "loading" so one-shot consumers (Spotlight defaults migration,
        // bot fallback) don't treat the missing snapshot as empty and write
        // defaults over the user's saved choices. Retry until it lands.
        if (!cancelled && requestId === loadId) {
          setFailedSubject(selectedUser);
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(() => void load(), LOAD_RETRY_MS);
        }
      }
    };
    void load();
    // Another device's change lands on return via app:resync (TASK-1184);
    // open tabs of this browser already sync over the BroadcastChannel below.
    const offResync = onAppResync(() => void load(), undefined, { spread: true });
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      offResync();
    };
  }, [selectedUser, updateStore]);

  const loadedStore = !loading && storeSubject === selectedUser ? stores[selectedUser] : undefined;
  useEffect(() => {
    if (!loadedStore) return;
    // Not on every step of a slider.
    const timer = setTimeout(() => saveLastKnown(selectedUser, LAST_KNOWN_NAME, loadedStore), FLUSH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [selectedUser, loadedStore]);

  // Keep every open BawtHub tab/window on the same optimistic preference state.
  // The server remains durable authority; BroadcastChannel closes the gap before
  // another tab's next request can reuse a stale toggle value.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(PREFERENCES_CHANNEL_NAME);
    syncChannelRef.current = channel;
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (!isPreferenceSyncMessage(message) || message.sourceId === syncSourceId) return;
      const { key, subject } = message;
      const scoped = scopedKey(subject, key);
      if (message.operation === "settled") {
        if (acknowledgeRemote(remoteRef.current, { ...message, key: scoped })) markChanged(subject, key);
        return;
      }
      // An unsaved local choice wins over an incoming tab's older intent.
      if (!shouldApplyRemote(scoped, outstandingRef.current)) return;
      remoteRef.current.set(scoped, message);
      markChanged(subject, key);
      updateStore(subject, (prev) => {
        const next = { ...prev };
        if (message.operation === "set") next[key] = message.value;
        else delete next[key];
        return next;
      });
    };
    return () => {
      channel.close();
      if (syncChannelRef.current === channel) syncChannelRef.current = null;
    };
  }, [markChanged, syncSourceId, updateStore]);

  /** Per-entry writes (setEntry), one after another for each setting. */
  const entryChainRef = useRef(new Map<string, {
    tail: Promise<void>; latest: number;
    /** Per entry with a write under way: its newest write and the last value the server held. */
    unsaved: Map<string, { seq: number; saved: unknown }>;
  }>());
  // TASK-3889: an avatar picked on another device. The server sends the frame
  // only to this user's windows; an unsaved pick made here wins over it.
  useEffect(() => {
    return onAppEvent("app:avatar-model-changed", (detail) => {
      const change = parseAvatarModelChanged(detail);
      if (change?.scope === "default") {
        if (!shouldApplyRemote(scopedKey(selectedUser, AVATAR_MODEL_PREF_KEY), outstandingRef.current)) return;
        markChanged(selectedUser, AVATAR_MODEL_PREF_KEY);
        updateStore(selectedUser, (prev) => ({ ...prev, [AVATAR_MODEL_PREF_KEY]: change.modelPath }));
      }
      // TASK-4741: an avatar pinned to one bot, or unpinned from it.
      if (change?.scope === "pin") {
        const key = ACCOUNT_PREF_KEYS.avatarPins;
        if (entryChainRef.current.get(scopedKey(selectedUser, key))?.unsaved.has(change.bot)) return;
        markChanged(selectedUser, key);
        updateStore(selectedUser, (prev) => {
          const pins: Record<string, string> = { ...avatarPins(prev[key]) };
          if (change.modelPath) pins[change.bot] = change.modelPath;
          else delete pins[change.bot];
          return { ...prev, [key]: pins };
        });
      }
    });
  }, [selectedUser, markChanged, updateStore]);

  const broadcastPreference = useCallback((message: PreferenceMutation) => {
    syncChannelRef.current?.postMessage({ ...message, sourceId: syncSourceId });
  }, [syncSourceId]);

  // Send every queued edit at once: a batch holds one edit per key, so its
  // requests can't overwrite each other. Unsaved ones go back in the queue.
  const sendPending = useCallback(async (): Promise<boolean> => {
    const batch = new Map(pendingRef.current);
    pendingRef.current.clear();
    // A closing page sends this batch beside an unfinished one; the stamp lets
    // the server keep the later value whichever arrives first.
    const order = { [PREFERENCE_ORDER_HEADER]: `${syncSourceId}:${++batchCountRef.current}` };
    const settle = (scoped: string, mutation: PreferenceMutation) => {
      syncChannelRef.current?.postMessage({
        operation: "settled", key: mutation.key, subject: mutation.subject, mutationId: mutation.mutationId, sourceId: syncSourceId,
      });
      if (outstandingRef.current.get(scoped) === mutation) {
        outstandingRef.current.delete(scoped);
        markChanged(mutation.subject, mutation.key);
      }
    };
    const requeue = (key: string, mutation: PreferenceMutation) => {
      if (outstandingRef.current.get(key) === mutation && !pendingRef.current.has(key)) {
        pendingRef.current.set(key, mutation);
      }
    };
    const save = async (entries: [string, PreferenceMutation][], url: string, init: Parameters<typeof sendWrite>[1]) => {
      try {
        const res = await sendWrite(url, init);
        if (!res.ok) throw new Error(`${res.status}`);
        for (const [scoped, mutation] of entries) settle(scoped, mutation);
        return true;
      } catch (err) {
        console.warn("Failed to save preferences:", err);
        for (const [scoped, mutation] of entries) requeue(scoped, mutation);
        return false;
      }
    };
    // Each edit is saved for the subject it was made for, even if the
    // selected user has changed since.
    const setSubjects = new Set([...batch.values()].filter((m) => m.operation === "set").map((m) => m.subject));
    const saves = [...setSubjects].map((subject) => {
      const entries = [...batch].filter(([, m]) => m.operation === "set" && m.subject === subject);
      const sets = Object.fromEntries(
        entries.map(([, m]) => [m.key, (m as Extract<PreferenceMutation, { operation: "set" }>).value]),
      );
      return save(entries, "/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...order, ...subjectHeaders(subject) },
        body: JSON.stringify(sets),
      });
    });
    for (const [scoped, mutation] of batch) {
      if (mutation.operation !== "remove") continue;
      saves.push(save([[scoped, mutation]], `/api/preferences?key=${encodeURIComponent(mutation.key)}`, {
        method: "DELETE",
        headers: { ...order, ...subjectHeaders(mutation.subject) },
      }));
    }
    return (await Promise.all(saves)).every(Boolean);
  }, [markChanged, syncSourceId]);

  // Serialize batches so a delayed PUT cannot resurrect a subsequent remove
  // (or overwrite a later set on the same key).
  const flush = useCallback(async function drain() {
    if (flushingRef.current) return;
    flushingRef.current = true;
    try {
      while (pendingRef.current.size) {
        if (!await sendPending()) {
          saveFailuresRef.current += 1;
          break;
        }
        saveFailuresRef.current = 0;
      }
    } finally {
      flushingRef.current = false;
      if (pendingRef.current.size) {
        const retryMs = Math.min(1000 * 2 ** Math.max(0, saveFailuresRef.current - 1), 60_000);
        if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
        flushTimerRef.current = setTimeout(() => void drain(), retryMs);
      }
    }
  }, [sendPending]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => void flush(), FLUSH_DELAY_MS);
  }, [flush]);

  /** An edit made here: shown at once, told to other tabs, saved by the next flush. */
  const enqueue = useCallback((mutation: PreferenceMutation) => {
    const { subject, key } = mutation;
    const scoped = scopedKey(subject, key);
    markChanged(subject, key);
    outstandingRef.current.set(scoped, mutation);
    remoteRef.current.delete(scoped);
    pendingRef.current.set(scoped, mutation);
    updateStore(subject, (prev) => {
      const next = { ...prev };
      if (mutation.operation === "set") next[key] = mutation.value;
      else delete next[key];
      return next;
    });
    broadcastPreference(mutation);
  }, [broadcastPreference, markChanged, updateStore]);

  // TASK-4564: a bot's ID changed. The server has moved its saved settings; the
  // copy here moves the same way. An edit not saved yet, or on its way under the
  // old ID, is saved again under the new one.
  const renamesRef = useRef(new Map<string, string>());
  /** The setting `key` with every bot renamed since this window opened under its new ID. */
  const underNewIds = useCallback((key: string, value: unknown) => {
    for (const [from, to] of renamesRef.current) value = renamedPreference(key, value, from, to);
    return value;
  }, []);
  /** The same for one entry's name; only a per-bot setting's entries are bot IDs. */
  const entryUnderNewId = useCallback(
    (key: string, entry: string) => Object.keys(underNewIds(key, { [entry]: true }) as object)[0], [underNewIds]);
  useEffect(() => {
    return onAppEvent("app:bot-profile-changed", (detail) => {
      const { bot_id: to, renamed_from: from } = (detail ?? {}) as { bot_id?: string; renamed_from?: string };
      if (!from || !to) return;
      renamesRef.current.delete(to); // it can take back an ID it had
      renamesRef.current.set(from, to);
      updateStore(selectedUser, (prev) => {
        const next = { ...prev };
        for (const [key, value] of Object.entries(renamedPreferences(prev, from, to))) {
          if (value === undefined) delete next[key];
          else next[key] = value;
          markChanged(selectedUser, key);
        }
        return next;
      });
      let queued = false;
      for (const { subject, key, ...edit } of [...outstandingRef.current.values()]) {
        const value = edit.operation === "set" ? edit.value : null;
        for (const [name, next] of Object.entries(renamedPreferences({ [key]: value }, from, to))) {
          const base = { key: name, subject, mutationId: randomUuid() };
          enqueue(edit.operation === "remove" || next === undefined
            ? { ...base, operation: "remove" } : { ...base, operation: "set", value: next });
          queued = true;
        }
      }
      if (queued) scheduleFlush();
      // Entry writes under way look their bot's ID up again; their bookkeeping follows here.
      for (const [scoped, { unsaved }] of entryChainRef.current) {
        const write = unsaved.get(from);
        if (!write || entryUnderNewId(scoped.slice(scoped.indexOf("\u0000") + 1), from) === from) continue;
        unsaved.delete(from);
        unsaved.set(to, write);
      }
    });
  }, [selectedUser, enqueue, entryUnderNewId, markChanged, scheduleFlush, updateStore]);

  // Leaving: the page can close before the timer or a running batch is done, so
  // send what is queued now. Anything that fails is retried if the page returns.
  useEffect(() => {
    const leave = () => {
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
      if (!flushingRef.current) void flush();
      else if (pendingRef.current.size) void sendPending().then((ok) => { if (!ok) void flush(); });
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [flush, sendPending]);

  const view = useMemo(
    () => subjectView(stores[selectedUser] ?? {}, storeSubject, selectedUser, loading),
    [stores, storeSubject, selectedUser, loading],
  );

  const get = useCallback(
    <T,>(key: string, defaultValue: T): T => {
      if (key in view.store) return view.store[key] as T;
      return defaultValue;
    },
    [view.store]
  );

  const set = useCallback((key: string, value: unknown) => {
    const subject = useAppStore.getState().selectedUser;
    enqueue({ operation: "set", key, value, subject, mutationId: randomUuid() });
    scheduleFlush();
  }, [enqueue, scheduleFlush]);

  const remove = useCallback((key: string) => {
    const subject = useAppStore.getState().selectedUser;
    enqueue({ operation: "remove", key, subject, mutationId: randomUuid() });
    // Delete promptly, but behind any older in-flight write to this key.
    void flush();
  }, [enqueue, flush]);

  // TASK-3288: per-entry writes, serialized per key. Only the newest write's
  // response replaces the local map; a failed one is reported and that entry goes
  // back to what the server last held.
  const setEntry = useCallback(
    (key: string, entry: string, entryValue: unknown) => {
      const subject = useAppStore.getState().selectedUser;
      const scoped = scopedKey(subject, key);
      const applyMap = (map: Record<string, unknown>) => {
        markChanged(subject, key);
        updateStore(subject, (prev) => ({ ...prev, [key]: map }));
        const mutation: PreferenceMutation = { operation: "set", key, value: map, subject, mutationId: randomUuid() };
        broadcastPreference(mutation);
        syncChannelRef.current?.postMessage({ operation: "settled", key, subject, mutationId: mutation.mutationId, sourceId: syncSourceId });
      };
      const asMap = (value: unknown): Record<string, unknown> =>
        value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
      const entryNow = () => entryUnderNewId(key, entry);
      const show = (value: unknown) => {
        const name = entryNow();
        markChanged(subject, key);
        updateStore(subject, (prev) => {
          const map = asMap(prev[key]);
          if (value === null) delete map[name];
          else map[name] = value;
          return { ...prev, [key]: map };
        });
      };
      const chain = entryChainRef.current.get(scoped) ?? { tail: Promise.resolve(), latest: 0, unsaved: new Map() };
      const seq = ++chain.latest;
      const write = chain.unsaved.get(entryNow()) ?? { seq, saved: asMap(get(key, null))[entryNow()] ?? null };
      write.seq = seq;
      chain.unsaved.set(entryNow(), write);
      show(entryValue);
      const save = async (name: string, value: unknown) => {
        const res = await sendWrite("/api/preferences/entry", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...subjectHeaders(subject) },
          body: JSON.stringify({ key, entry: name, value }),
        });
        if (!res.ok) throw new RequestError("Couldn't save that setting, so it was put back.", res.status);
        return await res.json() as { value?: unknown };
      };
      chain.tail = chain.tail.then(async () => {
        try {
          let name = entryNow();
          let data = await save(name, entryValue);
          // Its bot was renamed while this was on its way: it may have been saved under
          // the old ID after the server moved the rest, so it is taken back and saved again.
          for (let now = entryNow(); now !== name; now = entryNow()) {
            await save(name, null);
            data = await save(now, entryValue);
            name = now;
          }
          write.saved = entryValue;
          if (seq === chain.latest && data.value && typeof data.value === "object" && !Array.isArray(data.value)) {
            applyMap(underNewIds(key, data.value) as Record<string, unknown>);
          }
        } catch (err) {
          if (write.seq === seq) show(write.saved);
          notifyRequestFailure(err, "Couldn't save that setting, so it was put back.", { dedupeKey: `preference-entry:${key}` });
        } finally {
          if (write.seq === seq) chain.unsaved.delete(entryNow());
        }
      });
      entryChainRef.current.set(scoped, chain);
    },
    [broadcastPreference, entryUnderNewId, get, markChanged, syncSourceId, underNewIds, updateStore],
  );

  const resolvedOwner = storeSubject === selectedUser && !view.loading ? owner : null;
  const initialize = useCallback((key: string, value: unknown): Promise<unknown> => {
    if (!resolvedOwner || resolvedOwner === "_anonymous") return Promise.reject(new Error("No account preference owner"));
    const subject = selectedUser;
    const scoped = scopedKey(subject, key);
    const existing = initializingRef.current.get(scoped);
    if (existing) return existing;
    const revision = revisionRef.current;
    const request = (async () => {
      const res = await fetch("/api/preferences/initialize", {
        method: "POST", signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
        headers: { "Content-Type": "application/json", ...subjectHeaders(subject) },
        body: JSON.stringify({ owner: resolvedOwner, key, value }),
      });
      if (!res.ok || res.headers.get("X-BawtHub-Preference-Owner") !== resolvedOwner) {
        throw new Error("Preference initialization failed or owner changed");
      }
      const data = await res.json() as { value: unknown };
      // A local choice made while the migration was in flight wins.
      if ((keyRevisionRef.current.get(scoped) ?? 0) <= revision &&
          !outstandingRef.current.has(scoped) && !remoteRef.current.has(scoped)) {
        markChanged(subject, key);
        updateStore(subject, (prev) => ({ ...prev, [key]: data.value }));
      }
      return data.value;
    })().finally(() => { initializingRef.current.delete(scoped); });
    initializingRef.current.set(scoped, request);
    return request;
  }, [resolvedOwner, selectedUser, markChanged, updateStore]);

  // Memoize the context value so its identity is stable across renders.
  // Without this, every render produces a fresh object literal — consumers
  // that depend on the whole `prefs` object (e.g. `useSetSelectedBot`'s
  // useCallback dep) would rebuild their callbacks every render, which then
  // re-fires effects keyed on those callbacks (SelectRouteBot) and triggers
  // "Maximum update depth exceeded" infinite loops.
  const value = useMemo<PreferencesContextValue>(
    () => ({ get, set, remove, setEntry, initialize, owner: resolvedOwner, loadError: failedSubject === selectedUser, loading: view.loading }),
    [get, set, remove, setEntry, initialize, resolvedOwner, failedSubject, selectedUser, view.loading],
  );

  return (
    <PreferencesContext.Provider value={value}>
      {children}
    </PreferencesContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/** Access the full preferences context. Returns a no-op fallback if called outside the provider (e.g. during SSR prerender). */
export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    // Return a no-op fallback for SSR / static generation where the provider isn't mounted.
    return {
      get: <T,>(_key: string, defaultValue: T) => defaultValue,
      set: () => {},
      remove: () => {},
      setEntry: () => {},
      owner: null,
      loadError: false,
      initialize: async () => { throw new Error("Preferences unavailable"); },
      loading: true,
    };
  }
  return ctx;
}

/**
 * Convenience hook for a single preference key.
 *
 * Usage:
 *   const [wrap, setWrap] = usePreference(ACCOUNT_PREF_KEYS.toolWrap, true);
 */
export function usePreference<T>(
  key: string,
  defaultValue: T
): [T, (value: T) => void] {
  const { get, set } = usePreferences();
  const value = get(key, defaultValue);
  const setValue = useCallback(
    (newValue: T) => set(key, newValue),
    [key, set]
  );
  return [value, setValue];
}
