/**
 * The bare /chat page: opens `?bot=`, else the user's saved bot. It decides only
 * from a bot list and preferences that actually loaded; a failed load says so
 * instead of reading as "no bots" or picking a bot the user didn't choose
 * (TASK-3978).
 */

import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { repairedSelection } from "@/app/AppPreferencesSync";
import { usePreferences } from "@/lib/preferences";
import { useBots } from "@/lib/useBots";
import { SHARED_PARAM } from "@/app/chat/sharedImages";
import ErrorState from "@/app/(app)/(dashboard)/tools/_components/ErrorState";
import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export default function ChatLandingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefs = usePreferences();
  const { bots, isLoading, isFetching, initialLookupFailed, invalidateBots } = useBots();
  const { bots: allBots } = useBots({ includeInactive: true });

  const saved = prefs.get<string>(ACCOUNT_PREF_KEYS.selectedBot, "").trim();
  const asked = searchParams.get("bot")?.trim() || "";
  // A bot named in the link doesn't need the saved choice.
  const askedBot = allBots.some((b) => b.slug === asked) ? asked : null;
  const ready = allBots.length > 0 && (!!askedBot || !prefs.loading);
  const target = !ready ? null : askedBot ?? repairedSelection(saved, bots, allBots) ?? (saved || null);
  const shared = searchParams.get(SHARED_PARAM);

  useEffect(() => {
    if (!target) return;
    // TASK-2778: a share from the OS share sheet rides along to the chat.
    const query = shared ? `?${SHARED_PARAM}=${encodeURIComponent(shared)}` : "";
    navigate(`/chat/${encodeURIComponent(target)}${query}`, { replace: true });
  }, [target, shared, navigate]);

  if (target) return null;
  if (initialLookupFailed) {
    return (
      <Notice>
        <ErrorState
          title="Couldn't load your bots"
          message="The bot service didn't answer. Your bots and chats are not affected."
          action={<RetryButton onRetry={() => void invalidateBots()} retrying={isFetching} label="Retry loading bots" />}
        />
      </Notice>
    );
  }
  if (isLoading) return null;
  if (prefs.loading) {
    if (!prefs.loadError) return null;
    return (
      <Notice>
        <ErrorState title="Couldn't load your saved settings" message="Trying again. Your last chat opens as soon as they load." />
      </Notice>
    );
  }
  return (
    <Notice>
      <div className="space-y-2 text-center">
        <h1 className="text-subtitle font-semibold">No bots configured</h1>
        <p className="text-body opacity-80">Create a bot on the Bots page, then return here.</p>
      </div>
    </Notice>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="w-full max-w-md">{children}</div>
    </div>
  );
}
