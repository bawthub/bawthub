"use client";

/**
 * useNavigateToBot — switch the active bot by navigating to its URL.
 *
 * Bot switchers use this so the URL stays the source of truth: it routes to
 * the bot and records it as the last-used bot. The URL route itself
 * (BotShellLayout) also writes that preference, and the app store keeps a
 * `selectedBot` mirror for components that are not under a bot route.
 *
 * The hook preserves the current surface so switching bots on `/avatar/codex`
 * lands on `/avatar/snark`, not `/chat/snark`. Off-route surfaces default to
 * the chat surface, which is the canonical per-bot destination.
 */

import { useCallback } from "react";
import { usePathname, useRouter } from "@/lib/routing";
import { usePreferences } from "@/lib/preferences";
import type { BotSlug } from "@/lib/botSlug";
import { LAST_BOT_PREF_KEY } from "./useLastBot";

type BotScopedSurface = "chat" | "avatar";

function detectSurface(pathname: string): string {
  const match = pathname.match(/^\/(chat|avatar)(?:\/|$)/);
  return match?.[1] ?? "chat";
}

export interface NavigateToBotOptions {
  /** When true, uses router.replace (no history entry). Default false. */
  replace?: boolean;
  /** When set, navigates to this surface regardless of current path. */
  surface?: BotScopedSurface;
  /** Chat only: select this conversation thread (`/chat/<bot>/<thread>`). */
  thread?: string | null;
  /** Chat only: land on the exact message within the selected thread, or the active one. */
  message?: string | null;
}

export function useNavigateToBot() {
  const router = useRouter();
  const pathname = usePathname();
  const setPref = usePreferences().set;

  return useCallback(
    (slug: BotSlug, opts: NavigateToBotOptions = {}) => {
      const surface = opts.surface ?? detectSurface(pathname);
      const base = `/${surface}/${encodeURIComponent(slug)}`;
      const threadTarget = surface === "chat" && opts.thread ? `${base}/${encodeURIComponent(opts.thread)}` : base;
      // Without a thread, the message is looked up in the bot's active conversation.
      const target = surface === "chat" && opts.message
        ? `${threadTarget}?message=${encodeURIComponent(opts.message)}` : threadTarget;
      if (opts.replace) {
        router.replace(target);
      } else {
        router.push(target);
      }
      // Best-effort write so next cold start lands on this bot. Debounced by
      // the prefs provider; safe to call on every navigation.
      setPref(LAST_BOT_PREF_KEY, slug);
    },
    [router, pathname, setPref],
  );
}
