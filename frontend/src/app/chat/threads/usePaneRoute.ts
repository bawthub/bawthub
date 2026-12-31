"use client";

import { useCallback, useMemo, useState } from "react";
import type { PaneRoute } from "@/lib/paneRoute";
import { tabIsInPrivateThread } from "./privateTab";
import { isThreadIdShaped } from "./useSelectedThread";

const keyOf = (botId: string) => `bawthub:pane-thread:${botId}`;

/** The private conversation this tab still has open in the bot's side pane: a
 *  reload keeps it, as it does for the one in the address. */
function reopened(botId: string): string | null {
  try {
    const id = window.sessionStorage.getItem(keyOf(botId));
    return id && tabIsInPrivateThread(id) ? id : null;
  } catch { return null; }
}

function remember(botId: string, thread: string | null): void {
  try {
    if (thread) window.sessionStorage.setItem(keyOf(botId), thread);
    else window.sessionStorage.removeItem(keyOf(botId));
  } catch { /* Storage is off: a reload shows the main chat. */ }
}

/** The conversation `url` names when it is one of the bot's own; undefined for
 *  any other page, and for a link to a message or a call. */
export function ownThread(url: string, botId: string): string | null | undefined {
  const { pathname, searchParams } = new URL(url, "http://pane");
  if (searchParams.has("message") || searchParams.has("call")) return undefined;
  const base = `/chat/${encodeURIComponent(botId)}`;
  if (pathname === base) return null;
  if (!pathname.startsWith(`${base}/`)) return undefined;
  const id = decodeURIComponent(pathname.slice(base.length + 1));
  return isThreadIdShaped(id) ? id : undefined;
}

/**
 * TASK-5004: the conversation of a pane the address doesn't name. Sending it
 * through the address made its bot the main one, which closed the chat beside
 * it. Null for the pane the address does name.
 */
export function usePaneRoute(botId: string, isUrlPane: boolean): PaneRoute | null {
  const [shown, setShown] = useState(() => ({ botId, thread: isUrlPane ? null : reopened(botId) }));
  // The address, or another bot, took the pane over.
  if (shown.botId !== botId || (isUrlPane && shown.thread)) setShown({ botId, thread: null });
  const thread = shown.botId === botId ? shown.thread : null;
  const open = useCallback((url: string) => {
    const next = ownThread(url, botId);
    if (next === undefined) return false;
    remember(botId, next);
    setShown({ botId, thread: next });
    return true;
  }, [botId]);
  return useMemo(() => (isUrlPane ? null : { thread, open }), [isUrlPane, thread, open]);
}
