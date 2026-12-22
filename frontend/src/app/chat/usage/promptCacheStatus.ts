"use client";

import { useMemo } from "react";
import { useBots } from "@/lib/useBots";
import { useChatStore } from "../useChatStore";
import type { Message } from "../messageTypes";
import type { ComposerUsage } from "./composerUsage";
import { isEstimatedContext } from "./contextUsage";
import { useComposerUsage } from "./liveTurnUsage";
import { cacheReuseUntilMs, parsePromptCache } from "./promptCache";

/**
 * Where a bot's prompt cache stands (TASK-3789). Null only for a bot whose
 * route has no such cache; a Claude bot always has one of these to show.
 */
export type PromptCacheStatus =
  /** Working: each request renews the cache, so there is nothing to count down yet. */
  | { kind: "in-use" }
  /** The last reply's reuse window; the past means it expired. */
  | { kind: "until"; untilMs: number }
  /** A fresh session: the next reply writes the cache. */
  | { kind: "not-started" }
  /** The last reply left no end time. */
  | { kind: "unknown" };

/** The newest recorded cache setting: a reset's placeholder reply carries none. */
function latestRecordedTtl(messages: readonly Message[]) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const cache = parsePromptCache(messages[i].tokenUsage?.prompt_cache);
    if (cache) return cache.ttl;
  }
  return null;
}

/** The harness that talks to Claude directly, so its requests write a prompt cache. */
const NATIVE_CLAUDE_HARNESS = "claude-code";

/**
 * The bot's current harness decides whether it has a cache: right after a model
 * switch the loaded replies describe the old route, or carry no setting at all.
 * Recorded replies decide only while the harness is unknown.
 */
export function promptCacheStatus(
  messages: readonly Message[], selected: ComposerUsage | null, running: boolean, harness?: string | null,
): PromptCacheStatus | null {
  const ownTtl = parsePromptCache(selected?.usage.prompt_cache)?.ttl;
  if (harness) {
    if (harness !== NATIVE_CLAUDE_HARNESS) return null;
  } else {
    const ttl = ownTtl ?? latestRecordedTtl(messages);
    if (ttl == null || ttl === "not_applicable") return null;
  }
  if (running) return { kind: "in-use" };
  const usage = selected?.usage;
  if (!usage || isEstimatedContext(usage) || usage.usage_status === "reset" || ownTtl === "not_applicable") return { kind: "not-started" };
  const untilMs = cacheReuseUntilMs(usage.prompt_cache, selected?.completedAt);
  return untilMs == null ? { kind: "unknown" } : { kind: "until", untilMs };
}

const NO_MESSAGES: Message[] = [];

/** Live status of the bot's latest turn, for the composer ring and both usage pop-ups. */
export function usePromptCacheStatus(botId: string): PromptCacheStatus | null {
  const messages = useChatStore((state) => state.bots[botId]?.messages) ?? NO_MESSAGES;
  const running = useChatStore((state) => (state.activeTurnsByBot[botId]?.length ?? 0) > 0);
  const selected = useComposerUsage(botId, messages);
  const { bots } = useBots();
  const harness = bots.find((bot) => bot.slug === botId)?.harness;
  return useMemo(() => promptCacheStatus(messages, selected, running, harness), [messages, selected, running, harness]);
}
