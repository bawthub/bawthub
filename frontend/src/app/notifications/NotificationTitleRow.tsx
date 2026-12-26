import clsx from "clsx";
import type { ReactNode } from "react";
import { formatDayTime, formatFullTimestamp, timeAgo, toEpochMs } from "@/lib/dates";

/**
 * A bell row's title with its age, and the clock time when there's room:
 * "4:33 AM · 5h". The title comes first: the clock lives in a one-line box that
 * gives up its width before the title gives up any, and a clock that no longer
 * fits wraps out of sight. Below `sm` the panel is a fixed 320px, so only the
 * age shows. No width container here: the panel sizes itself to its rows, and a
 * container would count them as empty.
 */
export default function NotificationTitleRow({ at, timeLabel, wideOnly = false, className, children }: {
  /** When it happened; without a readable one the row is only its title. */
  at?: string | null;
  /** What the time marks, for the tooltip: "Requested", "Started". */
  timeLabel?: string;
  /** Leave the time out on phones, for a row whose title would wrap to make room; it shows the age elsewhere. */
  wideOnly?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const epoch = toEpochMs(at);
  return (
    <div className="flex items-center">
      <span className={clsx("mr-auto flex min-w-0 items-center text-caption", epoch !== null && (wideOnly ? "sm:pr-1" : "pr-1"), className)}>{children}</span>
      {epoch !== null && (
        <time dateTime={new Date(epoch).toISOString()}
          title={`${timeLabel ? `${timeLabel} ` : ""}${formatFullTimestamp(epoch)}`}
          className={clsx("text-caption tabular-nums text-white/50", wideOnly ? "hidden sm:contents" : "contents")}>
          <span className="hidden h-[1lh] min-w-0 shrink-[999999] flex-row-reverse flex-wrap overflow-hidden before:h-[1lh] before:w-px before:content-[''] sm:flex">
            <span className="shrink-0 whitespace-nowrap pl-1">{formatDayTime(epoch)} ·</span>
          </span>
          <span className="shrink-0 whitespace-nowrap pl-1">{timeAgo(epoch, undefined, { short: true })}</span>
        </time>
      )}
    </div>
  );
}
