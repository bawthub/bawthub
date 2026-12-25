"use client";

import { useCallback, useRef, useState } from "react";
import AnchoredPopover from "../AnchoredPopover";
import { Clock3, Loader2, RefreshCw, Send, Zap } from "lucide-react";
import { useLongPress } from "@/app/(app)/longPress";
import type { ComposerSubmitMode } from "./stream/steerCaps";
import { useComposerSubmitPending } from "./stream/useComposerSubmitPending";
import type { Message } from "./useChatStore";
import { LANE_NAME, type ChatLane } from "./sideChat/lanes";

/** TASK-3514: Send-menu choices; plain Send steers at the next step. */
export type ComposerSendChoice = "after" | "now";

interface ComposerSubmitActionProps {
  messages: Message[];
  isTouchDevice: boolean;
  isLoadingHistory: boolean;
  selectedBot: string;
  selectedUser: string | null;
  hasInput: boolean;
  submitMode: ComposerSubmitMode;
  submit: (choice?: ComposerSendChoice) => void;
  loadRecentHistory?: (showLoading?: boolean) => Promise<void>;
  /** TASK-3888: the chat Send writes to, while a side chat is open. */
  lane?: ChatLane;
  /** That chat's own submit lock; defaults to the bot's. */
  submitKey?: string;
  /** Why Send is off for this chat right now. */
  blocked?: string | null;
}

// TASK-3130: the row's only filled button, a purple rounded rectangle; desktop adds the word.
const SEND_SHAPE =
  "inline-flex h-[30px] w-12 shrink-0 items-center justify-center gap-1.5 rounded-[9px] px-3 @[40rem]/composer:w-auto @[40rem]/composer:min-w-12 @[40rem]/composer:px-3.5 text-label transition-opacity focus-visible:outline-2 focus-visible:outline-cyan-300";

// TASK-1243: a bot whose turn can't take a steer holds the message until it ends.
const MODE_LABEL: Record<ComposerSubmitMode, { title: string; aria: string }> = {
  send: { title: "Send", aria: "Send message" },
  steer: { title: "Steer active turn (right-click for more)", aria: "Steer active turn" },
  queue: { title: "Queue until the current turn ends", aria: "Queue message until the current turn ends" },
};

export default function ComposerSubmitAction({
  messages,
  isTouchDevice,
  isLoadingHistory,
  selectedBot,
  selectedUser,
  hasInput,
  submitMode,
  submit,
  loadRecentHistory,
  lane,
  submitKey = selectedBot,
  blocked = null,
}: ComposerSubmitActionProps): React.ReactElement | null {
  // Images stay in the composer while they upload; the button stays visible
  // but locked until that send has consumed them (handleSend owns the gate).
  const submitPending = useComposerSubmitPending(submitKey);
  const sendTo = lane && `Send to ${LANE_NAME[lane]}`;
  const modeLabel = sendTo && submitMode === "send" ? { title: sendTo, aria: sendTo } : MODE_LABEL[submitMode];
  // TASK-3514: right-click (hold on touch) offers "Send after this turn" while steering.
  const [menuWanted, setMenuOpen] = useState(false);
  // Portaled via AnchoredPopover so the fixed app rail can't cover it on phones.
  const buttonRef = useRef<HTMLButtonElement>(null);
  const canDefer = submitMode === "steer" && !blocked && hasInput && !submitPending && !!selectedBot && !!selectedUser;
  const openMenu = useCallback(() => { if (canDefer) setMenuOpen(true); }, [canDefer]);
  const hold = useLongPress(openMenu);
  const menuOpen = menuWanted && canDefer;
  const lastMsg = messages[messages.length - 1];
  const isDisconnectErrorLast =
    !!lastMsg &&
    lastMsg.role === "assistant" &&
    typeof lastMsg.id === "string" &&
    lastMsg.id.startsWith("error-") &&
    typeof lastMsg.content === "string" &&
    lastMsg.content.startsWith("❌");

  if (isDisconnectErrorLast && loadRecentHistory) {
    return (
      <button
        type="button"
        onMouseDown={(event) => {
          if (isTouchDevice) event.preventDefault();
        }}
        onTouchEnd={(event) => {
          event.preventDefault();
          void loadRecentHistory(true);
        }}
        onClick={() => void loadRecentHistory(true)}
        disabled={!selectedBot || isLoadingHistory}
        title="Last response failed — refresh chat from DB"
        className={`${SEND_SHAPE} bg-gradient-to-br from-amber-500 to-orange-500 text-white disabled:opacity-30 disabled:cursor-not-allowed hover:opacity-90`}
      >
        <RefreshCw className={`h-4 w-4 ${isLoadingHistory ? "animate-spin" : ""}`} />
      </button>
    );
  }

  // Nothing to send → an unlit, disabled Send keeps the slot (TASK-2462), so
  // the controls to its left (call, mic) never slide into the spot a thumb
  // just used to send, and the slot never reads as a gap (idle or streaming).
  // The disconnect-refresh action above still renders regardless of input,
  // since it doesn't depend on a draft.
  if (!hasInput) {
    return (
      <button
        type="button"
        disabled
        data-composer-submit-slot
        aria-label={modeLabel.aria}
        title={blocked ?? "Type a message to send"}
        className={`${SEND_SHAPE} bg-[#37336a] text-white/45 cursor-not-allowed`}
      >
        <Send aria-hidden="true" className="h-4 w-4" />
        {!isTouchDevice && <span className="hidden @[40rem]/composer:inline">Send</span>}
      </button>
    );
  }

  const title = submitPending
    ? "Sending…"
    : !selectedBot
    ? "Select a bot first"
    : !selectedUser
      ? "Waiting for user auth"
      : blocked ?? modeLabel.title;

  return (
    <>
    <AnchoredPopover
      open={menuOpen}
      onClose={() => setMenuOpen(false)}
      anchorRef={buttonRef}
      direction="above"
      align="right"
      offset={6}
      className="z-[100] overflow-hidden rounded-lg border border-white/10 bg-slate-900 shadow-xl"
    >
      <div role="menu" aria-label="Send options">
        <button
          type="button"
          role="menuitem"
          autoFocus
          onClick={() => { setMenuOpen(false); submit("after"); }}
          className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-label text-white hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none"
        >
          <Clock3 aria-hidden="true" className="h-4 w-4" />
          Send after this turn
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => { setMenuOpen(false); submit("now"); }}
          className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-label text-white hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none"
        >
          <Zap aria-hidden="true" className="h-4 w-4" />
          Interrupt now
        </button>
      </div>
    </AnchoredPopover>
    <button
      ref={buttonRef}
      type="button"
      aria-haspopup={canDefer ? "menu" : undefined}
      aria-expanded={canDefer ? menuOpen : undefined}
      onPointerDown={(e) => hold.down(e)}
      onPointerMove={(e) => hold.move(e)}
      onPointerUp={(e) => hold.up(e)}
      onPointerCancel={() => hold.cancel()}
      onContextMenu={(event) => {
        if (!canDefer) return;
        event.preventDefault();
        if (hold.active || hold.fired) return;
        openMenu();
      }}
      onMouseDown={(event) => {
        if (isTouchDevice) event.preventDefault();
      }}
      onTouchEnd={(event) => {
        event.preventDefault();
        if (hold.consumeClick()) return;
        if (!submitPending && !blocked) submit();
      }}
      onClick={() => { if (!hold.consumeClick()) submit(); }}
      disabled={submitPending || !!blocked || !hasInput || !selectedBot || !selectedUser}
      aria-busy={submitPending}
      title={title}
      aria-label={submitPending ? "Sending message" : modeLabel.aria}
      className={`${SEND_SHAPE} text-white disabled:opacity-30 disabled:cursor-not-allowed hover:opacity-90 ${submitPending ? "disabled:cursor-wait" : ""} ${
        submitMode === "steer"
          ? "bg-gradient-to-br from-amber-500 to-orange-500"
          : "bg-violet-500"
      }`}
    >
      {submitPending
        ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        : submitMode === "queue"
          ? <Clock3 aria-hidden="true" className="h-4 w-4" />
          : <Send aria-hidden="true" className={`h-4 w-4 ${submitMode === "steer" ? "-rotate-12" : ""}`} />}
      {!isTouchDevice && <span className="hidden @[40rem]/composer:inline">Send</span>}
    </button>
    </>
  );
}
