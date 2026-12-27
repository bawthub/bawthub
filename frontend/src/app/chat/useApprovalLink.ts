"use client";

import { useEffect, useRef } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { browserHistoryIndex } from "@/app/tasks/taskModalUrl";
import { chatRouteBot } from "@/lib/botRoute";
import { useApprovalModalStore, type OpenApproval } from "./useApprovalModalStore";

/** `/chat/<bot>?approval=<id>`: where a phone notification lands (llm-bawt `approval_link`). */
export const APPROVAL_PARAM = "approval";

/** Opens the approval an address names, then drops the parameter: from there
 *  the popup keeps its own history entry (useApprovalBackStep). */
export function useApprovalLink() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const requestId = params.get(APPROVAL_PARAM)?.trim();
    const botId = chatRouteBot(location.pathname);
    if (!requestId || !botId) return;
    params.delete(APPROVAL_PARAM);
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash },
      { replace: true, state: location.state });
    useApprovalModalStore.getState().openApproval(requestId, botId);
  }, [location, navigate]);
}

/** On the history entry an open popup sits on. */
type EntryState = { approvalPopup?: OpenApproval } | null;

const LEFT_KEY = "bawthub.approvalPopup.left";
/** Entries of popups closed from a page further on, kept with the tab as its history is. */
function leftEntries(): string[] {
  try {
    const kept: unknown = JSON.parse(window.sessionStorage.getItem(LEFT_KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((each) => typeof each === "string") : [];
  } catch { return []; }
}
function markLeft(entry: string, isLeft: boolean) {
  const others = leftEntries().filter((each) => each !== entry);
  try { window.sessionStorage.setItem(LEFT_KEY, JSON.stringify(isLeft ? [...others, entry] : others)); }
  catch { /* Without storage, Back shows that popup again. */ }
}

/**
 * Gives the open popup a history entry over its page, however it was opened
 * (TASK-4298): Back closes it and leaves the page alone, closing it steps back
 * off the entry, and a reload brings it back. Its history index tells whether
 * that entry is still the current one, which a page rewriting its own address
 * doesn't change. Closed after a link in it led to another page, its entry is
 * left behind under that page, so stepping onto it moves on past it.
 */
export function useApprovalBackStep() {
  const open = useApprovalModalStore((s) => s.open);
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const entry = useRef<number | null>(null);
  const last = useRef<number | null>(null);

  useEffect(() => {
    const index = browserHistoryIndex();
    const forward = index !== null && last.current !== null && index > last.current;
    last.current = index;
    if (navigationType !== "POP") return;
    const store = useApprovalModalStore.getState();
    if (store.open) {
      if (entry.current === null || index === null || index >= entry.current) return;
      entry.current = null;
      store.closeApproval();
      return;
    }
    const kept = (location.state as EntryState)?.approvalPopup;
    if (!kept) return;
    if (leftEntries().includes(`${index}/${kept.requestId}`)) navigate(forward ? 1 : -1);
    else store.openApproval(kept.requestId, kept.botId, kept.closesWhenDecided);
  }, [location, navigationType, navigate]);

  const shown = useRef<string | null>(null);
  const requestId = open?.requestId ?? null;
  const botId = open?.botId ?? null;
  useEffect(() => {
    if (shown.current === requestId) return;
    const previous = shown.current;
    shown.current = requestId;
    const index = browserHistoryIndex();
    const own = entry.current !== null && entry.current === index;
    if (!requestId || !botId) {
      if (own) navigate(-1);
      else if (entry.current !== null) markLeft(`${entry.current}/${previous}`, true);
      entry.current = null;
      return;
    }
    // The live entry: the router renders an address change a moment later.
    const { pathname, search, hash } = window.location;
    const state = (window.history.state as { usr?: EntryState } | null)?.usr ?? null;
    if (state?.approvalPopup?.requestId === requestId) {
      entry.current = index; // Reopened from its own entry.
      return;
    }
    const { closesWhenDecided } = useApprovalModalStore.getState().open ?? {};
    navigate({ pathname, search, hash }, { replace: own, state: { ...state, approvalPopup: { requestId, botId, closesWhenDecided } } });
    const now = browserHistoryIndex();
    entry.current = own || now !== index ? now : null;
    markLeft(`${now}/${requestId}`, false);
  }, [requestId, botId, navigate]);
}
