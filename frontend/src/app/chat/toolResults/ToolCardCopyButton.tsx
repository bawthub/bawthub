"use client";

/**
 * TASK-3199: the tool card's one copy button. It copies the tool, server,
 * time, duration, full request and full response as one block. A result the
 * card only previews is fetched in full first, from the same query the
 * inspector and readable bodies use.
 */

import React, { useCallback, useContext, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { fetchCompleteToolResult } from "../activity/toolResultApi";
import { useChatPaneBot } from "../chatPaneBot";
import { useAppStore } from "../../useAppStore";
import { copyText } from "../clipboard";
import { toolCardCopyText } from "./toolCardCopy";
import { shouldFetchComplete, toolResultFullKey } from "./useCompleteToolResult";

/**
 * Safari drops the click's permission across an `await`, so a text that still
 * has to be fetched goes in as a pending ClipboardItem where that API exists.
 */
async function copyPending(text: Promise<string>): Promise<boolean> {
  const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (clip?.write && typeof ClipboardItem !== "undefined" && window.isSecureContext) {
    try {
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      // A write refused at once never reads the item; `text` below still reports the failure.
      blob.catch(() => {});
      await clip.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    } catch {
      // fall through to the plain path
    }
  }
  try {
    return await copyText(await text);
  } catch {
    return false;
  }
}

export default function ToolCardCopyButton({ call }: { call: ToolActivityCall }) {
  // Optional: a header-only card may render where no query client is mounted.
  const queryClient = useContext(QueryClientContext);
  const botId = useChatPaneBot() ?? "";
  const userId = useAppStore((state) => state.selectedUser);
  const [copied, setCopied] = useState(false);

  const copy = useCallback(async (event: React.MouseEvent<HTMLButtonElement>) => {
    // Copying must never toggle the card it sits on.
    event.stopPropagation();
    event.preventDefault();
    const meta = call.resultMeta;
    const recordId = meta?.recordId;
    let ok: boolean;
    if (recordId != null && shouldFetchComplete(meta) && botId && userId) {
      const full = queryClient
        ? queryClient.fetchQuery({
          queryKey: toolResultFullKey(recordId, botId, userId),
          queryFn: ({ signal }) => fetchCompleteToolResult(recordId, botId, userId, signal),
          staleTime: Infinity,
          gcTime: 10 * 60_000,
          retry: false,
        })
        : fetchCompleteToolResult(recordId, botId, userId);
      // If the stored result can't be read, copy what the card holds rather than nothing.
      ok = await copyPending(full.then(
        (response) => toolCardCopyText(call, { response }),
        () => toolCardCopyText(call),
      ));
    } else {
      ok = await copyText(toolCardCopyText(call));
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  }, [botId, call, queryClient, userId]);

  return (
    <button
      type="button"
      onClick={copy}
      data-testid="tool-card-copy"
      title="Copy tool, request and response"
      aria-label={copied ? "Copied" : "Copy tool, request and response"}
      className="shrink-0 rounded p-0.5 text-white/40 transition-colors hover:bg-white/10 hover:text-white/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}
