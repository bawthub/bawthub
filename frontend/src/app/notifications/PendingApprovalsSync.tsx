"use client";

import { useMemo } from "react";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useAppStore } from "../useAppStore";
import { useChatStore } from "../chat/useChatStore";
import { countPendingApprovals, listPendingApprovals } from "./pendingApprovals";
import { useCrossBotApprovalsHydration } from "./useCrossBotApprovalsHydration";

/** Layout singleton: keeps every agent bot's approval bucket hydrated. Renders nothing. */
export default function PendingApprovalsSync() {
  const { bots } = useBots();
  const userId = useAppStore((s) => s.selectedUser).trim();
  const botIdsKey = useMemo(() => bots.filter(isAgentBot).map((b) => b.slug).join("\0"), [bots]);
  useCrossBotApprovalsHydration(botIdsKey, userId);
  return null;
}

/** Global pending-approval count (all bots). Independent of notification read state. */
export function usePendingApprovalCount(): number {
  return useChatStore((s) => countPendingApprovals(s.pendingApprovalsByBot));
}

export function usePendingApprovalList() {
  const byBot = useChatStore((s) => s.pendingApprovalsByBot);
  return useMemo(() => listPendingApprovals(byBot), [byBot]);
}
