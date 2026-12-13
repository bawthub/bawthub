"use client";

import React from "react";
import { Loader2, SquarePen } from "lucide-react";
import { COMPOSER_ICON_BUTTON } from "./composerRowStyles";

interface ComposerNewChatButtonProps {
  onNewChat: () => void;
  pending?: boolean;
  disabled?: boolean;
  /** Why the button can't start a chat here (e.g. a chat bot). */
  disabledReason?: string;
}

/** TASK-3130: the pencil-on-a-page New chat at the left of the composer row (sends /new). */
function ComposerNewChatButton({
  onNewChat,
  pending = false,
  disabled = false,
  disabledReason,
}: ComposerNewChatButtonProps): React.ReactElement {
  const label = pending ? "Starting new chat" : "New chat";
  return (
    <button
      type="button"
      onClick={onNewChat}
      onMouseDown={(event) => event.preventDefault()}
      disabled={pending || disabled}
      aria-busy={pending}
      aria-label={label}
      title={pending ? "Starting new chat…" : disabled && disabledReason ? disabledReason : "New chat"}
      className={`${COMPOSER_ICON_BUTTON} ${pending ? "disabled:cursor-wait" : ""}`}
    >
      {pending
        ? <Loader2 aria-hidden="true" className="h-[18px] w-[18px] animate-spin motion-reduce:animate-none" />
        : <SquarePen aria-hidden="true" className="h-[18px] w-[18px]" />}
    </button>
  );
}

export default React.memo(ComposerNewChatButton);
