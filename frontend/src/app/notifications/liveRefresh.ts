"use client";

/**
 * TASK-2107: the client's one entry point for acting on live events.
 *
 * `onSystemEvent` routes durable ledger receipts (`system_event` frames,
 * relayed as SYSTEM_EVENT_WINDOW_EVENT) to handlers by `kind`. Any feature
 * that reacts to a kind (ops jobs, approvals, later health) registers here
 * instead of adding its own window listener or a poll.
 *
 * `useLiveRefresh` turns events into a coalesced refresh. A hidden tab makes
 * no requests: it remembers that something changed and refreshes once when it
 * becomes visible again. Missed events are repaired by `app:resync`, never by
 * a reconcile timer (TASK-1184).
 */
import { useCallback, useEffect, useRef } from "react";
import { onAppResync } from "../chat/stream/appResync";
import { parseSystemEvent, SYSTEM_EVENT_WINDOW_EVENT, type SystemEventReceipt } from "./systemEvents";

/** `ops_release_transition` frames, relayed by windowRelays. */
export const OPS_RELEASE_WINDOW_EVENT = "app:ops-release-transition";

/**
 * TASK-2109: `state_changed` frames, relayed by windowRelays. llm-bawt sends
 * `{topics: [...]}` when shared state moved; views refetch what they show.
 */
export const STATE_CHANGED_WINDOW_EVENT = "app:state-changed";

/** The closed `state_changed` topics (llm-bawt service/state_events.py). */
export type StateTopic =
  | "ops_jobs"
  | "ops_releases"
  | "gpu"
  | "queue_hold"
  | "approval_policies"
  | "media"
  | "schedules"
  | "maintenance_jobs"
  | "deliveries"
  // TASK-1184: an operator freeze was placed or thawed (expiry is time-based).
  | "freeze"
  // TASK-1184: an operation-catalog row was created, edited, disabled or deleted.
  | "ops_catalog"
  // TASK-3183: a catalog edit batch was proposed, decided or went stale.
  | "ops_catalog_proposals"
  // TASK-1184: a Playground artifact arrived or its mailbox state moved
  // (read, archive, trash, restore, delete, purge), from any client or bot.
  | "playground"
  // TASK-1184: a utility-model call recorded usage (inside or outside a turn).
  | "utility_usage"
  // TASK-1085: a Nextcloud Talk binding or its delivery health moved.
  | "nextcloud_talk"
  // TASK-893: a guidance proposal was approved or rejected.
  | "guidance"
  | "profile_summary"
  // TASK-1183: a server-written bell entry (ops job start/finish) was stored.
  | "notifications"
  // TASK-2664: the voice-cloning token, model download or Alba state moved.
  | "voice_cloning"
  // TASK-2532: BawtHub's scheduled release check has a new result.
  | "release_updates";

/** The topics in a relayed `state_changed` frame; empty for anything else. */
export function stateTopicsOf(detail: unknown): string[] {
  const topics = (detail as { topics?: unknown } | null)?.topics;
  return Array.isArray(topics) ? topics.filter((topic): topic is string => typeof topic === "string") : [];
}

export type SystemEventHandler = (event: SystemEventReceipt) => void;

const handlers = new Map<string, Set<SystemEventHandler>>();
let listening = false;

function route(event: Event): void {
  const receipt = parseSystemEvent((event as CustomEvent).detail);
  if (!receipt) return;
  for (const key of [receipt.kind, "*"]) {
    for (const handler of handlers.get(key) ?? []) {
      try {
        handler(receipt);
      } catch {
        // One consumer's failure must not starve the others.
      }
    }
  }
}

/** Subscribe to system events of the given kinds ("*" for all); returns the unsubscribe. */
export function onSystemEvent(kinds: readonly string[], handler: SystemEventHandler): () => void {
  if (typeof window === "undefined") return () => {};
  for (const kind of kinds) {
    let set = handlers.get(kind);
    if (!set) handlers.set(kind, (set = new Set()));
    set.add(handler);
  }
  if (!listening) {
    window.addEventListener(SYSTEM_EVENT_WINDOW_EVENT, route);
    listening = true;
  }
  return () => {
    for (const kind of kinds) {
      const set = handlers.get(kind);
      set?.delete(handler);
      if (set && set.size === 0) handlers.delete(kind);
    }
    if (listening && handlers.size === 0) {
      window.removeEventListener(SYSTEM_EVENT_WINDOW_EVENT, route);
      listening = false;
    }
  };
}

export interface LiveRefreshOptions {
  /** System event kinds that mean this view's data changed. */
  systemKinds?: readonly string[];
  /** Window events that mean this view's data changed (detail passed to `accept`). */
  windowEvents?: readonly string[];
  /** `state_changed` topics that mean this view's data changed (not filtered by `accept`). */
  stateTopics?: readonly StateTopic[];
  /** Optional filter; return false to ignore an event. */
  accept?: (detail: unknown) => boolean;
  /** Bursts within this window cause one refresh. */
  delayMs?: number;
  /**
   * Refresh on every `app:resync` (TASK-1184: connect, reconnect, wake,
   * network return). Default true: that is how a view repairs events it
   * missed, instead of a reconcile timer. False still serves a change that
   * arrived while the tab was hidden.
   */
  resync?: boolean;
  enabled?: boolean;
}

export interface LiveRefreshEnv {
  win: EventTarget;
  isVisible: () => boolean;
}

export interface LiveRefreshHandle {
  /** Signal a change from a non-event source (e.g. a store update). */
  trigger: () => void;
  dispose: () => void;
}

/**
 * Wire `refresh` to its change events: bursts coalesce into one call, and a
 * hidden tab makes no call until it is visible again. System event kinds
 * subscribe through `onSystemEvent`.
 */
export function installLiveRefresh(
  refresh: () => void,
  { systemKinds = [], windowEvents = [], stateTopics = [], accept, delayMs = 250, resync = true }: Omit<LiveRefreshOptions, "enabled">,
  { win, isVisible }: LiveRefreshEnv,
): LiveRefreshHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingWhileHidden = false;
  let disposed = false;
  const fire = () => {
    timer = null;
    if (disposed) return;
    // Hidden during the coalescing window: keep it for the return instead.
    if (!isVisible()) {
      pendingWhileHidden = true;
      return;
    }
    refresh();
  };
  const schedule = () => {
    if (!isVisible()) {
      pendingWhileHidden = true;
      return;
    }
    if (timer === null) timer = setTimeout(fire, delayMs);
  };
  const onEvent = (detail: unknown) => {
    if (accept && !accept(detail)) return;
    schedule();
  };
  // A return from hidden always reconnects the stream, so its resync is the
  // moment to serve a change that arrived while hidden.
  const onResync = () => {
    if (!resync && !pendingWhileHidden) return;
    if (isVisible()) pendingWhileHidden = false;
    schedule();
  };
  const onWindow = (event: Event) => onEvent((event as CustomEvent).detail ?? null);
  const onState = (event: Event) => {
    if (stateTopicsOf((event as CustomEvent).detail).some((topic) => stateTopics.includes(topic as StateTopic))) schedule();
  };
  const unsubscribe = systemKinds.length ? onSystemEvent(systemKinds, onEvent) : () => {};
  for (const name of windowEvents) win.addEventListener(name, onWindow);
  if (stateTopics.length) win.addEventListener(STATE_CHANGED_WINDOW_EVENT, onState);
  const offResync = onAppResync(onResync, win, { spread: true });
  return {
    trigger: () => { if (!disposed) schedule(); },
    dispose: () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
      for (const name of windowEvents) win.removeEventListener(name, onWindow);
      if (stateTopics.length) win.removeEventListener(STATE_CHANGED_WINDOW_EVENT, onState);
      offResync();
    },
  };
}

/**
 * React wrapper for `installLiveRefresh`. Returns a stable trigger for change
 * signals that aren't window events; it gets the same coalescing and deferral.
 */
export function useLiveRefresh(refresh: () => void, options: LiveRefreshOptions): () => void {
  const { systemKinds = [], windowEvents = [], stateTopics = [], accept, delayMs = 250, resync = true, enabled = true } = options;
  const refreshRef = useRef(refresh);
  const acceptRef = useRef(accept);
  const handleRef = useRef<LiveRefreshHandle | null>(null);
  const trigger = useCallback(() => handleRef.current?.trigger(), []);
  useEffect(() => {
    refreshRef.current = refresh;
    acceptRef.current = accept;
  });
  const kindsKey = systemKinds.join("\n");
  const eventsKey = windowEvents.join("\n");
  const topicsKey = stateTopics.join("\n");

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const handle = installLiveRefresh(
      () => refreshRef.current(),
      {
        systemKinds: kindsKey ? kindsKey.split("\n") : [],
        windowEvents: eventsKey ? eventsKey.split("\n") : [],
        stateTopics: topicsKey ? (topicsKey.split("\n") as StateTopic[]) : [],
        accept: (detail) => !acceptRef.current || acceptRef.current(detail),
        delayMs,
        resync,
      },
      { win: window, isVisible: () => document.visibilityState !== "hidden" },
    );
    handleRef.current = handle;
    return () => {
      handle.dispose();
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [enabled, delayMs, resync, kindsKey, eventsKey, topicsKey]);
  return trigger;
}
