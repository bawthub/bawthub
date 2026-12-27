"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { openArtifact, PlaygroundOpenError } from "@/app/(app)/(dashboard)/playground/api";
import { useMailbox } from "@/app/(app)/(dashboard)/playground/mailbox";
import { notify } from "@/lib/notifications/notify";
import { readTaskModalParam } from "@/app/tasks/taskModalUrl";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { artifactPopupOnTop, readArtifactPopup, withArtifactPopup } from "@/lib/artifactPopupUrl";
import dynamic from "@/lib/lazyImport";
import { normalizeTaskRef } from "@/lib/taskLink";
import { LoadingPopup } from "@/lib/ui/LoadingPopup";
import { useBots } from "@/lib/useBots";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { onArtifactPopupRequest, paneBesidePinned } from "@/lib/openArtifactPopup";

const PlaygroundViewer = dynamic(
  async () => ({ default: (await import("@/app/(app)/(dashboard)/playground/PlaygroundViewer")).PlaygroundViewer }),
  { preload: true, loading: ({ onClosed }) => <LoadingPopup label="Playground item" onClose={onClosed} /> },
);

/** Browsers stop counting here, so a full history can't show whether anything was added. */
const HISTORY_LIMIT = 50;

/** On the history entry an item was opened with: closing steps back off it. */
type PopupState = { artifactPopup?: { beside: boolean } } | null;

/**
 * Shows a Playground item over any page (TASK-4144). The open item is in the
 * page's address (`?pgItem=`), like the task popup: Back closes it, a reload
 * reopens it, and an item and a task opened from each other stack.
 */
export default function ArtifactPopupHost() {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const queryClient = useQueryClient();
  const id= readArtifactPopup(location.search);
  const pushed = (location.state as PopupState)?.artifactPopup;

  // Closing hides the item at once, whatever the browser's history does after.
  const [closed, setClosed] = useState<string | null>(null);
  if (closed && closed !== id) setClosed(null);
  // How long the history was right after the item's entry was added. A framed
  // page adds its own steps to it, which the page around it can't see (TASK-4273).
  const added = useRef<{ key: string; length: number } | null>(null);
  useLayoutEffect(() => {
    if (id && navigationType === "PUSH") added.current = { key: location.key, length: window.history.length };
  }, [id, navigationType, location.key]);

  const open = useEffectEvent((request: { id: string; beside: boolean }) => {
    // The live address, so a page write not yet rendered is kept.
    const { pathname, search, hash } = window.location;
    const onTop = artifactPopupOnTop(search);
    if (readArtifactPopup(search) === request.id) {
      // Under a task: closing the task brings it back up.
      if (!onTop) useTaskModalStore.getState().closeTask();
      setClosed(null);
      return;
    }
    navigate(
      { pathname, search: withArtifactPopup(search, request.id), hash },
      // One item at a time: picking another swaps it, so one close still leaves.
      onTop ? { replace: true, state: location.state }
        : { state: { ...(location.state as object | null), artifactPopup: { beside: request.beside } } },
    );
  });
  useEffect(() => onArtifactPopupRequest((request) => open(request)), []);

  // The step back below is the item closing, not the user pressing Back.
  const leavingRef = useRef(false);
  const close = useCallback(() => {
    if (closed) return;
    leavingRef.current = true;
    setClosed(id);
    const length = window.history.length;
    // One step back leaves the item's entry only if nothing was added since.
    // Otherwise the item comes out of the address where it is: Back may then do
    // nothing once or twice, but never brings the item back.
    if (pushed && added.current?.key === location.key && added.current.length === length && length < HISTORY_LIMIT) navigate(-1);
    else {
      navigate({ pathname: location.pathname, search: withArtifactPopup(window.location.search, null), hash: location.hash },
        { replace: true, state: location.state });
    }
  }, [id, closed, pushed, navigate, location]);

  // A link inside the item to the task right under it goes back to that task.
  const taskAsked = useEffectEvent((asked: string | null, openTask: string | null) => {
    if (!asked || !openTask || !artifactPopupOnTop(window.location.search)) return;
    const under = readTaskModalParam(window.location.search);
    const shortId = queryClient.getQueryData<{ shortId?: string }>(["task", openTask])?.shortId;
    const same = asked === openTask
      || (normalizeTaskRef(asked) === under && (normalizeTaskRef(openTask) === under || shortId === under));
    if (same) close();
  });
  useEffect(() => useTaskModalStore.subscribe((state, previous) => taskAsked(state.taskId, previous.taskId)), []);

  if (!id || closed === id) return null;
  return (
    <ArtifactPopup key={id} id={id} beside={!!pushed?.beside} covered={!artifactPopupOnTop(location.search)} leavingRef={leavingRef} onClose={close} />
  );
}

const besidePinned = () => paneBesidePinned(document);
const wholeWindow = () => null;

function ArtifactPopup({ id, beside, covered, leavingRef, onClose }: {
  id: string; beside: boolean; covered: boolean; leavingRef: RefObject<boolean>; onClose: () => void;
}) {
  useLayoutEffect(() => { leavingRef.current = false; }, [leavingRef]);
  const { bots } = useBots();
  const { refresh } = useMailbox();
  // Opening marks it read. Not under the "playground" keys, which refresh would reopen.
  const { data: opened, error } = useQuery({
    queryKey: ["artifact-popup", id],
    queryFn: () => openArtifact(id),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  useEffect(() => {
    if (!opened) return;
    refresh();
    return refresh;
  }, [opened, refresh]);

  const failed = useEffectEvent((reason: Error) => {
    const gone = reason instanceof PlaygroundOpenError;
    if (gone || !serverErrorAlreadyShown(reason)) notify.error(gone ? "That Playground item is in Trash or was deleted." : "Couldn't open the Playground item. Try again.",
      { dedupeKey: `playground-${id}` });
    refresh();
    onClose();
  });
  useEffect(() => { if (error) failed(error); }, [error]);

  // Popups that were already open step under the item while it is on top. A
  // reload can mount the task under it later, so its opening counts too.
  const underTask = useTaskModalStore((state) => state.taskId);
  const shown = !!opened && !covered;
  useLayoutEffect(() => {
    if (!shown) return;
    const under = [...document.querySelectorAll("[data-viewport-overlay]")];
    for (const popup of under) popup.setAttribute("data-under-artifact", "");
    return () => { for (const popup of under) popup.removeAttribute("data-under-artifact"); };
  }, [shown, underTask]);

  if (!opened) return covered || error ? null : <LoadingPopup label="Playground item" onClose={onClose} />;
  const sender = opened.artifact.sender_bot_id;
  return (
    <PlaygroundViewer opened={opened} senderName={bots.find((bot) => bot.slug === sender)?.name ?? sender}
      onClosed={onClose} leavingRef={leavingRef} covered={covered} anchor={beside ? besidePinned : wholeWindow} />
  );
}
