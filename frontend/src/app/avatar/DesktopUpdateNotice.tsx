"use client";

import { useEffect } from "react";
import { DESKTOP_HIT } from "@/lib/desktopMode";
import { noticeText, type DesktopUpdateNotice as Notice } from "./desktopUpdate";

const button = "h-7 shrink-0 rounded-[6px] px-2.5 text-caption font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]";

/** TASK-3803: the small update notice above the desktop window's chat bar. */
export default function DesktopUpdateNotice({ notice, installed, onInstall, onDismiss }: {
  notice: Notice;
  installed: string;
  onInstall: (version: string) => void;
  onDismiss: () => void;
}) {
  // The answer to "Check now" clears itself; an offer stays until it's answered.
  const brief = notice.kind === "current" || notice.kind === "check-failed";
  useEffect(() => {
    if (!brief) return;
    const t = window.setTimeout(onDismiss, 6000);
    return () => window.clearTimeout(t);
  }, [brief, onDismiss]);
  const offered = notice.kind === "available" || notice.kind === "failed";

  return (
    <div
      {...{ [DESKTOP_HIT]: "" }}
      role="status"
      className="pointer-events-auto mx-auto mb-2 flex w-fit max-w-[min(26rem,calc(100%-1rem))] flex-wrap items-center justify-end gap-x-3 gap-y-1.5 rounded-lg border border-[rgba(138,124,255,.4)] bg-[rgba(16,20,48,.97)] px-3 py-2 text-caption text-[#dfe3ff] shadow-xl"
    >
      <span className="min-w-0 flex-[1_1_12rem]">{noticeText(notice, installed)}</span>
      {offered ? (
        <span className="flex gap-1.5">
          <button type="button" className={`${button} hover:bg-white/10`} onClick={onDismiss}>Later</button>
          <button type="button" className={`${button} bg-[#6d5cff] text-white hover:bg-[#7d6eff]`} onClick={() => onInstall(notice.version)}>
            {notice.kind === "failed" ? "Try again" : "Update"}
          </button>
        </span>
      ) : null}
    </div>
  );
}
