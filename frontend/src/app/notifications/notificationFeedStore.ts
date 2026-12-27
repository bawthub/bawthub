import { useEffect } from "react";
import { hashKey, queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { apiError } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import type { PersistedToastRow } from "@/lib/notifications/useNotificationStore";
import type { NotificationSeverity, UnreadByBot } from "@/lib/notificationSeverity";
import { historyMissesApprovals, type ApprovalHistoryRow } from "./approvalHistory";
import { createFeedLedger, installFeedRefreshTriggers, type FeedLedger } from "./feedRefreshTriggers";

export type FeedItem = {
  id: string;
  botId: string;
  turnId: string;
  title: string;
  body: string | null;
  severity: NotificationSeverity;
  createdAt: string;
  readAt: string | null;
  metadata?: {
    type?: string;
    taskId?: string;
    shortId?: string;
    status?: string;
    [key: string]: unknown;
  } | null;
};

export type FeedPayload = {
  items: FeedItem[];
  unreadByBot: UnreadByBot;
  asOf?: number;
};

/** The bell shows its newest 25; Events looks for toasts through all of them. */
const FEED_LIMIT = 100;
const FEED_KEY = "bot-reply-notifications";

/**
 * TASK-3183: one ledger per user feed (read + newer events, in server order).
 * It lives beside the query cache it writes, not in the bell: the bell
 * unmounts on pages without bot controls, and a ledger that went with it left
 * the cached feed deaf to every later event (TASK-3921).
 */
const ledgersByClient = new WeakMap<QueryClient, Map<string, FeedLedger<FeedItem>>>();

function ledgersOf(client: QueryClient): Map<string, FeedLedger<FeedItem>> {
  let ledgers = ledgersByClient.get(client);
  if (!ledgers) ledgersByClient.set(client, ledgers = new Map());
  return ledgers;
}

function ledgerFor(client: QueryClient, user: string): FeedLedger<FeedItem> {
  const ledgers = ledgersOf(client);
  let ledger = ledgers.get(user);
  if (!ledger) ledgers.set(user, ledger = createFeedLedger<FeedItem>(FEED_LIMIT));
  return ledger;
}

/** Feeds being read again from the bell's Retry, which shows a failure itself. */
const retriedFromBell = new WeakSet<FeedLedger<FeedItem>>();

function feedQuery(queryClient: QueryClient, selectedUser: string) {
  const feedUser = selectedUser || "_anonymous";
  return queryOptions({
    queryKey: [FEED_KEY, feedUser],
    queryFn: async (): Promise<FeedPayload> => {
      const params = new URLSearchParams({ limit: String(FEED_LIMIT) });
      if (selectedUser) params.set("user_id", selectedUser);
      const ledger = ledgerFor(queryClient, feedUser);
      // A reload frame that arrived while this read was in flight is newer
      // than it; invalidation joins this same request, so read again here
      // (codex r2 blocker 2). Bounded: a later frame starts a new read anyway.
      for (let attempt = 0; ; attempt++) {
        const init: RequestInit = { cache: "no-store" };
        const res = await fetch(`/api/notifications?${params.toString()}`, retriedFromBell.has(ledger) ? failureShownByCaller(init) : init);
        if (!res.ok) throw await apiError(res, "The server gave no reason");
        // Events that landed while this read was in flight are reapplied on it.
        const feed = ledger.read(await res.json() as FeedPayload);
        if (!ledger.needsReload() || attempt >= 2) return feed;
      }
    },
    // No polling (TASK-1672) and no reload per event (TASK-3183): live
    // notification_changed frames patch this cache; app:resync reloads it.
    staleTime: Infinity,
  });
}

/** The notification feed for one user ("" = no bound user). */
export function useNotificationFeed(selectedUser: string) {
  return useQuery(feedQuery(useQueryClient(), selectedUser));
}

/** Reads the feed again for the open bell, with no "Server error" toast: the caller shows the error this resolves to. */
export async function retryNotificationFeed(client: QueryClient, selectedUser: string): Promise<unknown> {
  const query = feedQuery(client, selectedUser);
  const ledger = ledgerFor(client, selectedUser || "_anonymous");
  retriedFromBell.add(ledger);
  await client.refetchQueries({ queryKey: query.queryKey, exact: true });
  retriedFromBell.delete(ledger);
  return client.getQueryState(query.queryKey)?.error ?? null;
}

/** TASK-3708: persisted toast notices (rows with metadata.type "toast") have no
 * ledger row, so Events takes them from the bell's feed: now, and again from
 * every later read of it (a resync's), never with a read of its own. Live
 * frames are skipped: the tab that raised a toast already has it. */
export function watchPersistedToasts(client: QueryClient, userId: string,
  ingest: (rows: PersistedToastRow[]) => void): () => void {
  const query = feedQuery(client, userId);
  let watching = true;
  const take = (feed: FeedPayload | undefined) => {
    const rows = (feed?.items ?? []).flatMap(({ metadata, ...row }) => metadata?.type === "toast" ? [{ ...row, metadata }] : []);
    if (watching && rows.length) ingest(rows);
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
    if (hashKey(event.query.queryKey) === hashKey(query.queryKey)) take(event.query.state.data as FeedPayload | undefined);
  });
  const cached = client.getQueryData<FeedPayload>(query.queryKey);
  if (cached) take(cached);
  else void client.ensureQueryData(query).catch(() => {});
  return () => { watching = false; unsubscribe(); };
}

/** Re-read the feed on screen. A feed nobody shows is dropped instead, base
 * and all, so a later event can't be folded onto what the gap made stale; the
 * bell reads it when it is next mounted. */
export function reloadNotificationFeed(client: QueryClient): void {
  const ledgers = ledgersOf(client);
  for (const user of [...ledgers.keys()]) {
    const query = client.getQueryCache().find({ queryKey: [FEED_KEY, user], exact: true });
    if (query?.isActive()) continue;
    ledgers.delete(user);
    client.removeQueries({ queryKey: [FEED_KEY, user], exact: true });
  }
  void client.invalidateQueries({ queryKey: [FEED_KEY] });
}

/**
 * TASK-3183: live rows patch the feed; only app:resync reloads it (and the
 * approval history beside it). See feedRefreshTriggers. Mounted once by the
 * layout, so frames land whether or not the bell is on the page (TASK-3921).
 */
export function useNotificationFeedSync(): void {
  const queryClient = useQueryClient();
  useEffect(() => installFeedRefreshTriggers(() => {
    reloadNotificationFeed(queryClient);
    void queryClient.invalidateQueries({ queryKey: ["bell-approval-history"] });
  }, (event) => {
    const ledger = ledgerFor(queryClient, event.user_id);
    const feed = ledger.event(event);
    if (ledger.needsReload()) {
      void queryClient.invalidateQueries({ queryKey: [FEED_KEY, event.user_id] });
    } else if (feed) {
      queryClient.setQueryData<FeedPayload>([FEED_KEY, event.user_id], feed);
    }
    // A new approval entry whose request the loaded history lacks (codex r1
    // blocker 4): re-read the history so its status isn't "unavailable".
    const historyKey = ["bell-approval-history", event.user_id];
    if (historyMissesApprovals(queryClient.getQueryData<ApprovalHistoryRow[]>(historyKey), event.items)) {
      void queryClient.invalidateQueries({ queryKey: historyKey });
    }
  }), [queryClient]);
}
