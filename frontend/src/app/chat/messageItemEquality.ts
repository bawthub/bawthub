import type { Message } from "./useChatStore";

/**
 * Rendered Message fields that the MessageItem memo comparator must watch
 * beyond content/timestamps. messageMerge can hand back a new object with the
 * same content but newly-preserved reasoning/stopped/scheduler/etc.; skipping
 * these left the row stale until something unrelated re-rendered it.
 */
export function messageRenderFieldsEqual(prev: Message, next: Message): boolean {
  return (
    prev.id === next.id &&
    prev.sentAt === next.sentAt &&
    prev.reasoning === next.reasoning &&
    prev.reasoningSegments === next.reasoningSegments &&
    prev.stopped === next.stopped &&
    prev.noToolsRecorded === next.noToolsRecorded &&
    prev.responseAudio === next.responseAudio &&
    prev.uploading === next.uploading &&
    prev.scheduler === next.scheduler &&
    prev.approvalNotice === next.approvalNotice &&
    prev.gateRefusal === next.gateRefusal &&
    prev.quotaSnapshot === next.quotaSnapshot &&
    prev.replyToMessageId === next.replyToMessageId &&
    prev.lane === next.lane
  );
}
