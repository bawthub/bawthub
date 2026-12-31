"use client";

import { Pin, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { avatarWearers, nameList } from "@/lib/avatarPins";
import { Button } from "@/lib/ui";
import { DesktopNotice, desktopNoticeButton } from "./DesktopUpdateNotice";
import type { BotAvatar } from "./useBotAvatar";

type Action = { label: string; onClick: () => void; main?: boolean; pin?: boolean };

/** How long a notice stays up, and how long it takes to fade. */
const NOTE_MS = 8000;
const FADE_MS = 300;

/** Fades its notice away by itself, but never under a pointer or keyboard focus. */
function FadingNote({ paused, onClose, children }: { paused: boolean; onClose: () => void; children: ReactNode }) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [fading, setFading] = useState(false);
  const held = paused || pointed || focused;
  // The desktop window gets no pointerleave once clicks pass through it; the
  // app's own hover flag (DesktopAvatarChrome) says the cursor has gone.
  useEffect(() => {
    const root = document.documentElement;
    const gone = new MutationObserver(() => { if (!root.hasAttribute("data-desktop-hover")) setPointed(false); });
    gone.observe(root, { attributes: true, attributeFilter: ["data-desktop-hover"] });
    return () => gone.disconnect();
  }, []);
  useEffect(() => {
    if (held) return;
    const fade = setTimeout(() => setFading(true), NOTE_MS);
    const close = setTimeout(onClose, NOTE_MS + FADE_MS);
    return () => { clearTimeout(fade); clearTimeout(close); setFading(false); };
  }, [held, onClose]);
  return (
    <div className={`pointer-events-none w-full transition-opacity duration-300 ${fading ? "opacity-0" : ""}`}
      onPointerEnter={() => setPointed(true)} onPointerMove={() => setPointed(true)} onPointerLeave={() => setPointed(false)}
      // A mouse click leaves focus on the button it pressed; only the keyboard's holds the notice.
      onFocus={(event) => setFocused(event.target.matches(":focus-visible"))}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      {children}
    </div>
  );
}

/**
 * TASK-4741: what a change of avatar did, above the chat box: whether it's just
 * for now, pinned, or everyone's default, and the ways to change that. Nothing
 * waits on it: it fades by itself and leaves things as they are. Not shown
 * until something was changed.
 */
export default function AvatarPinNotice({ avatar, botSlug, botName, bots, nameOf, listOpen }: {
  avatar: BotAvatar;
  botSlug: string;
  botName: string;
  bots: readonly { slug: string; name: string }[];
  nameOf: (path: string) => string;
  /** The open avatar list has the same buttons, so this one hides meanwhile. */
  listOpen: boolean;
}) {
  const { trying, pin, defaultPath } = avatar;
  let title: ReactNode;
  let detail = "";
  let actions: Action[] = [];
  if (avatar.noteClosed) return null;
  if (trying) {
    title = `${nameOf(trying)} · Just for now`;
    detail = `${nameOf(pin ?? defaultPath)} returns when you switch bots or close the avatar.`;
    // Keep never moves: a second tap on "Just for now" must not save anything.
    actions = !pin ? [
      { label: `Pin to ${botName}`, onClick: () => avatar.pinTo(trying), pin: true },
      { label: "Set default", onClick: () => avatar.setDefault(trying) },
    ] : [
      { label: `Keep for ${botName}`, onClick: () => avatar.pinTo(trying), main: !avatar.settled },
      avatar.settled ? { label: `Back to ${nameOf(pin)}`, onClick: avatar.back } : { label: "Just for now", onClick: avatar.settle },
    ];
  } else if (avatar.justPinned && pin) {
    title = <><Pin aria-hidden className="h-4 w-4 shrink-0" />{nameOf(pin)} pinned to {botName}</>;
  } else if (avatar.justDefault) {
    title = `${nameOf(defaultPath)} · Default`;
    detail = `Shared by ${nameList(avatarWearers(defaultPath, bots, avatar.pins, defaultPath, botSlug).map((b) => b.name))}.`;
  } else return null;

  const note = DESKTOP_AVATAR ? (
    <DesktopNotice actions={actions.length ? (
      <span className="grid w-full grid-cols-2 gap-1.5">
        {actions.map((a, slot) => (
          <button key={slot} type="button" onClick={a.onClick}
            className={`${desktopNoticeButton} !h-auto min-h-7 min-w-0 py-1 [overflow-wrap:anywhere] ${a.main ? "bg-[#6d5cff] text-white hover:bg-[#7d6eff]" : "hover:bg-white/10"}`}>{a.label}</button>
        ))}
      </span>
    ) : null}>
      <span className="flex items-center gap-1.5 font-semibold">
        {title}
        {actions.length > 0 && (
          <button type="button" aria-label="Close" title="Close" onClick={avatar.closeNote}
            className={`${desktopNoticeButton} -my-1 -mr-1.5 ml-auto flex w-7 items-center justify-center !px-0 hover:bg-white/10`}><X aria-hidden className="h-3.5 w-3.5" /></button>
        )}
      </span>
      {detail}
    </DesktopNotice>
  ) : (
    <div role="status" data-avatar-pin-notice=""
      className={`${listOpen ? "invisible " : ""}pointer-events-auto relative mx-auto w-fit max-w-[min(30.625rem,100%)] border border-white/15 bg-slate-950/95 shadow-xl shadow-black/40 ${detail ? "rounded-2xl p-3" : "rounded-full px-3.5 py-2"}`}>
      <p className={`flex items-center gap-1.5 text-body font-semibold text-cyan-200 [overflow-wrap:anywhere] ${actions.length ? "pr-8" : ""}`}>{title}</p>
      {detail && <p className="mt-0.5 text-label leading-snug text-slate-300">{detail}</p>}
      {actions.length > 0 && (
        <>
          <button type="button" aria-label="Close" title="Close" onClick={avatar.closeNote}
            className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] pointer-coarse:right-0 pointer-coarse:top-0 pointer-coarse:h-11 pointer-coarse:w-11"><X aria-hidden className="h-4 w-4" /></button>
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            {actions.map((a, slot) => (
              <Button key={slot} variant={a.main ? "accent" : "secondary"} className="min-h-11 min-w-0" onClick={a.onClick}>
                {a.pin && <Pin aria-hidden className="h-3.5 w-3.5 shrink-0" />}<span className="min-w-0 [overflow-wrap:anywhere]">{a.label}</span>
              </Button>
            ))}
          </div>
        </>
      )}
    </div>
  );
  // Each change is its own notice, with its own time. "Pinned" goes by itself (useBotAvatar).
  return actions.length ? <FadingNote key={trying ?? defaultPath} paused={listOpen} onClose={avatar.closeNote}>{note}</FadingNote> : note;
}
