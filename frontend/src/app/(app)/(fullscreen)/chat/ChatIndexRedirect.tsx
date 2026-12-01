"use client";

import { useEffect, useEffectEvent } from "react";
import { useRouter, useSearchParams } from "@/lib/routing";
import { useAppStore } from "@/app/useAppStore";

/**
 * Bare /chat has no bot in the path. Redirect to the canonical /chat/<slug>:
 *   1. ?bot=<slug> query (back-compat with old links / proxy redirects), else
 *   2. the persisted selectedBot (hydrated synchronously by zustand persist), else
 *   3. wait — AppPreferencesSync fills it with the first bot once bots load.
 * Renders nothing; this is a redirect shim.
 */
export default function ChatIndexRedirect() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryBot = searchParams.get("bot");
  const selectedBot = useAppStore((s) => s.selectedBot);

  const go = useEffectEvent((slug: string) => {
    router.replace(`/chat/${encodeURIComponent(slug)}`, { scroll: false });
  });

  useEffect(() => {
    const slug = (queryBot || selectedBot || "").trim();
    if (slug) go(slug);
  }, [queryBot, selectedBot]);

  return null;
}
