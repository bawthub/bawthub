import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import { useChatStore } from "./useChatStore";
import type { UpstreamStatusEvent } from "./unifiedEventTypes";
import { recordLiveCompactions } from "./status/inlineCompaction";
import {
  clearLiveUpstreamStatus,
  getLiveUpstreamStatuses,
  publishLiveUpstreamStatus,
} from "./status/liveUpstreamStatus";
import { upstreamPhase } from "./status/upstreamPhase";

export function handleUpstreamStatus(event: UpstreamStatusEvent): void {
  if (!event.bot_id || !event.turn_id) return;
  // Replayed/delayed phase events must not resurrect a completed turn's drawer.
  if (useChatStore.getState().turnCompletions[`${event.bot_id}:${event.turn_id}`]) return;
  if (event.compactions?.length) {
    const { umId } = resolveAndCacheTurnMessageId(event.bot_id, event.turn_id, event.trigger_message_id);
    recordLiveCompactions(event.bot_id, event.turn_id, umId, event.compactions);
  }
  const phase = upstreamPhase(event, getLiveUpstreamStatuses()[event.turn_id]);
  if (phase === null) clearLiveUpstreamStatus(event.turn_id);
  if (!phase) return;
  const { umId } = resolveAndCacheTurnMessageId(event.bot_id, event.turn_id, event.trigger_message_id);
  publishLiveUpstreamStatus({ ...phase, userMessageId: umId });
}
