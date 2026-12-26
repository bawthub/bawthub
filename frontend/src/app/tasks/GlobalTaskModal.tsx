"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { readArtifactPopup, withArtifactPopup } from "@/lib/artifactPopupUrl";
import { normalizeTaskRef } from "@/lib/taskLink";
import TaskModal from "@/app/(app)/(dashboard)/tasks/_components/TaskModal";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import {
  browserHistoryIndex,
  loadTaskModalOpening,
  observeHistoryWrites,
  pageRewriteOnClose,
  pageSearch,
  saveTaskModalOpening,
  readTaskModalParam,
  taskModalCloseSteps,
  taskModalDepth,
  taskModalRefMatches,
  withTaskModalDepth,
  withTaskModalParam,
  withTaskOnTop,
  type TaskModalOpening,
} from "./taskModalUrl";

type LoadedRef = { id: string; shortId: string };

/**
 * App-root singleton that renders the shared TaskModal for whatever task is
 * currently open in useTaskModalStore. Mounted once in AppLayoutClient so any
 * page or chrome element (overview panels, activity feed, notifications, the
 * all-tasks grid) can open a task popup without navigating off the page.
 *
 * The open popup is mirrored in the URL as `?taskModal=TASK-N` (TASK-1616 F9):
 * - opening pushes a history entry, so Back closes the popup;
 * - a URL with the param (reload, pasted link, legacy /tasks/tasks/:id)
 *   opens it;
 * - any navigation to a URL without it (Back, a link inside the popup)
 *   closes it;
 * - closing from the popup steps back past its own entries, or strips the
 *   param when the entry was not pushed here;
 * - however the popup closes onto the entry it opened over, that entry keeps
 *   a query the page wrote while the popup was open.
 */
export default function GlobalTaskModal() {
  const taskId = useTaskModalStore((s) => s.taskId);
  const closeTask = useTaskModalStore((s) => s.closeTask);
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const locationRef = useRef(location);
  // The open task's id paired with its TASK-N once loaded, so a URL that
  // shows TASK-N still matches a popup opened by cuid.
  const loadedRef = useRef<LoadedRef | null>(null);
  useEffect(() => {
    locationRef.current = location;
  });
  // The page entry the popup opened over: its history index and URL. Closing
  // steps back to it by index, which a page's own replace navigations keep,
  // rather than by the depth in location.state, which they drop (F9 r1).
  // It is also saved per history entry, so a reload or remount keeps it.
  const openingRef = useRef<TaskModalOpening | null>(null);
  // The page under the popup as of its newest URL write. When the popup
  // closes back onto its opening entry (browser Back, Escape, the close
  // button), that entry takes the query the page wrote while the popup was
  // open, so leaving the popup keeps it (F9 r1, Codex r1). Only writes
  // update it: Back or Forward between stacked popups moves to an older
  // entry, not to a newer page query (Loopy lineage 3).
  const popupPageRef = useRef<{ pathname: string; search: string } | null>(null);
  const rememberOpening = useCallback((loc: { pathname: string; search: string; state: unknown }, pushing: boolean) => {
    if (openingRef.current) return;
    const index = browserHistoryIndex();
    if (index === null) return;
    // A push opens over the current entry; a URL that already has the popup
    // sits `depth` entries above its page (0 for a pasted link or a reload of one).
    const depth = pushing ? 0 : taskModalDepth(loc.state);
    openingRef.current = { index: Math.max(0, index - depth), pathname: loc.pathname, search: pageSearch(loc.search) };
  }, []);

  const notePopupPage = useCallback((url: { pathname: string; search: string }) => {
    if (readTaskModalParam(url.search)) {
      popupPageRef.current = { pathname: url.pathname, search: pageSearch(url.search) };
    }
  }, []);
  // The router renders each URL change in a transition, so a page write
  // followed quickly by Back (before the write's render commits) never
  // reaches the effect below. While the popup is open, note every URL write
  // as it happens: by the Navigation API's currententrychange (writes only,
  // not traversals) where the browser has it, else by observing the history
  // writes themselves.
  useEffect(() => {
    if (!taskId) return;
    const note = () => notePopupPage(window.location);
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    if (!navigation) return observeHistoryWrites(window.history, note);
    const onEntryChange = (event: Event) => {
      if ((event as Event & { navigationType?: string }).navigationType !== "traverse") note();
    };
    navigation.addEventListener("currententrychange", onEntryChange);
    return () => navigation.removeEventListener("currententrychange", onEntryChange);
  }, [taskId, notePopupPage]);

  // URL → popup. Runs on navigation only, so it never races a store change
  // whose URL push is still in flight.
  useEffect(() => {
    const urlRef = readTaskModalParam(location.search);
    const store = useTaskModalStore.getState();
    if (urlRef) {
      // After a reload the in-memory record is gone; this entry's saved one
      // still knows the page (F9 r2).
      if (!openingRef.current) openingRef.current = loadTaskModalOpening(location.key, browserHistoryIndex());
      rememberOpening(location, false);
      if (openingRef.current) saveTaskModalOpening(location.key, openingRef.current);
      // A traversal (POP) inside an open popup stack lands on an older entry
      // and keeps the newest page query; anything else is the page's own URL.
      if (navigationType !== "POP" || !popupPageRef.current) {
        notePopupPage(location);
        // The live URL may already hold a later write.
        if (window.location.pathname === location.pathname) notePopupPage(window.location);
      }
      if (!taskModalRefMatches(urlRef, store.taskId, loadedRef.current)) store.openTask(urlRef);
      return;
    }
    const opening = openingRef.current;
    const page = popupPageRef.current;
    openingRef.current = null;
    popupPageRef.current = null;
    if (store.taskId) store.closeTask();
    // Only on the entry the popup opened over, never another entry or page.
    if (!opening || !page || opening.index !== browserHistoryIndex() || opening.pathname !== location.pathname) return;
    const rewrite = pageRewriteOnClose(opening, page);
    // A Playground item the task was opened from stays open.
    const search = rewrite === null ? null : withArtifactPopup(rewrite, readArtifactPopup(location.search));
    if (search !== null && search !== location.search) {
      navigate({ pathname: location.pathname, search, hash: location.hash }, { replace: true, state: location.state });
    }
  }, [location, navigationType, navigate, rememberOpening, notePopupPage]);

  // Popup → URL. Acts only on a real change of the open task: on mount the
  // URL → popup effect above has just opened the task from the URL, and this
  // render's null must not read as a close that strips the param.
  const previousTaskIdRef = useRef(taskId);
  useEffect(() => {
    const previous = previousTaskIdRef.current;
    previousTaskIdRef.current = taskId;
    if (previous === taskId) return;
    const current = locationRef.current;
    const urlRef = readTaskModalParam(current.search);
    if (taskId) {
      if (taskModalRefMatches(urlRef, taskId, loadedRef.current)) return;
      const depth = urlRef ? taskModalDepth(current.state) + 1 : 1;
      // A cached task reports its TASK-N before this effect runs (child
      // effects run first), so it can go straight into the URL.
      const loaded = loadedRef.current;
      const ref = loaded && loaded.id === taskId ? loaded.shortId : taskId;
      rememberOpening(current, true);
      navigate(
        { pathname: current.pathname, search: withTaskOnTop(current.search, ref), hash: current.hash },
        { state: withTaskModalDepth(current.state, depth) },
      );
      return;
    }
    if (!urlRef) return;
    const opening = openingRef.current;
    const steps = taskModalCloseSteps(opening?.index ?? null, browserHistoryIndex(), taskModalDepth(current.state));
    if (steps > 0) {
      // Landing on the opening entry re-applies the page's query (above).
      navigate(-steps);
    } else {
      // The page's newest query: its last write while the popup was open
      // (perhaps on a stacked popup's entry since left by Back), else the
      // live URL, so a write not yet rendered is kept.
      const page = popupPageRef.current;
      const live = window.location.pathname === current.pathname ? window.location.search : current.search;
      const search = pageSearch(page && page.pathname === current.pathname ? page.search : live);
      navigate(
        { pathname: current.pathname, search: withArtifactPopup(search, readArtifactPopup(live)), hash: current.hash },
        { replace: true, state: current.state },
      );
    }
  }, [taskId, navigate, rememberOpening]);

  // Once the task loads, show its TASK-N in the URL instead of a cuid. This
  // runs here, on the live location, not in the load callback: the popup's
  // effects run before this component's, so the callback can see a location
  // from before the open task's push and would replace that entry.
  const [loaded, setLoaded] = useState<LoadedRef | null>(null);
  const handleLoaded = useCallback((task: LoadedRef) => {
    const openId = useTaskModalStore.getState().taskId;
    if (!openId || (openId !== task.id && normalizeTaskRef(openId) !== task.shortId)) return;
    const next = { id: openId, shortId: task.shortId };
    loadedRef.current = next;
    setLoaded(next);
  }, []);
  useEffect(() => {
    if (!taskId || !loaded || loaded.id !== taskId) return;
    // The live URL, so a page write not yet rendered is kept.
    if (window.location.pathname !== location.pathname) return;
    const search = window.location.search;
    const urlRef = readTaskModalParam(search);
    // Only rewrite a URL that already names this task by another ref.
    if (!urlRef || urlRef === loaded.shortId || !taskModalRefMatches(urlRef, taskId, null)) return;
    navigate(
      { pathname: location.pathname, search: withTaskModalParam(search, loaded.shortId), hash: location.hash },
      { replace: true, state: location.state },
    );
  }, [loaded, location, taskId, navigate]);

  if (!taskId) return null;
  return <TaskModal taskId={taskId} onClose={closeTask} onLoaded={handleLoaded} />;
}
