"use client";

import { useSearchParams } from "@/lib/routing";
import { useEffect, useEffectEvent } from "react";
import { usePreferences } from "@/lib/preferences";
import { selectUserById } from "@/lib/selectedUser";
import { useAppStore } from "../useAppStore";
import { LAST_BOT_PREF_KEY } from "../prefKeys";


/**
 * Thin hook exposing the globally-selected bot and user.
 * State lives in the Zustand AppStore (single source of truth).
 * URL query params (?bot=, ?user=) override the store; ?user= is only
 * honoured when it names a live user profile (TASK-1337 validator).
 */
export function useToolsContext() {
  const searchParams = useSearchParams();
  const prefs = usePreferences();
  const selectedBot = useAppStore((s) => s.selectedBot);
  const setSelectedBot = useAppStore((s) => s.setSelectedBot);
  const selectedUser = useAppStore((s) => s.selectedUser);

  const queryBot = searchParams.get("bot")?.trim() || "";
  const queryUser = searchParams.get("user")?.trim() || "";

  // When URL carries ?bot= or ?user=, push them into the store and persist.
  // useEffectEvent captures the latest selectedBot/selectedUser/setters/prefs
  // so the effect dep arrays only depend on the query params themselves.
  const applyQueryBot = useEffectEvent(() => {
    if (queryBot && queryBot !== selectedBot) {
      setSelectedBot(queryBot);
      prefs.set(LAST_BOT_PREF_KEY, queryBot);
    }
  });
  useEffect(() => { applyQueryBot(); }, [queryBot]);

  const applyQueryUser = useEffectEvent(() => {
    // Unknown or signed-in: keep the current user.
    if (queryUser && queryUser !== selectedUser) void selectUserById(queryUser).catch(() => null);
  });
  useEffect(() => { applyQueryUser(); }, [queryUser]);

  const botSource = queryBot ? "query" : "store";

  return { selectedBot, selectedUser, botSource };
}
