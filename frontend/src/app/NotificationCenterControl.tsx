"use client";

import { isOutageStatus, isServerOutage } from "./notifications/serverOutage";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "@/lib/routing";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Bell, CheckCheck, Smartphone, TriangleAlert, Wrench, X } from "lucide-react";
import { useHealthAlertDismissals, visibleHealthAlerts } from "@/lib/healthAlertDismissals";
import {
  NOTIFICATION_BADGE_CLASS, notificationBadge, unreadSeverityTotals, unreadTotal,
  type NotificationSeverity, type UnreadByBot,
} from "@/lib/notificationSeverity";
import { useSystemHealth } from "@/lib/useSystemHealth";
import CredentialGuide, { needsCredentialGuide } from "./system/CredentialGuide";
import { useAppStore } from "./useAppStore";
import { useSetSelectedBot } from "./useSetSelectedBot";
import { useTaskModalStore } from "./tasks/useTaskModalStore";
import { useApprovalModalStore } from "./chat/useApprovalModalStore";
import ApprovalCountChip from "./notifications/ApprovalCountChip";
import PendingApprovalsSection from "./notifications/PendingApprovalsSection";
import { usePendingApprovalList } from "./notifications/PendingApprovalsSync";
import { usePendingCatalogBatchCount } from "./notifications/catalogProposals";
import { bellAriaLabel } from "./notifications/pendingApprovals";
import { visibleApprovalFeedItems } from "./notifications/visibleFeed";
import { PLAYGROUND_PATH, UPDATES_PATH, isPlaygroundEntry, isPushEntry, isReleaseUpdateEntry, pushEntryLink } from "./notifications/pushEntry";
import { alertEntryLink, alertLasted, alertResolved, isAlertEntry } from "./notifications/alertEntry";
import { isOpsJobEntry, opsJobEntryLink, opsJobFinished } from "./notifications/opsJobEntry";
import { createFeedLedger, installFeedRefreshTriggers, type FeedLedger } from "./notifications/feedRefreshTriggers";
import { markAllDisabled as isMarkAllDisabled } from "./notifications/markAll";
import { anyBotRailUnread, useBotRailUnread } from "./(app)/botRailUnread";
import { computeBotPreviews } from "./(app)/botRailPreviews";
import { useChatStore } from "./chat/useChatStore";
import OpsJobHistorySection from "./notifications/OpsJobHistorySection";
import ExpandableBody from "./notifications/ExpandableBody";
import { botReplyLink } from "./notifications/botReplyLink";
import { useNotificationStore } from "./notifications/useNotificationStore";
import { opsBellEntries } from "./notifications/opsBellEntries";
import { notify } from "./notifications/notify";
import DevicePushControl from "./notifications/DevicePushControl";
import ApprovalHistoryContent from "./notifications/ApprovalHistoryContent";
import { historyMissesApprovals, loadApprovalHistory, onApprovalResolution, patchApprovalHistory, type ApprovalHistoryRow } from "./notifications/approvalHistory";

type FeedItem = {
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

type FeedPayload = {
  items: FeedItem[];
  unreadByBot: UnreadByBot;
  asOf?: number;
};

const FEED_LIMIT = 25;

function formatAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const sec = Math.max(1, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  return `${day}d`;
}

export default function NotificationCenterControl() {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const setSelectedBot = useSetSelectedBot();
  const openTask = useTaskModalStore((s) => s.openTask);
  const openApproval = useApprovalModalStore((s) => s.openApproval);
  const selectedBot = useAppStore((s) => s.selectedBot);
  const selectedUser = useAppStore((s) => s.selectedUser);
  const opsHistory = useNotificationStore((s) => s.history);
  const observedOpsJobs = useNotificationStore((s) => s.observedOpsJobs);
  const opsEntries = useMemo(() => opsBellEntries(opsHistory, observedOpsJobs), [opsHistory, observedOpsJobs]);

  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; right: number; maxWidth: number; fixedWidth: boolean } | null>(null);
  const [isPageVisible, setIsPageVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  );
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const lastAutoMarkedBotRef = useRef<string>("");
  // Live conditions (auto-clear on recovery) share the stored-notification
  // severity scale; read from the shared health query, never a second probe.
  const { alerts: allHealthAlerts, view: healthView, isSuccess: healthLoaded } = useSystemHealth();
  const dismissed = useHealthAlertDismissals((s) => s.dismissed);
  const dismissHealth = useHealthAlertDismissals((s) => s.dismiss);
  const botRailUnread = useBotRailUnread(anyBotRailUnread);
  const markAllBotsRead = useBotRailUnread((s) => s.markAllRead);
  const reconcileHealth = useHealthAlertDismissals((s) => s.reconcile);
  const healthUser = selectedUser || "_anonymous";
  const healthAlerts = visibleHealthAlerts(allHealthAlerts, dismissed, healthUser);
  useEffect(() => {
    // Only a successful, fresh report can establish recovery.
    if (healthLoaded && healthView.status !== "unknown") reconcileHealth(allHealthAlerts, healthUser);
  }, [allHealthAlerts, healthLoaded, healthView.status, healthUser, reconcileHealth]);

  // TASK-3183: one ledger per user feed (read + newer events, in server order).
  const ledgers = useRef(new Map<string, FeedLedger<FeedItem>>());
  const ledgerFor = useCallback((user: string) => {
    let ledger = ledgers.current.get(user);
    if (!ledger) ledgers.current.set(user, ledger = createFeedLedger<FeedItem>(FEED_LIMIT));
    return ledger;
  }, []);
  const feedUser = selectedUser || "_anonymous";
  const { data, isLoading } = useQuery<FeedPayload>({
    queryKey: ["bot-reply-notifications", feedUser],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: String(FEED_LIMIT) });
      if (selectedUser) params.set("user_id", selectedUser);
      const ledger = ledgerFor(feedUser);
      // A reload frame that arrived while this read was in flight is newer
      // than it; invalidation joins this same request, so read again here
      // (codex r2 blocker 2). Bounded: a later frame starts a new read anyway.
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(`/api/notifications?${params.toString()}`, { cache: "no-store" });
        if (!res.ok) throw new Error("Failed to load notifications");
        // Events that landed while this read was in flight are reapplied on it.
        const feed = ledger.read(await res.json() as FeedPayload);
        if (!ledger.needsReload() || attempt >= 2) return feed;
      }
    },
    // No polling (TASK-1672) and no reload per event (TASK-3183): live
    // notification_changed frames patch this cache; app:resync reloads it.
    staleTime: Infinity,
  });

  const { data: historyRows = [], isError: historyFailed } = useQuery({
    queryKey: ["bell-approval-history", selectedUser || "_anonymous"],
    queryFn: () => loadApprovalHistory(selectedUser),
    enabled: open && Boolean(data?.items.some((item) => item.metadata?.type === "approval")),
    staleTime: 0,
  });
  const approvalHistory = historyFailed ? [] : historyRows;

  // TASK-3183: live rows patch the feed; only app:resync reloads it (and the
  // approval history beside it). See feedRefreshTriggers.
  useEffect(() => installFeedRefreshTriggers(() => {
    void queryClient.invalidateQueries({ queryKey: ["bot-reply-notifications"] });
    void queryClient.invalidateQueries({ queryKey: ["bell-approval-history"] });
  }, (event) => {
    const ledger = ledgerFor(event.user_id);
    const feed = ledger.event(event);
    if (ledger.needsReload()) {
      void queryClient.invalidateQueries({ queryKey: ["bot-reply-notifications", event.user_id] });
    } else if (feed) {
      queryClient.setQueryData<FeedPayload>(["bot-reply-notifications", event.user_id], feed);
    }
    // A new approval entry whose request the loaded history lacks (codex r1
    // blocker 4): re-read the history so its status isn't "unavailable".
    const historyKey = ["bell-approval-history", event.user_id];
    if (historyMissesApprovals(queryClient.getQueryData<ApprovalHistoryRow[]>(historyKey), event.items)) {
      void queryClient.invalidateQueries({ queryKey: historyKey });
    }
  }), [queryClient, ledgerFor]);

  // TASK-3183: a resolution (any tab, any bot approver) patches the open
  // history's row instead of re-reading all approvals.
  useEffect(() => onApprovalResolution((resolution) => {
    const key = ["bell-approval-history", selectedUser || "_anonymous"];
    const rows = queryClient.getQueryData<ApprovalHistoryRow[]>(key);
    const next = patchApprovalHistory(rows, resolution);
    // A request the loaded history never saw (raised after it loaded):
    // re-read it rather than leave "Status unavailable" (codex r1 blocker 4).
    if (rows && next === rows) void queryClient.invalidateQueries({ queryKey: key });
    else queryClient.setQueryData<ApprovalHistoryRow[]>(key, next);
  }), [queryClient, selectedUser]);

  useEffect(() => {
    if (!open) return;
    const update = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      // TASK-2727: right edge stays on the bell; the panel grows leftward to fit
      // its content (min 320 px, max the room left on screen, capped at 560 px).
      // Phones keep the fixed 320 px panel.
      const minWidth = 320;
      const edge = Math.min(Math.max(rect.right, minWidth + 8), window.innerWidth - 8);
      const right = window.innerWidth - edge;
      const maxWidth = Math.max(minWidth, Math.min(560, edge - 8));
      setPosition({ top: rect.bottom + 8, right, maxWidth, fixedWidth: window.innerWidth < 640 });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  useEffect(() => {
    const handleVisibility = () => {
      setIsPageVisible(document.visibilityState === "visible");
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  const items = useMemo(() => data?.items ?? [], [data?.items]);

  // TASK-1363: approvals still pending server-side, across all bots. Driven by
  // the approval store, never notification read state, so "Mark all" or closing
  // the approval modal cannot hide one.
  const pendingApprovals = usePendingApprovalList();
  const pendingRequestIds = useMemo(
    () => new Set(pendingApprovals.map(({ approval }) => approval.requestId)),
    [pendingApprovals],
  );
  // Pending ops catalog edit batches wait on the user too (TASK-2713).
  const catalogBatchCount = usePendingCatalogBatchCount();
  const approvalCount = pendingApprovals.length + catalogBatchCount;
  const prevApprovalCount = useRef(0);
  const [arrivalPulse, setArrivalPulse] = useState(0);
  useEffect(() => {
    // One finite pulse when the count grows; the steady ring itself is static.
    if (approvalCount > prevApprovalCount.current) setArrivalPulse((n) => n + 1);
    prevApprovalCount.current = approvalCount;
  }, [approvalCount]);

  const markRead = useCallback(async (ids?: string[], botId?: string) => {
    const res = await fetch("/api/notifications/mark-read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        ids && ids.length > 0
          ? { ids, user_id: selectedUser || undefined }
          : botId
            ? { bot_id: botId, user_id: selectedUser || undefined }
            : { all: true, user_id: selectedUser || undefined }
      ),
    }).catch(() => null);
    // The feed refresh below shows the true state either way; say why the
    // items stayed unread instead of failing silently.
    if (!res?.ok && !isServerOutage() && !(res && isOutageStatus(res.status))) notify.error("Couldn't mark notifications read", { dedupeKey: "notifications-mark-read" });
    // Success arrives as notification_changed (TASK-3183); only a failure
    // re-reads, to show the true state.
    if (!res?.ok) await queryClient.invalidateQueries({ queryKey: ["bot-reply-notifications"] });
  }, [selectedUser, queryClient]);

  const suppressCurrentChatBotNotifications = Boolean(
    isPageVisible &&
    selectedBot &&
    (pathname === "/chat" || pathname.startsWith("/chat/")),
  );

  const visibleItems = useMemo(() => {
    const feed = visibleApprovalFeedItems(items, pendingRequestIds);
    if (!suppressCurrentChatBotNotifications || !selectedBot) return feed;
    return feed.filter((item) => item.botId !== selectedBot);
  }, [items, pendingRequestIds, suppressCurrentChatBotNotifications, selectedBot]);

  // The badge aggregates *all* unread rows, not just the first feed page.
  // Mark pending approval rows by request ID so an older hidden row cannot
  // leave a phantom badge after the pinned approval has been viewed.
  const markedPinnedRequestIds = useRef(new Set<string>());
  const readUserRef = useRef(selectedUser);
  const bellOpenRef = useRef(open);
  const readRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pendingReadRetry, setPendingReadRetry] = useState(0);
  useEffect(() => { bellOpenRef.current = open; }, [open]);
  useEffect(() => () => {
    if (readRetryTimer.current) clearTimeout(readRetryTimer.current);
  }, []);
  useEffect(() => {
    if (readUserRef.current !== selectedUser || !open) {
      markedPinnedRequestIds.current.clear();
      readUserRef.current = selectedUser;
    }
    if (!open) {
      if (readRetryTimer.current) clearTimeout(readRetryTimer.current);
      return;
    }
    const requestIds = [...pendingRequestIds].filter((id) => !markedPinnedRequestIds.current.has(id));
    if (requestIds.length === 0) return;
    requestIds.forEach((id) => markedPinnedRequestIds.current.add(id));
    void (async () => {
      try {
        const res = await fetch("/api/notifications/mark-read", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ approval_request_ids: requestIds, user_id: selectedUser || undefined }),
        });
        if (!res.ok) throw new Error("Failed to mark pending approval notifications read");
        // The read arrives as notification_changed (TASK-3183).
      } catch {
        requestIds.forEach((id) => markedPinnedRequestIds.current.delete(id));
        if (readRetryTimer.current) clearTimeout(readRetryTimer.current);
        readRetryTimer.current = setTimeout(() => {
          readRetryTimer.current = null;
          if (bellOpenRef.current) setPendingReadRetry((n) => n + 1);
        }, 5000);
      }
    })();
  }, [open, pendingRequestIds, selectedUser, queryClient, pendingReadRetry]);

  // Counts come from the server's full per-bot aggregate, never the paginated
  // item list — an unread row older than the loaded page must still count.
  const suppressedBot = suppressCurrentChatBotNotifications ? selectedBot : null;
  const unreadByBot = data?.unreadByBot;
  const visibleUnread = useMemo(
    () => unreadSeverityTotals(unreadByBot ?? {}, suppressedBot),
    [unreadByBot, suppressedBot],
  );
  const suppressedUnread = suppressedBot ? unreadByBot?.[suppressedBot] : undefined;
  const suppressedUnreadCount = suppressedUnread ? unreadTotal(suppressedUnread) : 0;

  useEffect(() => {
    if (!suppressCurrentChatBotNotifications || !selectedBot || !selectedUser) {
      lastAutoMarkedBotRef.current = "";
      return;
    }
    if (suppressedUnreadCount === 0) {
      lastAutoMarkedBotRef.current = "";
      return;
    }
    const autoMarkKey = `${selectedUser}:${selectedBot}:${suppressedUnreadCount}`;
    if (lastAutoMarkedBotRef.current === autoMarkKey) return;
    lastAutoMarkedBotRef.current = autoMarkKey;
    void markRead(undefined, selectedBot);
  }, [suppressCurrentChatBotNotifications, selectedBot, selectedUser, suppressedUnreadCount, markRead]);

  const visibleUnreadCount = unreadTotal(visibleUnread);
  const badge = notificationBadge({ unread: visibleUnread, alerts: healthAlerts });
  const markAllDisabled = isMarkAllDisabled({
    healthAlertCount: healthAlerts.length,
    unreadCount: visibleUnreadCount,
    isLoading,
    botRailUnread,
  });
  const hasUnreadById = useMemo(() => {
    const set = new Set<string>();
    for (const item of visibleItems) {
      if (!item.readAt) set.add(item.id);
    }
    return set;
  }, [visibleItems]);

  return (
    <div className="relative inline-flex flex-shrink-0 items-center justify-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          // TASK-3183: opening the bell reads nothing. Every bell writer
          // (turns, approvals, Grafana alerts, ops, pushes, updates) sends its
          // rows on notification_changed, tool approvals arrive as
          // tool_approval_required/approval_resolved, and a dropped stream is
          // repaired by app:resync.
        }}
        data-approval-pending={approvalCount > 0 ? "true" : undefined}
        className={`relative inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-xl border transition-colors ${
          approvalCount > 0
            // Loud but static: the bell sits inside the backdrop-filtered nav
            // capsule, where a looping animation re-blurs it every frame (TASK-1355).
            ? "border-amber-300/80 bg-amber-400/[0.16] pl-1 pr-1.5 text-amber-100 shadow-[0_0_0_1px_rgba(251,191,36,0.4),0_0_14px_rgba(245,158,11,0.55)] hover:bg-amber-400/[0.24]"
            : "w-7 border-white/6 bg-white/[0.02] text-white/70 hover:border-white/12 hover:bg-white/[0.05] hover:text-white"
        }`}
        aria-label={bellAriaLabel(approvalCount, badge.severity === "CRITICAL")}
        title={approvalCount > 0 ? bellAriaLabel(approvalCount, false) : "Notifications"}
      >
        {approvalCount > 0 && (
          <>
            {arrivalPulse > 0 && <span key={arrivalPulse} className="bell-approval-arrival" aria-hidden="true" />}
            <ApprovalCountChip count={approvalCount} />
          </>
        )}
        <Bell className="h-4 w-4" aria-hidden="true" />
        {badge.count > 0 && badge.severity && (
          <span className={`absolute -right-1 -top-1 inline-flex min-h-[16px] min-w-[16px] items-center justify-center rounded-full px-1 text-caption font-semibold ${NOTIFICATION_BADGE_CLASS[badge.severity]}`}>
            {badge.count > 9 ? "9+" : badge.count}
          </span>
        )}
      </button>

      {open && position && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={panelRef}
              className="fixed z-[220] rounded-xl border border-cyan-200/20 p-1.5 text-caption text-white/85 shadow-xl backdrop-blur-xl"
              style={{
                top: `${position.top}px`,
                right: `${position.right}px`,
                ...(position.fixedWidth
                  ? { width: "320px" }
                  : { width: "max-content", minWidth: "320px", maxWidth: `${position.maxWidth}px` }),
                background:
                  "radial-gradient(120% 180% at 20% 0%, rgba(56,189,248,0.08), transparent 36%), radial-gradient(95% 130% at 82% 100%, rgba(168,85,247,0.06), transparent 42%), linear-gradient(180deg, rgba(5,5,15,0.96) 0%, rgba(16,8,42,0.86) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.08), inset 0 0 0 1px rgba(15,23,42,0.64), 0 16px 36px rgba(2,6,23,0.52)",
              }}
            >
              <div className="mb-1 flex items-center justify-between px-1">
                <div className="text-caption font-semibold uppercase tracking-[0.12em] text-white/55">Notifications</div>
                <button
                  type="button"
                  disabled={markAllDisabled}
                  onClick={() => {
                    dismissHealth(healthAlerts, healthUser);
                    markAllBotsRead(computeBotPreviews(useChatStore.getState().bots, "assistant"));
                    if (visibleUnreadCount > 0) void markRead();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-1.5 py-1 text-caption text-white/80 transition hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <CheckCheck className="h-3.5 w-3.5" /> Mark all
                </button>
              </div>

              <div className="max-h-80 overflow-y-auto">
                <PendingApprovalsSection
                  entries={pendingApprovals}
                  catalogBatches={catalogBatchCount}
                  onOpenCatalog={() => { router.push("/ops/approvals"); setOpen(false); }}
                  onOpen={({ botId, approval }) => {
                    openApproval(approval.requestId, botId);
                    setOpen(false);
                  }}
                />
                {healthAlerts.length > 0 && (
                  <div className="mb-1 space-y-1">
                    {healthAlerts.map((alert) => {
                      const critical = alert.severity === "CRITICAL";
                      return (
                        <div
                          key={`health-${alert.key}`}
                          className={`flex w-full items-start gap-2 rounded-lg border text-white ${
                            critical ? "border-red-400/35 bg-red-500/[0.12]" : "border-amber-300/25 bg-amber-400/[0.10]"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => { router.push("/ops/system"); setOpen(false); }}
                              className="min-h-11 w-full min-w-0 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-cyan-300"
                            >
                              <div className="flex items-center gap-1.5">
                                <TriangleAlert className={`h-3.5 w-3.5 shrink-0 ${critical ? "text-red-300" : "text-amber-300"}`} aria-hidden="true" />
                                <span className={`break-words text-caption font-semibold ${critical ? "text-red-100" : "text-amber-100"}`}>{alert.label}</span>
                              </div>
                              <div className={`mt-0.5 break-words text-caption text-white/65 ${needsCredentialGuide(alert.provider) ? "" : "line-clamp-2"}`}>{alert.reason}</div>
                            </button>
                            {needsCredentialGuide(alert.provider) ? (
                              <div className="px-2 pb-1.5">
                                <CredentialGuide provider={alert.provider} compact onNavigate={() => setOpen(false)} />
                              </div>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            aria-label={`Dismiss ${alert.label}`}
                            title="Dismiss notification"
                            onClick={() => dismissHealth([alert], healthUser)}
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/65 transition hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
                {visibleItems.length === 0 && healthAlerts.length === 0 && approvalCount === 0 && opsEntries.length === 0 ? (
                  <div className="rounded-lg border border-white/8 px-2 py-4 text-center text-white/45">No notifications yet</div>
                ) : (
                  <div className="space-y-1">
                    {visibleItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          if (hasUnreadById.has(item.id)) {
                            void markRead([item.id]);
                          }

                          const isAgentTask = item.metadata?.type === "agent_task" && typeof item.metadata?.taskId === "string";
                          const isApproval = item.metadata?.type === "approval" && typeof item.metadata?.requestId === "string";
                          const pushLink = pushEntryLink(item.metadata);
                          const opsJobLink = opsJobEntryLink(item.metadata);
                          if (isOpsJobEntry(item.metadata)) {
                            // TASK-1183: an ops job start/finish opens the job; there is no "ops" chat.
                            if (opsJobLink) router.push(opsJobLink);
                          } else if (isApproval) {
                            // TASK-305: pop the shared Approve/Deny card in place
                            // (GlobalApprovalModal) — no navigation to the chat.
                            openApproval(item.metadata!.requestId as string, item.botId);
                          } else if (isAgentTask) {
                            // Open the shared task popup in place instead of
                            // navigating to a /tasks/tasks/<id> route (no such
                            // page exists — the old links 404'd).
                            openTask(item.metadata!.taskId as string);
                          } else if (pushLink) {
                            // TASK-2002: a phone push opens the page it linked to.
                            router.push(pushLink);
                          } else if (isPlaygroundEntry(item.metadata)) {
                            // TASK-2190: a sent artifact opens the Playground, never the artifact itself.
                            router.push(PLAYGROUND_PATH);
                          } else if (isReleaseUpdateEntry(item.metadata)) {
                            // TASK-2532: a new release opens Settings › Updates; there is no "updates" chat.
                            router.push(UPDATES_PATH);
                          } else if (isAlertEntry(item.metadata)) {
                            // TASK-2066: a Grafana alert opens its dashboard; there is no chat.
                            const alertLink = alertEntryLink(item.metadata);
                            if (alertLink) window.open(alertLink, "_blank", "noopener,noreferrer");
                          } else {
                            setSelectedBot(item.botId);
                            // TASK-2921: open the reply itself, even under hours of newer chat.
                            router.push(botReplyLink(item.botId, item.metadata));
                          }

                          setOpen(false);
                        }}
                        className={`min-h-11 w-full rounded-lg border px-2 py-1.5 text-left transition focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                          item.metadata?.type === "approval"
                            ? "border-white/10 bg-white/[0.03] text-white/80 hover:bg-white/[0.06]"
                            : item.readAt
                            ? "border-white/5 bg-white/[0.02] text-white/72"
                            : item.severity === "CRITICAL"
                              ? "border-red-400/35 bg-red-500/[0.12] text-white"
                            : item.severity === "WARNING"
                              ? "border-amber-300/25 bg-amber-400/[0.10] text-white"
                              : item.metadata?.type === "agent_task"
                                ? "border-violet-300/20 bg-violet-400/[0.08] text-white"
                                : "border-cyan-300/20 bg-cyan-400/[0.08] text-white"
                        }`}
                      >
                        {item.metadata?.type === "approval" ? (
                          <ApprovalHistoryContent item={item} rows={approvalHistory} age={formatAgo(item.createdAt)} />
                        ) : isPushEntry(item.metadata) ? (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1 text-caption font-medium">
                                <Smartphone className="h-3 w-3 shrink-0 text-cyan-200/80" aria-label="Phone push" />
                                <span className="truncate">{item.title}</span>
                              </span>
                              <span className="shrink-0 text-caption text-white/50">{formatAgo(item.createdAt)}</span>
                            </div>
                            {item.body && <ExpandableBody text={item.body} />}
                          </>
                        ) : isOpsJobEntry(item.metadata) ? (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1 text-caption font-medium">
                                <Wrench
                                  className={`h-3 w-3 shrink-0 ${opsJobFinished(item.metadata) ? "text-white/60" : "text-cyan-200/80"}`}
                                  aria-label={opsJobFinished(item.metadata) ? "Ops job finished" : "Ops job started"}
                                />
                                <span className="truncate">{item.title}</span>
                              </span>
                              <span className="shrink-0 text-caption text-white/50">{formatAgo(item.createdAt)}</span>
                            </div>
                            {item.body && <ExpandableBody text={item.body} />}
                          </>
                        ) : isAlertEntry(item.metadata) ? (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1 text-caption font-medium">
                                <Activity
                                  className={`h-3 w-3 shrink-0 ${alertResolved(item.metadata) ? "text-emerald-300/80" : "text-red-300/90"}`}
                                  aria-label={alertResolved(item.metadata) ? "Grafana alert resolved" : "Grafana alert firing"}
                                />
                                <span className="truncate">{item.title}</span>
                              </span>
                              <span className="shrink-0 text-caption text-white/50">{formatAgo(item.createdAt)}</span>
                            </div>
                            {alertLasted(item.metadata) && (
                              <div className="text-caption text-white/60">{alertLasted(item.metadata)}</div>
                            )}
                            {item.body && <ExpandableBody text={item.body} />}
                          </>
                        ) : (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-caption font-medium">{item.title}</span>
                              <span className="shrink-0 text-caption text-white/50">{formatAgo(item.createdAt)}</span>
                            </div>
                            <ExpandableBody text={item.body || `Turn ${item.turnId.slice(0, 8)} completed`} />
                          </>
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <OpsJobHistorySection entries={opsEntries} onNavigate={() => setOpen(false)} />
              </div>
              <DevicePushControl />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
