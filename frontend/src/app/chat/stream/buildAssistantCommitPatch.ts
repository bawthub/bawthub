/**
 * Pure helper for the terminal-status assistant commit performed by
 * `useChatStreamSync`.  Lives in its own file so the contract — especially
 * the `animate: false` field that suppresses the post-turn bubble slide-in
 * — is unit-testable without React.
 *
 * Why `animate: false`:
 *   InFlightBubble renders the assistant content live during streaming via
 *   <StreamingMarkdown>.  At terminal status we hand off to MessageItem,
 *   which reads the same content from the store.  MessageItem applies
 *   `animate-slide-in-left` whenever `message.animate !== false`
 *   (MessageList.tsx:69), so without this flag the bubble re-fires the
 *   slide-in animation the moment it mounts — visibly altering the same
 *   text that InFlightBubble was already showing.  history/normalize.ts and
 *   history/turnLogMessages.ts set the same flag on every server-loaded
 *   message; this keeps the live-stream path consistent.
 */
import type { ReasoningSegment } from "../interleave";
import type { Message, MessageAttachment, TokenUsage } from "../useChatStore";
import type { ChangedFilesSummary } from "../changedFiles/types";
import type { MessageAuthor } from "../messageAuthor";

export interface AssistantCommitPatchArgs {
  /** The assistant message id from ChatStreamContext (typically `local-assistant-${ts}`). */
  id: string;
  /** Final accumulated stream text. */
  content: string;
  /** ISO timestamp computed by useChatStreamSync to keep the response sorted
   *  immediately after its paired user message. */
  timestamp: string;
  /** Canonical user-message UUID that triggered this assistant response. */
  replyToMessageId?: string;
  /** Real turn completion time for display. The ordering timestamp above may
   * intentionally stay adjacent to the user message during concurrent turns. */
  completedAt?: string | number;
  /** Final accumulated display-only reasoning. Preserve it across the live
   *  InFlightBubble → committed MessageItem handoff; omitting it makes the
   *  thought lane disappear until a history reload hydrates the DB copy. */
  reasoning?: string;
  /** Offset-stamped reasoning runs for preserving the exact interleaved live
   * layout across the handoff. Omitted on resume/history fallback paths. */
  reasoningSegments?: ReasoningSegment[];
  /** Token usage for this turn, when a `turn_complete` SSE event already
   *  recorded it BEFORE this terminal commit (see useChatStreamSync). Carried
   *  in here so the context pill renders live instead of only after a reload.
   *  Omitted when not yet available — the field is left off the patch entirely
   *  so upsertMessage's merge never clobbers a usage value grafted later. */
  tokenUsage?: TokenUsage;
  /** TASK-661: per-turn changed-file summary, carried in the same way as
   *  tokenUsage when turn_complete beat this commit. Omitted when absent. */
  changedFiles?: ChangedFilesSummary;
  /** Agent-generated media carried by turn_complete when it beats this commit. */
  attachments?: MessageAttachment[];
  /** Executing bot identity for live rendering before history hydration. */
  author?: MessageAuthor;
}

export function buildAssistantCommitPatch(
  args: AssistantCommitPatchArgs,
): Message {
  return {
    id: args.id,
    role: "assistant",
    content: args.content,
    timestamp: args.timestamp,
    ...(args.replyToMessageId ? { replyToMessageId: args.replyToMessageId } : {}),
    ...(args.completedAt != null ? { completedAt: args.completedAt } : {}),
    // Handoff from InFlightBubble — content already on screen, do not slide in.
    animate: false,
    // Only include optional fields when present so an absent value doesn't
    // overwrite data attached out-of-band (upsertMessage merges via
    // {...existing, ...patch}).
    ...(args.reasoning ? { reasoning: args.reasoning } : {}),
    ...(args.reasoningSegments?.length ? { reasoningSegments: args.reasoningSegments } : {}),
    ...(args.tokenUsage ? { tokenUsage: args.tokenUsage } : {}),
    // Match history hydration: /new and no-edit turns carry an empty SSE
    // summary, not a changed-files card. Omit it rather than overwriting a graft.
    ...(args.changedFiles && args.changedFiles.files.length > 0
      ? { changedFiles: args.changedFiles } : {}),
    ...(args.attachments?.length ? { attachments: args.attachments } : {}),
    ...(args.author ? { author: args.author } : {}),
  };
}
