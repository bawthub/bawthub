"use client";

import { Clock3, Loader2, RefreshCw, Send } from "lucide-react";
import type { ComposerSubmitMode } from "./stream/steerCaps";
import { useComposerSubmitPending } from "./stream/useComposerSubmitPending";
import type { Message } from "./useChatStore";

interface ComposerSubmitActionProps {
  messages: Message[];
  isTouchDevice: boolean;
  isLoadingHistory: boolean;
  selectedBot: string;
  selectedUser: string | null;
  hasInput: boolean;
  /** TASK-2490: phones drop the idle Send so the mic holds that slot. */
  hideWhenEmpty?: boolean;
  submitMode: ComposerSubmitMode;
  submit: () => void;
  loadRecentHistory: (showLoading?: boolean) => Promise<void>;
}

// TASK-1243: a bot whose turn can't take a steer holds the message until it ends.
const MODE_LABEL: Record<ComposerSubmitMode, { title: string; aria: string }> = {
  send: { title: "Send", aria: "Send message" },
  steer: { title: "Steer active turn", aria: "Steer active turn" },
  queue: { title: "Queue until the current turn ends", aria: "Queue message until the current turn ends" },
};

export default function ComposerSubmitAction({
  messages,
  isTouchDevice,
  isLoadingHistory,
  selectedBot,
  selectedUser,
  hasInput,
  hideWhenEmpty = false,
  submitMode,
  submit,
  loadRecentHistory,
}: ComposerSubmitActionProps): React.ReactElement | null {
  // Images stay in the composer while they upload; the button stays visible
  // but locked until that send has consumed them (handleSend owns the gate).
  const submitPending = useComposerSubmitPending(selectedBot);
  const lastMsg = messages[messages.length - 1];
  const isDisconnectErrorLast =
    !!lastMsg &&
    lastMsg.role === "assistant" &&
    typeof lastMsg.id === "string" &&
    lastMsg.id.startsWith("error-") &&
    typeof lastMsg.content === "string" &&
    lastMsg.content.startsWith("❌");

  if (isDisconnectErrorLast) {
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
        className="w-11 h-11 rounded-lg bg-gradient-to-br from-amber-500 to-orange-500 flex items-center justify-center text-white disabled:opacity-30 disabled:cursor-not-allowed hover:opacity-90 transition-opacity flex-shrink-0"
      >
        <RefreshCw className={`w-5 h-5 ${isLoadingHistory ? "animate-spin" : ""}`} />
      </button>
    );
  }

  // Nothing to send → an unlit, disabled Send keeps the slot (TASK-2462), so
  // the controls to its left (call, mic) never slide into the spot a thumb
  // just used to send, and the slot never reads as a gap (idle or streaming).
  // The disconnect-refresh action above still renders regardless of input,
  // since it doesn't depend on a draft.
  if (!hasInput) {
    if (hideWhenEmpty) return null;
    return (
      <button
        type="button"
        disabled
        data-composer-submit-slot
        aria-label={MODE_LABEL[submitMode].aria}
        title="Type a message to send"
        className="w-11 h-11 rounded-lg border border-white/10 bg-white/[0.04] flex items-center justify-center text-white/30 cursor-not-allowed flex-shrink-0"
      >
        <Send aria-hidden="true" className="w-5 h-5" />
      </button>
    );
  }

  const title = submitPending
    ? "Sending…"
    : !selectedBot
    ? "Select a bot first"
    : !selectedUser
      ? "Waiting for user auth"
      : MODE_LABEL[submitMode].title;

  return (
    <button
      type="button"
      onMouseDown={(event) => {
        if (isTouchDevice) event.preventDefault();
      }}
      onTouchEnd={(event) => {
        event.preventDefault();
        if (!submitPending) submit();
      }}
      onClick={submit}
      disabled={submitPending || !hasInput || !selectedBot || !selectedUser}
      aria-busy={submitPending}
      title={title}
      aria-label={submitPending ? "Sending message" : MODE_LABEL[submitMode].aria}
      className={`w-11 h-11 rounded-lg flex items-center justify-center text-white disabled:opacity-30 disabled:cursor-not-allowed hover:opacity-90 transition-opacity flex-shrink-0 ${submitPending ? "disabled:cursor-wait" : ""} ${
        submitMode === "steer"
          ? "bg-gradient-to-br from-amber-500 to-orange-500"
          : "bg-gradient-to-br from-blue-500 to-purple-500"
      }`}
    >
      {submitPending
        ? <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin motion-reduce:animate-none" />
        : submitMode === "queue"
          ? <Clock3 aria-hidden="true" className="w-5 h-5" />
          : <Send className={`w-5 h-5 ${submitMode === "steer" ? "-rotate-12" : ""}`} />}
    </button>
  );
}
