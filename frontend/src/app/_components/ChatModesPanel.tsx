"use client";

import { useMemo, useState } from "react";
import { Check, ChevronLeft, ChevronRight, History, Phone, ScrollText, Search } from "lucide-react";
import Link from "@/lib/AppLink";
import { useBotListMessage } from "@/lib/bots/useBotListMessage";
import type { CSSProperties, ReactNode } from "react";
import { headingStyle, tint, toneOf } from "./navPanel";
import { chatModeOf, chatModeHrefs, type ChatMode } from "./chatModes";
import type { ChatLayout } from "./chatLayouts";

type PanelBot = { slug: string; name?: string | null };

/** Small pictures of each layout; Both follows how this screen arranges it. */
function LayoutPicture({ layout, wide }: { layout: ChatLayout; wide: boolean }) {
  return (
    <svg viewBox="0 0 40 30" aria-hidden="true" className="h-[29px] w-[37px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="36" height="26" rx="4" />
      {layout === "messages" ? <path d="M17 9h15M8 15h17M8 20h10" />
        : layout === "avatar" ? <><circle cx="20" cy="12" r="4.5" /><path d="M11 23q2-6 9-6t9 6" /></>
        : wide ? <><path d="M19 3v24M10 9h5M6 15h8M6 20h5M22 22q6-10 13 0" /><circle cx="28.5" cy="12" r="3.4" /></>
        : <><circle cx="20" cy="8" r="2.8" /><path d="M14 14q6-7 12 0M3 15h34M17 19h14M8 23h14" /></>}
    </svg>
  );
}

const LAYOUTS: readonly { key: ChatLayout; label: string }[] = [
  { key: "messages", label: "Messages" },
  { key: "avatar", label: "Avatar" },
  { key: "both", label: "Both" },
];

/**
 * TASK-3485: the Chat dropdown. A tinted row names the bot everything opens
 * with (Switch bot › drills into a searchable list), then the layout picker
 * (TASK-3927: Messages, Avatar or Both; one is selected and a tap always goes
 * to that one), Voice call, and the views that review a chat.
 */
export default function ChatModesPanel<B extends PanelBot>({
  bots,
  botSlug,
  pathname,
  search = "",
  callBot,
  tone,
  avatarFor,
  onSelectBot,
  close,
  layout,
  wide,
  onLayout,
}: {
  bots: readonly B[];
  /** The selected bot: the chat on screen, else the last one chosen. */
  botSlug: string | null;
  pathname: string;
  /** location.search, so the pre-call view reads as Voice call. */
  search?: string;
  /** The bot of an active call, which stays pinned to it. */
  callBot: string | null;
  tone: string | undefined;
  avatarFor: (bot: B) => ReactNode;
  onSelectBot: (slug: string) => void;
  close: () => void;
  /** The layout on screen, or null off the chat and avatar pages. */
  layout: ChatLayout | null;
  /** Both puts messages beside the avatar, not over it. */
  wide: boolean;
  /** Go to a layout with the bot the menu names. */
  onLayout: (layout: ChatLayout, bot: string | null) => void;
}) {
  const [switching, setSwitching] = useState(false);
  const [query, setQuery] = useState("");
  const noBotsMessage = useBotListMessage("No bots available");
  const t = toneOf(tone, "emerald");
  // A switch made here names who Messages, History and Turn Log open. On the
  // avatar page the name follows the bot showing: a call may not move (TASK-4991).
  const [picked, setPicked] = useState<string | null>(null);
  const bot = bots.find((b) => b.slug === (picked ?? botSlug)) ?? bots[0] ?? null;
  const slug = bot?.slug ?? null;
  const callRecord = callBot ? bots.find((b) => b.slug === callBot) ?? null : null;
  const current = chatModeOf(pathname, callBot, search);
  const hrefs = chatModeHrefs(slug, callBot);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? bots.filter((b) => `${b.name ?? ""} ${b.slug}`.toLowerCase().includes(q)) : bots;
  }, [bots, query]);

  const rowStyle = (active: boolean) => ({
    "--tone-tint": tint(t.hover, 0.14), "--tone-ring": tint(t.active, 0.6),
    ...(active ? { color: t.active, background: tint(t.hover, 0.18) } : {}),
  }) as CSSProperties;
  const rowClass = (active: boolean) => `flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 text-label outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--tone-ring)] sm:min-h-8 ${
    active ? "" : "text-white/85 hover:bg-[var(--tone-tint)] hover:text-white focus-visible:bg-[var(--tone-tint)]"}`;

  if (switching) {
    return (
      <div data-chat-bot-switcher>
        <button
          type="button"
          data-menu-item=""
          onClick={() => { setSwitching(false); setQuery(""); }}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-caption font-semibold uppercase tracking-[0.12em] outline-none hover:brightness-125 focus-visible:ring-2 focus-visible:ring-cyan-200/70"
          style={headingStyle(tone)}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </button>
        <label className="mx-1 mb-1 flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-2.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-white/50" aria-hidden="true" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search bots"
            aria-label="Search bots"
            className="min-h-9 w-full bg-transparent text-label text-white outline-none placeholder:text-white/40"
          />
        </label>
        <ul aria-label="Switch bot" className="flex flex-col gap-px">
          {shown.map((b) => {
            const active = b.slug === slug;
            return (
              <li key={b.slug}>
                <button
                  type="button"
                  data-menu-item=""
                  aria-current={active ? "true" : undefined}
                  onClick={() => { if (current !== "avatar") setPicked(b.slug); onSelectBot(b.slug); setSwitching(false); setQuery(""); }}
                  style={rowStyle(active)}
                  className={`${rowClass(active)} w-full text-left`}
                >
                  <span aria-hidden="true" className="flex shrink-0">{avatarFor(b)}</span>
                  <span className="min-w-0 flex-1 truncate py-0.5 font-medium leading-snug">{b.name || b.slug}</span>
                  {active ? <Check className="h-3.5 w-3.5 shrink-0" style={{ color: t.active }} aria-hidden="true" /> : null}
                </button>
              </li>
            );
          })}
          {shown.length === 0 ? <li className="px-2.5 py-2 text-caption text-white/50">{bots.length ? "No bots match." : noBotsMessage}</li> : null}
        </ul>
      </div>
    );
  }

  const review = (key: ChatMode, label: string, sub: string, Icon: typeof Phone, href: string) => {
    const active = key === current;
    return (
      <li key={key}>
        <Link href={href} prefetch={false} aria-current={active ? "page" : undefined} onClick={close} style={rowStyle(active)} className={rowClass(active)}>
          <Icon className="h-4 w-4 shrink-0" style={{ color: active ? t.active : t.hover }} aria-hidden="true" />
          <span className="min-w-0 flex-1 py-1 leading-snug">
            <span className="block font-medium">{label}</span>
            <span className="block text-caption text-white/55">{sub}</span>
          </span>
          {active ? <Check className="h-3.5 w-3.5 shrink-0" style={{ color: t.active }} aria-hidden="true" /> : null}
        </Link>
      </li>
    );
  };

  // The call is already on screen in its bot's chat and on the avatar page.
  const callShown = !!callBot && (current === "call" || current === "avatar");
  const callClass = `${rowClass(false)} w-full !min-h-[52px] border border-white/12 text-left`;
  const callBody = (
    <>
      <Phone className="h-4 w-4 shrink-0" style={{ color: t.active }} aria-hidden="true" />
      <span className="min-w-0 flex-1 py-1 leading-snug">
        <span className="block font-medium">{callBot ? "Return to call" : "Voice call"}</span>
        <span className="block truncate text-caption text-white/70">{callBot ? `In a call with ${callRecord?.name || callBot}` : "Open with your mic off"}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
    </>
  );

  return (
    <div data-chat-modes>
      <div className="mb-1 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5" style={{ background: tint(t.hover, 0.12) }}>
        {bot ? <span aria-hidden="true" className="flex shrink-0">{avatarFor(bot)}</span> : null}
        <span className="min-w-0 flex-1 truncate text-label font-semibold text-white">{bot ? bot.name || bot.slug : "No bot"}</span>
        <button
          type="button"
          data-menu-item=""
          onClick={() => setSwitching(true)}
          className="flex min-h-9 shrink-0 items-center gap-0.5 rounded-md px-2 text-caption font-medium text-white/75 outline-none hover:bg-white/[0.06] hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-200/70"
        >
          Switch bot
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="px-2.5 pb-[7px] pt-1.5 text-caption font-semibold uppercase tracking-[0.12em]" style={headingStyle(tone)}>Chat layout</div>
      <div role="group" aria-label="Chat layout" className="grid grid-cols-3 gap-1 px-[3px] pb-[7px]">
        {LAYOUTS.map(({ key, label }) => {
          const active = key === layout;
          return (
            <button
              key={key}
              type="button"
              data-menu-item=""
              aria-pressed={active}
              onClick={() => { onLayout(key, slug); close(); }}
              style={{ ...rowStyle(active), ...(active ? { borderColor: t.active } : {}) }}
              className={`relative flex min-h-[72px] min-w-0 flex-col items-center justify-center gap-[5px] rounded-[10px] border text-label font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--tone-ring)] ${
                active ? "" : "border-white/12 bg-white/[0.02] text-white/85 hover:bg-[var(--tone-tint)] hover:text-white"}`}
            >
              <LayoutPicture layout={key} wide={wide} />
              {label}
              {active ? <Check className="absolute right-1.5 top-1.5 h-3 w-3" strokeWidth={3} aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
      {callShown || !hrefs.call ? (
        <button type="button" data-menu-item="" disabled={!hrefs.call} onClick={close} style={rowStyle(false)} className={`${callClass} disabled:opacity-50`}>{callBody}</button>
      ) : (
        <Link href={hrefs.call} prefetch={false} onClick={close} style={rowStyle(false)} className={callClass}>{callBody}</Link>
      )}
      <div className="mt-1 border-t border-white/[0.06] pt-1">
        <div className="px-2.5 pb-0.5 pt-1 text-caption font-semibold uppercase tracking-[0.12em]" style={headingStyle(tone)}>Review</div>
        <ul aria-label="Review" className="flex flex-col gap-px">
          {review("history", "History", "Past conversations with this bot", History, hrefs.history ?? "/chat/history")}
          {review("turns", "Turn Log", "What happened in each turn", ScrollText, hrefs.turns ?? "/ops/turn-logs")}
        </ul>
      </div>
    </div>
  );
}
