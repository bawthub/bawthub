"use client";

import { useSearchParams } from "@/lib/routing";
import { useEffect, useEffectEvent } from "react";
import { useBots } from "@/lib/useBots";
import { selectUserById } from "@/lib/selectedUser";
import { useAppStore } from "@/lib/useAppStore";
import { useSetSelectedBot } from "../useSetSelectedBot";

/**
 * Thin hook exposing the globally-selected bot and user.
 * State lives in the Zustand AppStore (single source of truth).
 * URL query params (?bot=, ?user=) override the store; ?user= is only
 * honoured when it names a live user profile (TASK-1337 validator).
 */
export function useToolsContext() {
  const searchParams = useSearchParams();
  const selectedBot = useAppStore((s) => s.selectedBot);
  const setSelectedBot = useSetSelectedBot();
  const selectedUser = useAppStore((s) => s.selectedUser);

  const queryBot = searchParams.get("bot")?.trim() || "";
  const queryUser = searchParams.get("user")?.trim() || "";

  // A link's bot is taken once the bot list knows it.
  const { bots } = useBots({ includeInactive: true });
  const knownQueryBot = bots.some((b) => b.slug === queryBot) ? queryBot : "";

  // When URL carries ?bot= or ?user=, push them into the store and persist.
  // useEffectEvent captures the latest selectedBot/selectedUser/setters
  // so the effect dep arrays only depend on the query params themselves.
  // The bot is set even when this browser already has it selected: the write is
  // what keeps a different saved bot, still loading, from replacing the link's.
  const applyQueryBot = useEffectEvent(() => {
    if (knownQueryBot) setSelectedBot(knownQueryBot);
  });
  useEffect(() => { applyQueryBot(); }, [knownQueryBot]);

  const applyQueryUser = useEffectEvent(() => {
    // Unknown or signed-in: keep the current user.
    if (queryUser && queryUser !== selectedUser) void selectUserById(queryUser).catch(() => null);
  });
  useEffect(() => { applyQueryUser(); }, [queryUser]);

  const botSource = queryBot ? "query" : "store";

  return { selectedBot, selectedUser, botSource };
}
