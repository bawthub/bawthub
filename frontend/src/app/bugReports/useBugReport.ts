"use client";

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { create } from "zustand";
import { onAppEvent } from "@/lib/appEvents";
import { fetchBugReport, parseBugReportChange, type BugReport, type BugReportChange, type ReportText } from "@/lib/bugReports";
import { POPUP_OPEN_ATTRIBUTE } from "@/lib/ui/PopupShell";

export const BUG_REPORT_KEY = "bug-report";

interface BugReportStore {
  /** The report whose popup is open. */
  receipt: string | null;
  /** Edits not sent yet, so closing the popup keeps them. */
  edits: Record<string, ReportText>;
  open: (receipt: string) => void;
  close: () => void;
  edit: (receipt: string, text: ReportText | null) => void;
}

/** One popup for the whole app (BugReportHost), opened by a new report or from its chat row. */
export const useBugReportStore = create<BugReportStore>((set) => ({
  receipt: null,
  edits: {},
  open: (receipt) => set({ receipt }),
  close: () => set({ receipt: null }),
  edit: (receipt, text) => set(({ edits }) => {
    const next = { ...edits };
    if (text) next[receipt] = text;
    else delete next[receipt];
    return { edits: next };
  }),
}));

/** One report: read once, then kept by its event (BugReportHost). */
export function useBugReport(receipt: string) {
  return useQuery({
    queryKey: [BUG_REPORT_KEY, receipt],
    queryFn: ({ signal }) => fetchBugReport(receipt, signal),
    staleTime: Infinity,
    retry: false,
  });
}

export function patchBugReport(client: QueryClient, receipt: string, patch: Partial<BugReport>) {
  client.setQueryData<BugReport>([BUG_REPORT_KEY, receipt], (old) => old && { ...old, ...patch });
}

/** Whether the person is in the middle of writing something. An empty box that only has the cursor isn't that. */
function writing(): boolean {
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value.trim() !== "";
  return el instanceof HTMLElement && el.isContentEditable && el.innerText.trim() !== "";
}

const offered = new Set<string>();

/** Whether a new report may open its popup in the chat with `botId` now. Its row in the chat is always there. */
export function mayOffer(change: BugReportChange, botId: string, userId: string): boolean {
  return change.isNew && change.botId === botId && change.userId === userId && !offered.has(change.receipt)
    && document.visibilityState === "visible"
    && !document.documentElement.hasAttribute(POPUP_OPEN_ATTRIBUTE) && !document.querySelector('[role="dialog"][aria-modal="true"]')
    && !writing();
}

/** Opens a report the bot of this chat has just written, once, if the person is there and not busy. No bot while a past conversation is shown. */
export function useOfferBugReport(botId: string | null, userId: string) {
  useEffect(() => onAppEvent("app:bug-report-changed", (detail) => {
    const change = parseBugReportChange(detail);
    if (!change || !botId || !mayOffer(change, botId, userId)) return;
    offered.add(change.receipt);
    useBugReportStore.getState().open(change.receipt);
  }), [botId, userId]);
}
