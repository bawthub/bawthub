"use client";

/**
 * BotShellLayout — the route guard wrapping every `/[surface]/[bot]` page.
 *
 * Responsibilities (all of them, in one place):
 *
 *   1. Read the bot slug from `useParams`.
 *   2. Validate it against the live bot catalog. Unknown slugs (typos, deleted,
 *      renamed bots) render a not-found panel instead of the page: they never
 *      fall back to a different bot (TASK-1902).
 *      A retired slug llm-bawt records as an alias redirects to the bot's
 *      current slug instead (TASK-1900).
 *   3. Write the validated slug to the `bawthub-selected-bot` preference.
 *      This is the *only* writer of that pref. Every other piece of code is
 *      a pure reader.
 *
 * That's it. No other state, no other effects. Validation, writeback,
 * render — three steps, one component.
 *
 * Notes for future maintainers:
 *
 *   - The slug-validity check runs once per (slug, bots) tuple. We do not
 *     repeat it on every keystroke or message arrival.
 *   - Children mount only once the slug is known to be valid. While the
 *     catalog loads we render nothing (it is cached after first load), so an
 *     unknown slug can never briefly drive selection or preference writes.
 *   - Children are not keyed by slug at this layer. Per-bot state is held in
 *     a bot-keyed Zustand slice, so individual components can choose to
 *     `key={slug}` themselves where a hard reset is desired (e.g. the message
 *     list, to reset virtualizer scroll state across bots).
 */

import { useEffect, useMemo, type ReactNode } from "react";
import Link from "@/lib/AppLink";
import { useLocation } from "react-router-dom";
import { useParams, useRouter } from "@/lib/routing";
import { usePreferences } from "@/lib/preferences";
import { LAST_BOT_PREF_KEY } from "@/app/useLastBot";
import { routeRemembersBot } from "@/app/useSetSelectedBot";
import { aliasRedirectPath } from "./botRouteState";
import { useBotAliasTarget, useBotRouteState } from "./useBotRouteState";
import { useFocusSurface } from "@/app/chat/stream/focusRegistry";

interface BotShellLayoutProps {
  surface: "chat" | "voice" | "avatar";
  children: ReactNode;
}

export default function BotShellLayout({ surface, children }: BotShellLayoutProps) {
  const params = useParams<{ bot?: string | string[] }>();
  const setPref = usePreferences().set;

  const slug = useMemo(() => {
    const raw = Array.isArray(params?.bot) ? params.bot[0] : params?.bot;
    if (!raw) return "";
    return decodeURIComponent(raw).trim();
  }, [params]);

  const state = useBotRouteState(slug);
  const aliasTarget = useBotAliasTarget(slug);
  // TASK-3497: avatar/voice show this bot without a chat pane; keep it in focus.
  useFocusSurface(surface !== "chat" && state === "valid" ? slug : null);
  const location = useLocation();
  const router = useRouter();

  // A retired slug (TASK-1900): replace the URL with the bot's current slug,
  // keeping the rest of it. Nothing mounts or writes under the old slug; the
  // preference write below runs once the new URL validates, which also
  // rewrites a stale saved "last bot".
  const redirectTo = state === "alias" && aliasTarget
    ? aliasRedirectPath(location.pathname, location.search, location.hash, aliasTarget)
    : null;
  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo]); // eslint-disable-line react-hooks/exhaustive-deps -- router is a fresh object each render

  // Write the active bot to prefs as "last touched." Single writer, and only
  // for a slug the catalog knows, and not for a ?remember=0 visit (TASK-3318).
  const remember = routeRemembersBot(location.search);
  useEffect(() => {
    if (!slug || state !== "valid" || !remember) return;
    setPref(LAST_BOT_PREF_KEY, slug);
  }, [slug, state, remember, setPref]);

  if (!slug || state === "valid") return <>{children}</>;
  if (state === "loading" || state === "alias") return null;
  return (
    <div role="alert" data-bot-route-state={state} className="flex h-full w-full items-center justify-center p-6">
      <div className="max-w-sm space-y-3 text-center">
        <p className="text-base font-semibold text-white/90">
          {state === "unknown" ? `There's no bot called "${slug}".` : "Bots couldn't be loaded."}
        </p>
        <p className="text-body text-white/60">
          {state === "unknown"
            ? "It may have been renamed or removed. Nothing was opened in its place."
            : "Reload to try again. Nothing was opened in its place."}
        </p>
        <Link href={`/${surface}`} className="inline-block rounded-md border border-white/15 px-3 py-1.5 text-body text-white/85 hover:bg-white/5">
          Choose a bot
        </Link>
      </div>
    </div>
  );
}
