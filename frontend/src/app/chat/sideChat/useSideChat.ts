"use client";

import { useEffect, useMemo } from "react";
import { useChatStore } from "../useChatStore";
import { useChatStream } from "../stream/ChatStreamContext";
import { useAppResync } from "@/lib/appResync";
import { useStopRequests } from "../turns/stopTurn";
import { laneKey, loadSide, useSideChats, type ChatLane, type SideChat } from "./sideChatStore";

const NO_TURNS: string[] = [];

export interface SideChatView {
  supported: boolean;
  /** Main and Side are both on screen: the strip shows and labels name the chat. */
  active: boolean;
  side: SideChat | null;
  lane: ChatLane;
  /** Submit-lock key of the chat being written to: Side has its own, everything else shares the bot's. */
  key: string;
  starting: boolean;
  /** The chat being written to has a reply running, or a Stop on its way. */
  replying: boolean;
  stopping: boolean;
  /** Side has a reply running, whichever chat is being written to. */
  sideReplying: boolean;
  /** Why Send is off for this chat; null when it can send. */
  blocked: string | null;
}

/**
 * Side chat for one chat pane. `enabled` is false in an opened past
 * conversation, which has no Main or Side.
 */
export function useSideChat(botId: string, userId: string | null, enabled: boolean): SideChatView {
  useEffect(() => { if (enabled && botId && userId) void loadSide(botId, userId); }, [botId, userId, enabled]);
  useAppResync(() => { if (botId && userId) void loadSide(botId, userId); }, enabled);
  const stored = useSideChats((s) => s.byBot[botId]);
  const state = enabled && userId && stored?.userId === userId ? stored : undefined;
  const lane: ChatLane = state?.target ?? "main";
  const mainReplying = useLaneActive(botId, "main");
  const sideReplying = useLaneActive(botId, "side");
  const stopping = useLaneStopping(botId, lane);
  return useMemo(() => {
    const side = state?.side ?? null;
    const starting = !!state?.starting;
    return {
      supported: !!state?.supported,
      active: !!side || lane === "side" || starting,
      side, lane, starting, stopping, sideReplying,
      key: laneKey(botId, lane),
      replying: lane === "side" ? sideReplying : mainReplying,
      blocked: starting ? "Starting side chat…"
        : lane === "main" ? null
        : !side ? "This side chat has ended"
        : sideReplying ? "Side chat is replying. Send when it finishes, or stop it." : null,
    };
  }, [state, botId, lane, mainReplying, sideReplying, stopping]);
}

/** Whether one chat has a reply running: its server turns, or a stream this window started. */
function useLaneActive(botId: string, lane: ChatLane): boolean {
  const turns = useChatStore((s) => s.activeTurnsByBot[botId] ?? NO_TURNS);
  const { streams } = useChatStream();
  const sideTurns = useSideChats((s) => s.sideTurns);
  const sideMessages = useSideChats((s) => s.sideMessages);
  const wantSide = lane === "side";
  return turns.some((id) => !!sideTurns[id] === wantSide)
    || Object.values(streams).some((stream) => stream.botId === botId
      && (stream.status === "streaming" || stream.status === "admitting")
      && !!sideMessages[stream.userMessageId] === wantSide);
}

/** A Stop is pending for this chat's own turn. */
function useLaneStopping(botId: string, lane: ChatLane): boolean {
  const pending = useStopRequests((s) => s.pendingByTurn);
  const sideTurns = useSideChats((s) => s.sideTurns);
  return Object.entries(pending).some(([id, stop]) => stop.botId === botId && !!sideTurns[id] === (lane === "side"));
}
