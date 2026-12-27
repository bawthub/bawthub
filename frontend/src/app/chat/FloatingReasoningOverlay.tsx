"use client";

import React from "react";
import { createPortal } from "react-dom";
import type { BotColorPalette } from "@/lib/botColorUtils";
import FloatingReasoningWindow from "./FloatingReasoningWindow";
import ReasoningTopDrawer from "./ReasoningTopDrawer";
import {
  clampDraggedOffset,
  clampWindowGeometry,
  resizeWindowGeometry,
  type DragPoint,
  type DragRect,
  type ResizeDirection,
  type WindowGeometry,
} from "./reasoning/floatingReasoningDrag";
import {
  clearFloatingReasoningGeometry,
  isDefaultSpot,
  readFloatingReasoningGeometry,
  writeFloatingReasoningGeometry,
} from "./reasoning/floatingReasoningGeometry";
import { useActiveReasoning } from "./reasoning/useActiveReasoning";
import { useDisplayedLiveUpstreamStatus } from "./status/liveUpstreamStatus";
import { selectVisibleReasoning } from "./reasoning/visibleReasoning";
import type { Message } from "./messageTypes";
import { useChatStore } from "./useChatStore";
import { useTurnActivity } from "./reasoning/useTurnActivity";
import { useFrameThrottledValue } from "./reasoning/useFrameThrottledValue";
import { useReasoningWindowMode } from "./reasoning/reasoningWindowMode";
import { useTouchDevice } from "./viewport/useTouchDevice";
import { useIsWide } from "./useSplitView";

const KEYBOARD_STEP = 16;
const DEFAULT_HEIGHT = 200;
const MINIMUM_SIZE = { width: 280, height: 120 };

interface DragState {
  pointerId: number;
  startPointer: DragPoint;
  startGeometry: WindowGeometry;
  surfaceRect: DragRect;
  bounds: DragRect;
}

interface ResizeState {
  pointerId: number;
  startPointer: DragPoint;
  startGeometry: WindowGeometry;
  direction: ResizeDirection;
}

function rectShape(rect: DOMRect): DragRect {
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
}

function sameGeometry(a: WindowGeometry, b: WindowGeometry): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function viewportBounds(): DragRect {
  return { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
}

/** Optional desktop pop-out for live reasoning; by default it reads inside the reply (TASK-3102). */
export default function FloatingReasoningOverlay({
  botId,
  botName,
  botAvatar,
  botAvatarRender,
  botPalette,
  sessionId,
  messages,
  onStopTurn,
  onResumeTurn,
}: {
  botId: string;
  botName: string;
  botAvatar?: string | null;
  botAvatarRender?: string | null;
  botPalette: BotColorPalette;
  sessionId: string | null;
  messages: Message[];
  onStopTurn?: (turnId: string) => void | Promise<void>;
  onResumeTurn?: (turnId: string, userMessageId: string, instruction?: string) => void | Promise<void>;
}) {
  const [reading, setReading] = React.useState(false);
  const stream = useActiveReasoning(botId, sessionId, reading);
  const [mode, setMode] = useReasoningWindowMode();
  const isTouch = useTouchDevice();
  const isWide = useIsWide();
  const [geometry, setGeometry] = React.useState<WindowGeometry | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const [resizing, setResizing] = React.useState(false);
  const anchorBoxRef = React.useRef<HTMLDivElement | null>(null);
  const anchorRef = React.useRef<HTMLDivElement | null>(null);
  const surfaceRef = React.useRef<HTMLDivElement | null>(null);
  const geometryRef = React.useRef<WindowGeometry | null>(null);
  // The user moved or sized the window; until then it follows the anchor.
  const placedRef = React.useRef(false);
  const dragRef = React.useRef<DragState | null>(null);
  const resizeRef = React.useRef<ResizeState | null>(null);
  const userMessageOrder = React.useMemo(
    () => messages.filter((message) => message.role === "user" && message.id).map((message) => message.id!),
    [messages],
  );
  const displayedMessageIds = React.useMemo(() => new Set(userMessageOrder), [userMessageOrder]);
  // Prefer the stream's own phase only while it is the newest turn in the pane.
  const latestUserMessageId = userMessageOrder[userMessageOrder.length - 1];
  const preferredMessageId = stream?.live && (!latestUserMessageId || stream.userMessageId === latestUserMessageId)
    ? stream.userMessageId : undefined;
  const phase = useDisplayedLiveUpstreamStatus(botId, displayedMessageIds, preferredMessageId);
  const deferredStream = React.useDeferredValue(stream);
  // A phase can precede the first reasoning delta; a newer turn never shows an
  // older turn's reasoning (TASK-2703).
  const visibleStream = selectVisibleReasoning(stream, deferredStream, phase, userMessageOrder);
  const visiblePhase = phase?.userMessageId === visibleStream?.userMessageId ? phase : null;
  const activity = useTurnActivity(botId, visibleStream);
  // TASK-2052: render live reasoning at most once per frame, not per delta.
  const shownReasoning = useFrameThrottledValue(
    visibleStream?.reasoning ?? "", !!visibleStream?.live, visibleStream?.userMessageId,
  );
  const visibleTurnId = visibleStream?.userMessageId;
  const hasPendingQuestion = useChatStore(
    (s) => Object.keys(s.pendingQuestionsByBot[botId] ?? {}).length > 0,
  );
  const popout = mode === "popout" && !isTouch;
  const onReadingChange = React.useCallback((next: boolean) => setReading(next), []);

  const showGeometry = React.useCallback((next: WindowGeometry) => {
    geometryRef.current = next;
    setGeometry(next);
  }, []);

  /** Keep a spot the user chose. */
  const placeWindow = React.useCallback((next: WindowGeometry) => {
    placedRef.current = true;
    showGeometry(next);
    writeFloatingReasoningGeometry(botId, next);
  }, [botId, showGeometry]);

  const defaultGeometry = React.useCallback((): WindowGeometry | null => {
    const anchor = anchorRef.current;
    if (!anchor) return null;
    const rect = anchor.getBoundingClientRect();
    return clampWindowGeometry(
      { x: rect.left, y: rect.top, width: rect.width, height: DEFAULT_HEIGHT },
      viewportBounds(),
      MINIMUM_SIZE,
    );
  }, []);

  /** Put the window where it belongs now: the user's spot, else the anchor. */
  const settleWindow = React.useCallback(() => {
    if (dragRef.current || resizeRef.current) return;
    const fallback = defaultGeometry();
    if (!fallback) return;
    const stored = readFloatingReasoningGeometry(botId);
    if (stored && !isDefaultSpot(stored, fallback)) placedRef.current = true;
    const chosen = placedRef.current ? stored ?? geometryRef.current : null;
    const next = chosen ? clampWindowGeometry(chosen, viewportBounds(), MINIMUM_SIZE) : fallback;
    if (geometryRef.current && sameGeometry(geometryRef.current, next)) return;
    showGeometry(next);
  }, [botId, defaultGeometry, showGeometry]);

  const resetGeometry = React.useCallback(() => {
    clearFloatingReasoningGeometry(botId);
    placedRef.current = false;
    settleWindow();
  }, [botId, settleWindow]);

  // The anchor box is as tall as the menu and the rows under it, so a row coming
  // or going resizes it, as does a pane or panel changing width. A pending
  // question remounts the box, so it re-runs this.
  React.useLayoutEffect(() => {
    const box = anchorBoxRef.current;
    if (!popout || !visibleTurnId || !box) return;
    const observer = new ResizeObserver(settleWindow);
    observer.observe(box);
    window.addEventListener("resize", settleWindow);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", settleWindow);
    };
  }, [visibleTurnId, popout, hasPendingQuestion, settleWindow]);

  const applyLiveGeometry = React.useCallback((next: WindowGeometry) => {
    geometryRef.current = next;
    const surface = surfaceRef.current;
    if (!surface) return;
    surface.style.left = `${next.x}px`;
    surface.style.top = `${next.y}px`;
    surface.style.width = `${next.width}px`;
    surface.style.height = `${next.height}px`;
  }, []);

  const onHeaderPointerDown = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    if ((event.pointerType === "mouse" && event.button !== 0) || dragRef.current || resizeRef.current) return;
    const surface = surfaceRef.current;
    const current = geometryRef.current;
    if (!surface || !current) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startPointer: { x: event.clientX, y: event.clientY },
      startGeometry: current,
      surfaceRect: rectShape(surface.getBoundingClientRect()),
      bounds: viewportBounds(),
    };
    setDragging(true);
  }, []);

  const onHeaderPointerMove = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const position = clampDraggedOffset(
      drag.startGeometry,
      { x: event.clientX - drag.startPointer.x, y: event.clientY - drag.startPointer.y },
      drag.surfaceRect,
      drag.bounds,
    );
    applyLiveGeometry({ ...drag.startGeometry, ...position });
  }, [applyLiveGeometry]);

  const onHeaderPointerUp = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
    const current = geometryRef.current;
    if (current && !sameGeometry(current, drag.startGeometry)) placeWindow(current);
    else settleWindow();
  }, [placeWindow, settleWindow]);

  const onHeaderKeyDown = React.useCallback<React.KeyboardEventHandler<HTMLDivElement>>((event) => {
    if (event.key === "Home") {
      event.preventDefault();
      resetGeometry();
      return;
    }
    const delta: DragPoint | null =
      event.key === "ArrowLeft" ? { x: -KEYBOARD_STEP, y: 0 }
        : event.key === "ArrowRight" ? { x: KEYBOARD_STEP, y: 0 }
          : event.key === "ArrowUp" ? { x: 0, y: -KEYBOARD_STEP }
            : event.key === "ArrowDown" ? { x: 0, y: KEYBOARD_STEP }
              : null;
    const surface = surfaceRef.current;
    const current = geometryRef.current;
    if (!delta || !surface || !current) return;

    event.preventDefault();
    const position = clampDraggedOffset(current, delta, rectShape(surface.getBoundingClientRect()), viewportBounds());
    placeWindow({ ...current, ...position });
  }, [placeWindow, resetGeometry]);

  const beginResize = React.useCallback(
    (direction: ResizeDirection): React.PointerEventHandler<HTMLDivElement> =>
      (event) => {
        if ((event.pointerType === "mouse" && event.button !== 0) || resizeRef.current || dragRef.current) return;
        const current = geometryRef.current;
        if (!current) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        resizeRef.current = {
          pointerId: event.pointerId,
          startPointer: { x: event.clientX, y: event.clientY },
          startGeometry: current,
          direction,
        };
        setResizing(true);
      },
    [],
  );

  const onResizeMove = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    applyLiveGeometry(
      resizeWindowGeometry(
        resize.startGeometry,
        resize.direction,
        { x: event.clientX - resize.startPointer.x, y: event.clientY - resize.startPointer.y },
        viewportBounds(),
        MINIMUM_SIZE,
      ),
    );
  }, [applyLiveGeometry]);

  const onResizeUp = React.useCallback<React.PointerEventHandler<HTMLDivElement>>((event) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    resizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setResizing(false);
    const current = geometryRef.current;
    if (current && !sameGeometry(current, resize.startGeometry)) placeWindow(current);
    else settleWindow();
  }, [placeWindow, settleWindow]);

  const onResizeHandleKeyDown = React.useCallback<React.KeyboardEventHandler<HTMLDivElement>>((event) => {
    const delta: DragPoint | null =
      event.key === "ArrowLeft" ? { x: -KEYBOARD_STEP, y: 0 }
        : event.key === "ArrowRight" ? { x: KEYBOARD_STEP, y: 0 }
          : event.key === "ArrowUp" ? { x: 0, y: -KEYBOARD_STEP }
            : event.key === "ArrowDown" ? { x: 0, y: KEYBOARD_STEP }
              : null;
    const current = geometryRef.current;
    if (!delta || !current) return;
    event.preventDefault();
    placeWindow(resizeWindowGeometry(current, "se", delta, viewportBounds(), MINIMUM_SIZE));
  }, [placeWindow]);

  const anchor = (
    <div
      ref={anchorBoxRef}
      // Padded like the transcript, so `wide-chat` switches at the same width.
      className="pointer-events-none absolute inset-x-0 top-0 flex flex-col justify-end @container/messages"
      style={{
        height: "calc(var(--app-content-top-inset, var(--app-nav-height, 56px)) + 0.5rem + var(--event-row-offset, 0px) + var(--chat-strip-offset, 0px))",
        paddingLeft: "calc(var(--app-right-panel-width, 0px) + var(--app-chat-left-gutter, 0px))",
        paddingRight: "calc(var(--app-right-panel-width, 0px) + var(--app-chat-right-gutter, 0px))",
      }}
      aria-hidden="true"
    >
      <div className="relative mx-auto w-full pl-3 pr-2 md:pr-[calc(0.5rem+var(--app-bot-rail-width,0px))] wide-chat:px-4" style={{ maxWidth: "var(--chat-content-max-width, 72rem)" }}>
        <div ref={anchorRef} className="h-0 min-w-0 wide-chat:ml-[52px] wide-chat:w-[calc(96%_-_52px)]" />
      </div>
    </div>
  );

  // TASK-2721: an open bot question owns the screen; never paint over it.
  if (!visibleStream || hasPendingQuestion) return anchor;

  const title = botName.trim() || botId;
  if (mode === "hidden") return anchor;
  if (mode !== "popout") return anchor;
  // TASK-3118: on touch, Pop is the drawer at the top of the chat.
  if (!popout) {
    return (
      <>
        {anchor}
        <ReasoningTopDrawer
          key={visibleStream.userMessageId}
          title={title}
          botAvatar={botAvatar}
          botAvatarRender={botAvatarRender}
          reasoning={shownReasoning}
          activity={activity}
          phase={visiblePhase}
          onStopTurn={onStopTurn}
          onResumeTurn={onResumeTurn}
          live={!!visibleStream.live}
          visible={!!visibleStream}
          palette={botPalette}
          portalToViewport={isTouch && !isWide}
          onReadingChange={onReadingChange}
        />
      </>
    );
  }

  const renderedWindow = geometry ? (
    <FloatingReasoningWindow
      key={visibleStream.userMessageId}
      surfaceRef={surfaceRef}
      palette={botPalette}
      geometry={geometry}
      botAvatar={botAvatar}
      botAvatarRender={botAvatarRender}
      reasoning={shownReasoning}
      activity={activity}
      phase={visiblePhase}
      onStopTurn={onStopTurn}
      onResumeTurn={onResumeTurn}
      title={title}
      live={!!visibleStream.live}
      dragging={dragging}
      resizing={resizing}
      onDock={() => setMode("auto")}
      onReadingChange={onReadingChange}
      onHeaderPointerDown={onHeaderPointerDown}
      onHeaderPointerMove={onHeaderPointerMove}
      onHeaderPointerUp={onHeaderPointerUp}
      onHeaderDoubleClick={resetGeometry}
      onHeaderKeyDown={onHeaderKeyDown}
      onBeginResize={beginResize}
      onResizeMove={onResizeMove}
      onResizeUp={onResizeUp}
      onResizeHandleKeyDown={onResizeHandleKeyDown}
    />
  ) : null;

  return (
    <>
      {anchor}
      {renderedWindow && createPortal(
        <div
          className={`pointer-events-none fixed inset-0 z-40 transition-opacity duration-200 ease-out motion-reduce:transition-none ${visibleStream ? "opacity-100" : "opacity-0"}`}
          aria-hidden={!visibleStream}
        >
          {renderedWindow}
        </div>,
        document.body,
      )}
    </>
  );
}
