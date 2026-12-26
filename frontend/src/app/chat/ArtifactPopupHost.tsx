"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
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
  const queryClient = useQueryClient();
  const id = readArtifactPopup(location.search);
  const pushed = (location.state as PopupState)?.artifactPopup;

  const open = useEffectEvent((request: { id: string; beside: boolean }) => {
    // The live address, so a page write not yet rendered is kept.
    const { pathname, search, hash } = window.location;
    const onTop = artifactPopupOnTop(search);
    if (readArtifactPopup(search) === request.id) {
      // Under a task: closing the task brings it back up.
      if (!onTop) useTaskModalStore.getState().closeTask();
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

  // Stepping back is not instant; a second close must not step back again.
  const closing = useRef(false);
  useEffect(() => { closing.current = false; }, [location]);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (pushed) navigate(-1);
    else {
      navigate({ pathname: location.pathname, search: withArtifactPopup(window.location.search, null), hash: location.hash },
        { replace: true, state: location.state });
    }
  }, [pushed, navigate, location]);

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

  if (!id) return null;
  return (
    <ArtifactPopup key={id} id={id} beside={!!pushed?.beside} covered={!artifactPopupOnTop(location.search)} onClose={close} />
  );
}

const besidePinned = () => paneBesidePinned(document);
const wholeWindow = () => null;

function ArtifactPopup({ id, beside, covered, onClose }: { id: string; beside: boolean; covered: boolean; onClose: () => void }) {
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
      onClosed={onClose} covered={covered} anchor={beside ? besidePinned : wholeWindow} />
  );
}
