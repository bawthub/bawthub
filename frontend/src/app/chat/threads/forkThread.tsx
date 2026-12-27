"use client";

/**
 * TASK-259: fork a conversation from any message.
 *
 * The fork is a new thread whose first turn carries the parent's history
 * through that message (the backend seeds it). The parent stays the active
 * conversation; the fork opens as its own thread. Only agent bots fork: a chat
 * bot's context is its continuous history, so a fork there would change nothing.
 */
import React, { createContext, useCallback, useContext, useState } from "react";
import { GitBranch, Loader2 } from "lucide-react";
import { useRouter } from "@/lib/routing";
import { sessionBackHref } from "@/lib/SessionBackLink";
import { useThreadStore } from "./useThreadStore";

type ForkAction = (messageId: string) => Promise<boolean>;

const ForkContext = createContext<ForkAction | null>(null);

export const ForkProvider = ForkContext.Provider;

/** Agent backends whose first turn in a thread is seeded from app history. */
export function canForkBackend(agentBackend: string | null | undefined): boolean {
  return agentBackend === "claude-code" || agentBackend === "codex";
}

/** POST the fork; returns the new thread id or null. */
export async function createFork(
  botId: string, userId: string | null, messageId: string,
): Promise<string | null> {
  try {
    const res = await fetch("/api/chat/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bot_id: botId,
        ...(userId ? { user_id: userId } : {}),
        activate: false,
        fork_from: { at_message_id: messageId },
      }),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { session_id?: string };
    return body.session_id || null;
  } catch {
    return null;
  }
}

/** The pane's fork action, or null when this bot can't fork. */
export function useForkAction(
  botId: string, userId: string | null, agentBackend: string | null | undefined,
): ForkAction | null {
  const router = useRouter();
  const hydrateThreads = useThreadStore((s) => s.hydrateThreads);
  const fork = useCallback(async (messageId: string) => {
    const id = await createFork(botId, userId, messageId);
    if (!id) return false;
    void hydrateThreads(botId, userId, { force: true });
    router.push(sessionBackHref(botId, id), { scroll: false });
    return true;
  }, [botId, userId, hydrateThreads, router]);
  return botId && canForkBackend(agentBackend) ? fork : null;
}

/** Footer button: "Fork from here". Renders nothing without a fork action. */
export function ForkMessageButton({ messageId }: { messageId?: string }) {
  const fork = useContext(ForkContext);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  if (!fork || !messageId) return null;
  const label = state === "failed" ? "Fork failed, tap to retry" : "Fork from here";
  return (
    <button
      type="button"
      disabled={state === "busy"}
      onClick={async () => {
        setState("busy");
        setState((await fork(messageId)) ? "idle" : "failed");
      }}
      className={`p-0.5 rounded transition-colors ${
        state === "failed" ? "text-red-400/80 hover:text-red-300" : "text-white/60 hover:bg-white/[0.08] hover:text-white"
      }`}
      title={label}
      aria-label={label}
    >
      {state === "busy" ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitBranch className="h-4 w-4" />}
    </button>
  );
}
