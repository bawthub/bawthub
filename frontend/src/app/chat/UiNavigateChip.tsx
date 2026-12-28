"use client";

/**
 * TASK-2626: a bot's `ui_navigate` call as a link in its chat. It is the phone
 * path (the page isn't yanked; the user taps) and the record on every width.
 * A tap opens the page beside the chat when this tab can, otherwise as a page;
 * a task card or Playground item opens as its popup over the current page (TASK-3705).
 */
import { useCallback, type MouseEvent } from "react";
import { ArrowUpRight, Navigation } from "lucide-react";
import { usePathname, useRouter } from "@/lib/routing";
import { artifactIdFromLink } from "@/lib/playgroundPath";
import { useBots } from "@/lib/useBots";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import type { ToolActivityCall } from "./activity/agentActivity";
import { decideAutopilot } from "./autopilot";
import { openArtifactPopup } from "@/lib/openArtifactPopup";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { SPLIT_WIDE_QUERY, useSplitView } from "./useSplitView";
import { uiNavigateLink, type UiNavigateOutcome } from "./uiNavigateCard";

const STATUS: Record<UiNavigateOutcome, string> = {
  navigated: "Opened",
  offered: "Tap to open",
  unconfirmed: "Tap to open",
  no_client: "Not opened",
};

export default function UiNavigateChip({ call }: { call: ToolActivityCall }) {
  const link = uiNavigateLink(call);
  const router = useRouter();
  const pathname = usePathname();
  const { bots } = useBots();
  const botIcon = useBotIcon();

  const open = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!link) return;
    if (link.task) {
      useTaskModalStore.getState().openTask(link.task);
      return;
    }
    const artifactId = artifactIdFromLink(link.path);
    if (artifactId && openArtifactPopup(artifactId, event.currentTarget)) return;
    const split = useSplitView.getState();
    const botId = link.botId ?? "";
    // A tap is the user's own choice, so it ignores the autopilot switch.
    const decision = botId ? decideAutopilot({ bot_id: botId, path: link.path }, {
      pathname,
      wide: window.matchMedia(SPLIT_WIDE_QUERY).matches,
      pinnedBot: split.pinnedBot,
      autopilotOff: [],
    }) : "ignore";
    if (decision === "navigate" && split.pinnedBot === null) split.setPinnedBot(botId);
    router.push(link.path);
  }, [link, pathname, router]);

  if (!link) return null;
  const botName = bots.find((bot) => bot.slug === link.botId)?.name ?? link.botId ?? "Bot";
  const status = link.outcome ? STATUS[link.outcome] : "Opening…";

  return (
    <div className="mt-2 flex min-w-0" data-ui-navigate-chip={link.outcome ?? "pending"}>
      <button
        type="button"
        onClick={open}
        aria-label={`Open ${link.label}`}
        title={link.reason ?? (link.task ?? link.path)}
        className="group flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-full border border-cyan-300/30 bg-cyan-500/10 py-1.5 pl-2 pr-3 text-left text-body text-cyan-100 transition-colors hover:border-cyan-300/55 hover:bg-cyan-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cyan-400/15">
          <Navigation className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium">
            {botIcon(link.botId)} {botName} → {link.label}
          </span>
          <span className="block truncate text-caption text-cyan-200/70">
            {link.reason ? `${status} · ${link.reason}` : status}
          </span>
        </span>
        <ArrowUpRight className="h-4 w-4 shrink-0 opacity-70 group-hover:opacity-100" aria-hidden="true" />
      </button>
    </div>
  );
}
