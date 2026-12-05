/**
 * Vite SPA wrapper for the /chat landing page.
 *
 * The Next.js page.tsx is a server-side redirect — it reads the saved
 * bot preference from Prisma and issues a 307 before any client JS runs.
 * In the SPA we do the same resolution client-side: fetch the bot list
 * and saved preference from the API, then navigate.
 */

import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { LAST_BOT_PREF_KEY } from "@/app/prefKeys";
import { subjectHeaders } from "@/lib/preferences";
import { SHARED_PARAM } from "@/app/chat/sharedImages";

export default function ChatLandingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function resolveBot() {
      try {
        const queryBot = searchParams.get("bot")?.trim() || "";

        const [botsRes, prefsRes] = await Promise.all([
          fetch("/api/chat/bots"),
          fetch("/api/preferences", { headers: subjectHeaders() }),
        ]);

        const botsData = botsRes.ok ? await botsRes.json() : { data: [] };
        const bots: { slug: string }[] = botsData.data || botsData.bots || [];

        let savedBot = "";
        if (prefsRes.ok) {
          const prefs = await prefsRes.json();
          savedBot = (prefs?.[LAST_BOT_PREF_KEY] || "").trim();
        }

        const validate = (slug: string) =>
          slug && bots.some((b) => b.slug === slug) ? slug : null;

        const target =
          validate(queryBot) ?? validate(savedBot) ?? bots[0]?.slug ?? null;

        if (cancelled) return;

        if (target) {
          // TASK-2778: a share from the OS share sheet rides along to the chat.
          const shared = searchParams.get(SHARED_PARAM);
          const query = shared ? `?${SHARED_PARAM}=${encodeURIComponent(shared)}` : "";
          navigate(`/chat/${encodeURIComponent(target)}${query}`, { replace: true });
        } else {
          setResolved(true);
        }
      } catch {
        if (!cancelled) setResolved(true);
      }
    }

    resolveBot();
    return () => {
      cancelled = true;
    };
  }, [navigate, searchParams]);

  if (!resolved) return null;

  return (
    <div className="flex h-full items-center justify-center p-8 text-center">
      <div className="max-w-md space-y-2">
        <h1 className="text-subtitle font-semibold">No bots configured</h1>
        <p className="text-body opacity-80">
          The LLM backend reported an empty bot catalog. Create a bot in the
          Tools &rarr; Bots page, then return here.
        </p>
      </div>
    </div>
  );
}
