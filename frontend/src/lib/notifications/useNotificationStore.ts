"use client";

import { create } from "zustand";
import { compareEventIds, type SystemEventReceipt, type SystemHistoryStatus } from "./systemEvents";
import type { OpsJob } from "../opsApi";
import { persistNotification } from "./persistNotification";
import { botMessagesOn, subscribeBotMessages } from "./botMessages";

/** Live notices plus a bounded, append-only history for this page visit.
 * Dismiss/expiry affects the live notices, never the history. This is separate
 * from the durable, DB-backed notification bell unless a caller opts in.
 */
export type NotificationTone = "info" | "success" | "warning" | "error";

export type NotificationAction = { label: string; onClick: () => void; href?: never }
  | { label: string; href: string; onClick?: never };

/** Bot→bot message lifecycle (TASK-1106). One delivery = one notice whose
 * relay phase advances in place; the toast draws both bots + direction from it.
 * `message`/`title` stay the accessible text and the event-log copy. */
export type RelayPhase = "queued" | "sending" | "working" | "handoff" | "sent" | "stopped" | "uncertain" | "failed" | "cancelled";

/** User-facing only: who → whom and where it is. Transport detail (ids,
 *  attempts, delivery mode, errors) stays in `message` for the event log. */
export interface NotificationRelay {
  from: string;
  to: string;
  kind?: "model-switch";
  phase: RelayPhase;
  deliveryId?: string;
  retryOfDeliveryId?: string;
  reason?: string;
  attemptCount?: number;
  nextRetryAt?: string;
  deliveryMode?: string;
  replyMode?: "async" | "waited";
  retryable?: boolean;
  /** phase "failed": the target had the message; its turn failed. */
  failedAfterStart?: boolean;
}

export interface NotifyOptions {
  title?: string;
  relay?: NotificationRelay;
  tone?: NotificationTone;
  /** Live notice lifetime; null stays active until dismissed. History remains. */
  durationMs?: number | null;
  action?: NotificationAction;
  /** Coalesce repeats: one live notice and ONE Events row, updated in place
   * (latest text/time, count bumped) instead of a row per occurrence (TASK-3708).
   * `replace` lifecycle transitions still get their own Events receipt. */
  dedupeKey?: string;
  /** A lifecycle transition, not another occurrence: keep the live count. */
  replace?: boolean;
  /** Record in Events without a duplicate toast when another live UI owns it. */
  historyOnly?: boolean;
  source?: string;
  /** Also write this occurrence to the DB bell when user + bot are available. */
  persist?: boolean;
  /** Optional explicit scope; otherwise use the current app selection. */
  entityId?: string;
  botId?: string;
}

export interface Notification {
  id: string;
  message: string;
  title?: string;
  relay?: NotificationRelay;
  tone: NotificationTone;
  durationMs: number | null;
  action?: NotificationAction;
  dedupeKey?: string;
  source?: string;
  persist?: boolean;
  createdAt: number;
  count: number;
  /** TASK-1745: the durable ledger's immutable event id; the dedupe key. */
  serverEventId?: string;
  /** TASK-3708: hydrated from a persisted (toast-type) bell row; scoped per user. */
  persistedRowId?: string;
}

/** A persisted bell row as GET /api/notifications returns it. */
export interface PersistedToastRow {
  id: string;
  botId: string;
  /** `toast-<dedupeKey or notice id>`: names the notice that wrote the row. */
  turnId?: string;
  title: string;
  body: string | null;
  createdAt: string;
  metadata: Record<string, unknown> | null;
}

export interface NotificationEvent extends Notification {
  /** Unique, ordered receipt even when one live notification is updated. */
  sequence: number;
}

export const DEFAULT_DURATION_MS: Record<NotificationTone, number> = {
  info: 5000,
  success: 4000,
  warning: 8000,
  error: 10000,
};
/** A notice with a button stays long enough to read it and reach the button. */
const ACTION_DURATION_MS = 10000;
const defaultDuration = (tone: NotificationTone, action?: NotificationAction): number => (
  action ? Math.max(ACTION_DURATION_MS, DEFAULT_DURATION_MS[tone]) : DEFAULT_DURATION_MS[tone]
);
export const MAX_NOTIFICATION_HISTORY = 200;
const MAX_STACK = 5;
/** TASK-3886: how long new bot pills stay off the menu bar after a swipe cleared them. */
export const RELAY_QUIET_MS = 5000;
let seq = 0;
let eventSeq = 0;
const nextId = (): string => `ntf-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** Sources whose live notice another UI owns; Events still records them.
 *  ops: the ops banner. delivery: relay pills + avatar pulses from
 *  unifiedInterBotDeliveryHandler. approval: the approval cards (TASK-1786). */
const HISTORY_ONLY_SOURCES = new Set(["ops", "delivery", "approval"]);

/** TASK-1743 poll copy of an ops job: replaced by the ledger once it reads, and per-user. */
const isOpsFallback = (event: Notification): boolean => !event.serverEventId && event.source === "ops";

function systemEventNotification(event: SystemEventReceipt): Notification {
  const createdAt = Date.parse(event.created_at);
  const action = event.action_href ? { label: "Details", href: event.action_href } : undefined;
  return {
    id: `sys-${event.id}`,
    message: event.summary,
    tone: event.tone,
    durationMs: defaultDuration(event.tone, action),
    action,
    source: event.source,
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    count: 1,
    serverEventId: event.id,
    dedupeKey: event.subject_type === "ops_job" && event.subject_id ? `ops-job:${event.subject_id}` : undefined,
  };
}

function appendEvent(history: NotificationEvent[], notification: Notification): NotificationEvent[] {
  return [...history, { ...notification, sequence: ++eventSeq }].slice(-MAX_NOTIFICATION_HISTORY);
}

/** A dedupeKey occurrence replaces its earlier Events row (moved to the end, as newest). */
function upsertEvent(history: NotificationEvent[], notification: Notification): NotificationEvent[] {
  const key = notification.dedupeKey;
  const rest = key ? history.filter((event) => event.dedupeKey !== key) : history;
  return appendEvent(rest, notification);
}

/** With bot messages switched off no bot pill shows (TASK-3897). Just after a
 * swipe a problem (failed, stopped, uncertain) still does. */
const isQuietRelay = (n: Notification, until: number): boolean => (
  !!n.relay && (!botMessagesOn() || (n.tone !== "warning" && n.tone !== "error" && n.createdAt < until))
);

const TOAST_TONES = new Set<NotificationTone>(["info", "success", "warning", "error"]);

/** Persisted toast rows (metadata.type "toast") back into Events after a reload. */
export function persistedToastNotification(row: PersistedToastRow): Notification | null {
  const meta = row.metadata;
  if (!meta || meta.type !== "toast") return null;
  const lastAt = typeof meta.lastAt === "number" ? meta.lastAt : Date.parse(row.createdAt);
  const tone = TOAST_TONES.has(meta.tone as NotificationTone) ? meta.tone as NotificationTone : "info";
  const message = row.body ?? row.title;
  return {
    id: `bell-${row.id}`,
    message,
    title: row.title !== message ? row.title : undefined,
    tone,
    durationMs: DEFAULT_DURATION_MS[tone],
    dedupeKey: typeof meta.dedupeKey === "string" ? meta.dedupeKey : undefined,
    source: typeof meta.source === "string" ? meta.source : undefined,
    createdAt: Number.isFinite(lastAt) ? lastAt : Date.now(),
    count: typeof meta.count === "number" && meta.count > 0 ? meta.count : 1,
    persistedRowId: row.id,
  };
}

/** Server receipts in the log sorted by creation time; local events keep their place. */
function mergeServerEvents(history: NotificationEvent[], incoming: Notification[]): NotificationEvent[] {
  const known = new Set(history.map((event) => event.serverEventId).filter(Boolean));
  const fresh = incoming.filter((event) => event.serverEventId && !known.has(event.serverEventId));
  if (fresh.length === 0) return history;
  const merged = [...history, ...fresh.map((event) => ({ ...event, sequence: ++eventSeq }))];
  merged.sort((a, b) => a.createdAt - b.createdAt || a.sequence - b.sequence);
  return merged.slice(-MAX_NOTIFICATION_HISTORY);
}

export interface SystemHistoryState {
  status: SystemHistoryStatus;
  /** The user whose ledger is in the log; a switch clears the old scope. */
  userId: string | null;
  /** Highest id read from the API (never from live frames, which may arrive out of order). */
  cursor: string | null;
}

interface NotificationStore {
  notifications: Notification[];
  history: NotificationEvent[];
  /** Latest observed job projections for the bell, including release-only phases.
   * Ledger receipts stay immutable; polling never rewrites their history. */
  observedOpsJobs: OpsJob[];
  systemHistory: SystemHistoryState;
  /** Add ledger receipts once each; `live` ones also toast unless another UI owns them. */
  ingestSystemEvents: (events: SystemEventReceipt[], opts?: { live?: boolean; cursor?: string | null }) => void;
  /** TASK-3708: add persisted toast rows to Events; a local row with the same dedupeKey wins. */
  ingestPersistedToasts: (rows: PersistedToastRow[]) => void;
  /** Start a user's scope: drop every other user's server receipts, keep local notices. */
  resetSystemScope: (userId: string | null) => void;
  setSystemHistoryStatus: (status: SystemHistoryStatus) => void;
  notify: (message: string, opts?: NotifyOptions) => string;
  dismiss: (id: string) => void;
  /** Bot pills with an ordinary status stay out of the live row until then. */
  relayQuietUntil: number;
  /** Clear every bot pill at once and keep new ones off the bar briefly. */
  dismissRelays: () => void;
  expire: (now: number) => void;
  update: (id: string, patch: Partial<Omit<Notification, "id">>) => void;
  clear: () => void;
}

export const useNotificationStore = create<NotificationStore>((set, get) => ({
  notifications: [],
  relayQuietUntil: 0,
  history: [],
  observedOpsJobs: [],
  systemHistory: { status: "idle", userId: null, cursor: null },

  ingestSystemEvents: (events, opts = {}) => set((s) => {
    const scope = s.systemHistory.userId;
    const mine = events.filter((event) => !scope || !event.user_id || event.user_id === scope);
    const incoming = mine.map(systemEventNotification);
    // An API read means the ledger owns ops history: drop the poll fallback copies.
    const base = opts.live ? s.history : s.history.filter((event) => !isOpsFallback(event));
    const history = mergeServerEvents(base, incoming);
    const added = new Set(history.map((event) => event.serverEventId));
    const live = opts.live
      ? incoming.filter((n) => added.has(n.serverEventId) && !s.history.some((e) => e.serverEventId === n.serverEventId))
        .filter((n) => !HISTORY_ONLY_SOURCES.has(n.source ?? ""))
      : [];
    const cursor = opts.cursor && (!s.systemHistory.cursor || compareEventIds(opts.cursor, s.systemHistory.cursor) > 0)
      ? opts.cursor : s.systemHistory.cursor;
    if (history === s.history && cursor === s.systemHistory.cursor) return s;
    return {
      history,
      notifications: live.length ? [...s.notifications, ...live].slice(-MAX_STACK) : s.notifications,
      systemHistory: { ...s.systemHistory, cursor },
    };
  }),

  ingestPersistedToasts: (rows) => set((s) => {
    let history = s.history;
    for (const row of rows) {
      const saved = persistedToastNotification(row);
      if (!saved) continue;
      const known = history.findLast((e) => e.persistedRowId === row.id || (!!saved.dedupeKey && e.dedupeKey === saved.dedupeKey)
        || row.turnId === `toast-${e.id}`);
      if (known && known.createdAt >= saved.createdAt) continue;
      // A repeat this tab missed moves its one row; it stays the same entry.
      history = [...history.filter((e) => e !== known), { ...known, ...saved, id: known?.id ?? saved.id, sequence: ++eventSeq }];
    }
    if (history === s.history) return s;
    return { history: [...history].sort((a, b) => a.createdAt - b.createdAt || a.sequence - b.sequence).slice(-MAX_NOTIFICATION_HISTORY) };
  }),

  resetSystemScope: (userId) => set((s) => ({
    history: s.history.filter((event) => !event.serverEventId && !event.persistedRowId && !isOpsFallback(event)),
    notifications: s.notifications.filter((n) => !n.serverEventId),
    observedOpsJobs: [],
    systemHistory: { status: "loading", userId, cursor: null },
  })),

  setSystemHistoryStatus: (status) => set((s) => (
    s.systemHistory.status === status ? s : { systemHistory: { ...s.systemHistory, status } }
  )),

  notify: (message, opts = {}) => {
    const tone = opts.tone ?? "info";
    const existing = opts.dedupeKey
      ? get().notifications.find((n) => n.dedupeKey === opts.dedupeKey)
        // A repeat continues its Events row; an expired lifecycle pill starts fresh.
        ?? (!opts.replace || opts.historyOnly ? get().history.findLast((n) => n.dedupeKey === opts.dedupeKey) : undefined)
      : undefined;
    // A lifecycle replacement owns its entire action surface: a Cancel
    // button from the queued state must not survive a terminal update.
    const action = opts.replace ? opts.action : opts.action ?? existing?.action;
    const notification: Notification = {
      ...existing,
      id: existing?.id ?? nextId(),
      message,
      title: opts.title ?? existing?.title,
      relay: opts.replace ? opts.relay : opts.relay ?? existing?.relay,
      tone,
      durationMs: opts.durationMs === undefined ? defaultDuration(tone, action) : opts.durationMs,
      action,
      dedupeKey: opts.dedupeKey,
      source: opts.source ?? existing?.source,
      persist: opts.persist ?? existing?.persist,
      createdAt: Date.now(),
      count: existing ? existing.count + (opts.replace ? 0 : 1) : 1,
    };
    set((s) => ({
      notifications: opts.historyOnly || isQuietRelay(notification, s.relayQuietUntil) ? s.notifications : existing && s.notifications.some((n) => n.id === existing.id)
        ? s.notifications.map((n) => n.id === existing.id ? notification : n)
        : [...s.notifications, notification].slice(-MAX_STACK),
      // A repeat updates its one Events row; a lifecycle transition (replace)
      // is a distinct outcome and keeps its own receipt.
      history: opts.replace ? appendEvent(s.history, notification) : upsertEvent(s.history, notification),
    }));
    // Require opt-in on this call, never inherit a previous deduped persist flag.
    if (opts.persist === true) void persistNotification(notification, opts);
    return notification.id;
  },

  dismiss: (id) => set((s) => ({
    notifications: s.notifications.filter((n) => n.id !== id),
  })),

  dismissRelays: () => set((s) => ({
    notifications: s.notifications.filter((n) => !n.relay),
    relayQuietUntil: Date.now() + RELAY_QUIET_MS,
  })),

  // Lifetime belongs to state, not a mounted toast's CSS animation. This also
  // expires notices hidden by mobile layout, the event log, or stack limits.
  expire: (now) => set((s) => {
    const notifications = s.notifications.filter((n) => n.durationMs === null || now < n.createdAt + n.durationMs);
    return notifications.length === s.notifications.length ? s : { notifications };
  }),

  update: (id, patch) => set((s) => {
    const existing = s.notifications.find((n) => n.id === id);
    if (!existing) return s;
    const updated = { ...existing, ...patch, createdAt: Date.now() };
    return {
      notifications: s.notifications.map((n) => n.id === id ? updated : n),
      history: appendEvent(s.history, updated),
    };
  }),

  clear: () => set((s) => ({ notifications: [], history: [], observedOpsJobs: [], systemHistory: { ...s.systemHistory, cursor: null } })),
}));

// Switching off clears the bot pills on the bar; switching on ends the quiet at once.
subscribeBotMessages(() => {
  if (botMessagesOn()) useNotificationStore.setState({ relayQuietUntil: 0 });
  else useNotificationStore.getState().dismissRelays();
});
