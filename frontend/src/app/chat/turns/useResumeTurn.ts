import { useCallback } from "react";
import { notify } from "../../notifications/notify";
import { resolvedAuthorOr } from "../messageAuthor";
import { getLiveUpstreamStatuses } from "../status/liveUpstreamStatus";
import { describeSteerRefusal } from "../stream/steerCaps";
import type { UseSendMessageArgs } from "../stream/useSendMessage";
import { resumeStalledTurn } from "./resumeTurn";

export type ResumeTurnAction = (turnId: string, userMessageId: string, instruction?: string) => Promise<void>;

type Args = Pick<UseSendMessageArgs, "selectedBot" | "selectedUser" | "viewerAuthor" | "chatStream">;

export function useResumeTurn({ selectedBot, selectedUser, viewerAuthor, chatStream }: Args): ResumeTurnAction {
  return useCallback(async (turnId, userMessageId, instruction) => {
    const phase = getLiveUpstreamStatuses()[turnId];
    if (!selectedUser || phase?.botId !== selectedBot || phase.userMessageId !== userMessageId || phase.phase !== "stalled") {
      notify.warning("The turn is no longer stalled here. No interrupt was sent.", { title: "Recovery not sent", source: "chat" });
      return;
    }
    const result = await resumeStalledTurn({
      botId: selectedBot, userId: selectedUser, turnId, since: phase.since, instruction,
      author: resolvedAuthorOr("user", selectedUser, viewerAuthor), streams: chatStream.streams,
      canResume: () => {
        const latest = getLiveUpstreamStatuses()[turnId];
        return latest?.botId === selectedBot && latest.userMessageId === userMessageId &&
          latest.phase === "stalled" && latest.since === phase.since;
      },
    });
    const options = { title: "Same-turn recovery", source: "chat" as const, dedupeKey: `chat-resume:${selectedBot}:${turnId}` };
    if (result.outcome === "uncertain") {
      notify.warning("The bridge did not confirm the continuation. It may have acted; recovery will not be resent automatically. Check this turn before taking further action.", options);
    } else if (result.outcome === "ended") {
      notify.warning("This turn is no longer available for recovery. Nothing was restarted. Send a new message only if you want a new turn.", options);
    } else if (result.outcome === "rejected") {
      notify.warning(`Recovery was not sent: ${describeSteerRefusal(result.detail)}`, options);
    }
    // Submission is shown on the timeline. It is not evidence of model recovery.
  }, [selectedBot, selectedUser, viewerAuthor, chatStream.streams]);
}
