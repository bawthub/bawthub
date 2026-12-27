"use client";

import { useEffect, useMemo } from "react";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useAppStore } from "@/lib/useAppStore";
import { useAdminCheck } from "@/lib/useIsAdmin";
import { useChatStore } from "../chat/useChatStore";
import { useCatalogProposals, usePendingCatalogBatchCount } from "./catalogProposals";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { useNotificationFeedSync } from "./notificationFeedStore";
import { countPendingApprovals, listPendingApprovals } from "./pendingApprovals";
import { useCrossBotApprovalsHydration } from "./useCrossBotApprovalsHydration";

/** Layout singleton: keeps every agent bot's approval bucket and the pending
 *  catalog edit batches hydrated, and the bell's feed current while the bell
 *  is off the page. Renders nothing. */
export default function PendingApprovalsSync() {
  const { bots } = useBots();
  const userId = useAppStore((s) => s.selectedUser).trim();
  const botIdsKey = useMemo(() => bots.filter(isAgentBot).map((b) => b.slug).join("\0"), [bots]);
  useCrossBotApprovalsHydration(botIdsKey, userId);
  useNotificationFeedSync();
  const loadCatalog = useCatalogProposals((s) => s.load);
  // Anyone else is refused the batches, which showed as an error on their
  // Approvals page (TASK-4434).
  const { isAdmin, checked } = useAdminCheck();
  const mayLoad = checked && isAdmin;
  useEffect(() => { if (mayLoad) void loadCatalog(); }, [loadCatalog, mayLoad]);
  // TASK-3183: only a proposal batch moving reloads them (it used to be every
  // tool approval and catalog edit). The batches are full diffs, an admin-only
  // read, so the shared stream carries the topic and never the rows.
  useLiveRefresh(() => { if (mayLoad) void loadCatalog(); }, { stateTopics: ["ops_catalog_proposals"] });
  return null;
}

/** Global pending-approval count: tool approvals across all bots plus pending
 *  catalog edit batches. Independent of notification read state. */
export function usePendingApprovalCount(): number {
  const tools = useChatStore((s) => countPendingApprovals(s.pendingApprovalsByBot));
  return tools + usePendingCatalogBatchCount();
}

export function usePendingApprovalList() {
  const byBot = useChatStore((s) => s.pendingApprovalsByBot);
  return useMemo(() => listPendingApprovals(byBot), [byBot]);
}
