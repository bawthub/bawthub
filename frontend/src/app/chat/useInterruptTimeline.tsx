"use client";

import React, { useCallback, useMemo } from "react";
import { getMessageStreamState, type MessageStreamPhases } from "./useMessageStreamState";
import { projectInterruptTimeline, type TurnInterrupt } from "./interruptTimeline";
import { UserMessage } from "./UserMessage";
import { parseApprovalContinuation } from "./approvalContinuation";
import { ApprovalContinuationCard } from "./ApprovalContinuationCard";
import { formatMessageTimestamp } from "./chatTimestamps";
import type { Message, MessageAttachment } from "./useChatStore";
import {
  isMessageAuthorOutgoing,
  isMessageAuthorSelf,
  chatAuthorPresentation,
  type ChatAuthorPresentationState,
} from "./messageAuthor";

interface UseInterruptTimelineArgs {
  messages: Message[];
  /** Stable across content flushes (useStreamPhases), so renderInterrupt is too. */
  streamPhases: MessageStreamPhases;
  presentationState: ChatAuthorPresentationState;
  selectedUser: string;
  selectedBot: string;
  onDelete: (id: string) => void;
  onOpenLightbox: (attachments: MessageAttachment[], index: number) => void;
  highlightedMessageId?: string | null;
}

/** Project anchored user interrupts into their source turn and provide the one
 * canonical user-bubble renderer used by live and committed AssistantTurn. */
export function useInterruptTimeline({
  messages: rawMessages,
  streamPhases,
  presentationState,
  selectedUser,
  selectedBot,
  onDelete,
  onOpenLightbox,
  highlightedMessageId = null,
}: UseInterruptTimelineArgs) {
  const {
    visibleMessages: messages,
    interruptsBySourceMessageId,
    hostMessageIdByInterruptId,
  } = useMemo(() => projectInterruptTimeline(rawMessages), [rawMessages]);

  const renderInterrupt = useCallback((interrupt: TurnInterrupt) => {
    const message = interrupt.message;
    // An approval result that lands mid-turn is stored as an interrupt; it is
    // still plumbing, whatever author the writer stamped on it (TASK-2716).
    const continuation = parseApprovalContinuation(message.content);
    if (continuation) {
      return (
        <div key={message.id ?? `interrupt-${interrupt.offset}`} data-msg-id={message.id}
          data-msg-key={message.clientKey ?? message.id}>
          <ApprovalContinuationCard continuation={continuation}
            timestamp={formatMessageTimestamp(message.timestamp)} animate={message.animate !== false} />
        </div>
      );
    }
    const presentation = chatAuthorPresentation(message.author, undefined, presentationState);
    if (!presentation) return null;
    const { author, palette } = presentation;
    return (
      <div
        key={message.id ?? `interrupt-${interrupt.offset}`}
        data-msg-id={message.id}
        data-msg-key={message.clientKey ?? message.id}
        className={`rounded-xl transition-shadow duration-500 ${
          message.id === highlightedMessageId
            ? "ring-2 ring-amber-400/70 shadow-[0_0_30px_-4px_rgba(251,191,36,0.55)]"
            : ""
        }`}
      >
        <UserMessage
          message={message}
          author={author}
          palette={palette}
          isSelf={isMessageAuthorSelf(author, selectedUser)}
          isOutgoing={isMessageAuthorOutgoing(author, selectedUser, selectedBot)}
          streamState={getMessageStreamState(streamPhases, message.id)}
          onDelete={onDelete}
          onOpenLightbox={onOpenLightbox}
        />
      </div>
    );
  }, [presentationState, highlightedMessageId, onDelete, onOpenLightbox, selectedBot, selectedUser, streamPhases]);

  return {
    messages,
    interruptsBySourceMessageId,
    hostMessageIdByInterruptId,
    renderInterrupt,
  };
}
