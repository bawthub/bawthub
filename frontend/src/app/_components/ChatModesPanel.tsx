"use client";

import { useMemo, useState } from "react";
import { Check, ChevronLeft, ChevronRight, History, MessageSquare, PersonStanding, Phone, ScrollText, Search } from "lucide-react";
import Link from "@/lib/AppLink";
import type { CSSProperties, ReactNode } from "react";
import { headingStyle, tint, toneOf } from "./navPanel";
import { chatModeOf, chatModeHrefs, visibleChatModes, type ChatMode } from "./chatModes";
import { rememberAvatarChat } from "../avatar/avatarPane";

type PanelBot = { slug: string; name?: string | null };

/**
 * TASK-3485: the Chat dropdown. A tinted row names the bot every mode opens
 * with (Switch bot › drills into a searchable list), then the three ways to
 * chat, then the views that review a chat. Every view on screen is checked;
 * in a split (TASK-3595) picking a checked view closes it, so the other one
 * goes full screen. Text and Avatar combine (TASK-3615): picking the
 * unchecked one of the pair adds it beside the other.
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
  chatPane = null,
  onOpenText,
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
  /** The chat pane a workspace split shows beside the route, and how to close it. */
  chatPane?: { bot: string; close: () => void } | null;
  /** On the avatar page, opens its conversation beside the avatar (TASK-3615). */
  onOpenText?: () => void;
}) {
  const [switching, setSwitching] = useState(false);
  const [query, setQuery] = useState("");
  const t = toneOf(tone, "emerald");
  const bot = bots.find((b) => b.slug === botSlug) ?? bots[0] ?? null;
  const slug = bot?.slug ?? null;
  const callRecord = callBot ? bots.find((b) => b.slug === callBot) ?? null : null;
  const current = chatModeOf(pathname, callBot, search);
  const hrefs = chatModeHrefs(slug, callBot);
  const checked = visibleChatModes(current, !!chatPane);
  const split = checked.length > 1;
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
                  aria-current={active ? "true" : undefined}
                  onClick={() => { onSelectBot(b.slug); setSwitching(false); setQuery(""); }}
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
          {shown.length === 0 ? <li className="px-2.5 py-2 text-caption text-white/50">No bots match.</li> : null}
        </ul>
      </div>
    );
  }

  const mode = (key: ChatMode, label: string, sub: string, Icon: typeof Phone, href: string | null) => {
    const active = checked.includes(key);
    // In a split, a checked row closes its own pane: Text closes the chat
    // pane, the route's view opens the chat pane's bot full screen.
    const closesPane = split && active;
    const target = closesPane && key !== "text" && chatPane ? `/chat/${encodeURIComponent(chatPane.bot)}` : href;
    // TASK-3615: Text and Avatar combine. Text from the avatar page opens its
    // conversation beside it; Avatar from a text chat opens the avatar with
    // that conversation already beside it.
    const addsText = key === "text" && !active && current === "avatar" && !!onOpenText;
    const addsAvatar = key === "avatar" && !active && current === "text";
    const body = (
      <>
        <Icon className="h-4 w-4 shrink-0" style={{ color: active ? t.active : t.hover }} aria-hidden="true" />
        <span className="min-w-0 flex-1 py-1 leading-snug">
          <span className="block font-medium">{label}</span>
          <span className="block text-caption text-white/55">{sub}</span>
        </span>
        {active ? <Check className="h-3.5 w-3.5 shrink-0" style={{ color: t.active }} aria-hidden="true" /> : null}
      </>
    );
    return (
      <li key={key}>
        {addsText ? (
          <button type="button" title="Show the chat beside the avatar" onClick={() => { onOpenText?.(); close(); }} style={rowStyle(active)} className={`${rowClass(active)} w-full text-left`}>{body}</button>
        ) : closesPane && key === "text" && chatPane ? (
          <button type="button" aria-current="true" title="Close the chat pane" onClick={() => { chatPane.close(); close(); }} style={rowStyle(active)} className={`${rowClass(active)} w-full text-left`}>{body}</button>
        ) : target ? (
          <Link href={target} prefetch={false} aria-current={active ? (key === current ? "page" : "true") : undefined} onClick={() => { if (addsAvatar) rememberAvatarChat(callBot ?? slug, true); close(); }} style={rowStyle(active)} className={rowClass(active)}>{body}</Link>
        ) : (
          <span aria-disabled="true" className={`${rowClass(false)} opacity-50`}>{body}</span>
        )}
      </li>
    );
  };

  const callSub = callBot
    ? `In a call with ${callRecord?.name || callBot} · return to it`
    : "Open with your mic off";

  return (
    <div data-chat-modes>
      <div className="mb-1 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5" style={{ background: tint(t.hover, 0.12) }}>
        {bot ? <span aria-hidden="true" className="flex shrink-0">{avatarFor(bot)}</span> : null}
        <span className="min-w-0 flex-1 truncate text-label font-semibold text-white">{bot ? bot.name || bot.slug : "No bot"}</span>
        <button
          type="button"
          onClick={() => setSwitching(true)}
          className="flex min-h-9 shrink-0 items-center gap-0.5 rounded-md px-2 text-caption font-medium text-white/75 outline-none hover:bg-white/[0.06] hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-200/70"
        >
          Switch bot
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <ul aria-label="Ways to chat" className="flex flex-col gap-px">
        {mode("text", "Text", "Send and read messages", MessageSquare, hrefs.text)}
        {mode("call", "Voice call", callSub, Phone, hrefs.call)}
        {mode("avatar", "Avatar", "Talk face to face", PersonStanding, hrefs.avatar)}
      </ul>
      <div className="mt-1 border-t border-white/[0.06] pt-1">
        <div className="px-2.5 pb-0.5 pt-1 text-caption font-semibold uppercase tracking-[0.12em]" style={headingStyle(tone)}>Review</div>
        <ul aria-label="Review" className="flex flex-col gap-px">
          {mode("history", "History", "Past conversations with this bot", History, hrefs.history)}
          {mode("turns", "Turn Log", "What happened in each turn", ScrollText, hrefs.turns)}
        </ul>
      </div>
    </div>
  );
}
