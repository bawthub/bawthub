"use client";

import { RefreshCw } from "lucide-react";
import dynamic from "@/lib/lazyImport";
import type { ChatUIProps } from "./ChatUIBody";
import { SPLIT_WIDE_QUERY, useSplitView } from "./useSplitView";

/** The chat pane for the app shell, so pages with no chat don't wait for its code. */
const LazyChatUI = dynamic<ChatUIProps>(() => import("./ChatUI"), {
  preload: true,
  loading: () => (
    <div role="status" className="flex h-full items-center justify-center">
      <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-body text-white/70">
        <RefreshCw className="w-4 h-4 animate-spin" />
        Loading conversation...
      </div>
    </div>
  ),
});
export default LazyChatUI;

/** Fetch the chat alongside the app shell when this page opens with one on screen. */
export async function loadOpeningChat(): Promise<void> {
  const chatRoute = /^\/chat(\/|$)/.test(window.location.pathname);
  const pinned = !!useSplitView.getState().pinnedBot && window.matchMedia(SPLIT_WIDE_QUERY).matches;
  // On failure the pane itself retries and reports.
  if (chatRoute || pinned) await LazyChatUI.load().catch(() => {});
}
