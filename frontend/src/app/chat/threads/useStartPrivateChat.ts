"use client";

import { useCallback, useRef, useState } from "react";
import { notify } from "@/lib/notifications/notify";
import { useRouter } from "@/lib/routing";
import { useThreadStore } from "./useThreadStore";

/** Starts a private chat with the bot and opens it. `start` resolves false when the server refused. */
export function useStartPrivateChat(botId: string, userId: string | null) {
  const router = useRouter();
  const createPrivateThread = useThreadStore((state) => state.createPrivateThread);
  const [pending, setPending] = useState(false);
  // A second tap joins the start already on its way.
  const running = useRef<Promise<boolean> | null>(null);
  const start = useCallback((): Promise<boolean> => {
    running.current ??= (async () => {
      setPending(true);
      try {
        const thread = await createPrivateThread(botId, userId);
        if (!thread) return false;
        router.push(`/chat/${encodeURIComponent(botId)}/${encodeURIComponent(thread.id)}`, { scroll: false });
        return true;
      } finally {
        running.current = null;
        setPending(false);
      }
    })();
    return running.current;
  }, [botId, userId, createPrivateThread, router]);
  return { start, pending };
}

/** The composer's one-tap start, for the `private-chat` app action. */
export function useComposerPrivateChat(botId: string, userId: string | null): () => void {
  const { start } = useStartPrivateChat(botId, userId);
  return useCallback(() => {
    void start().then((ok) => {
      if (!ok) notify.error("Couldn't start a private chat. Try again.", { source: "chat" });
    });
  }, [start]);
}
