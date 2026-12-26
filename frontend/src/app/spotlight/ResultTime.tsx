import { formatResultTime } from "./formatResultTime";
import { useMinuteNow } from "@/lib/useMinuteNow";

/** "Oct 24 · 12:19 PM · 8m ago" in the user's locale/timezone; the relative part ticks each minute. */
export default function ResultTime({ value, titlePrefix, className = "" }: { value: number | string | null | undefined; titlePrefix?: string; className?: string }) {
  const now = useMinuteNow();
  const time = formatResultTime(value, now);
  if (!time) return null;
  return <time dateTime={time.iso} title={titlePrefix ? `${titlePrefix} ${time.title}` : time.title}
    className={`whitespace-nowrap text-caption tabular-nums ${className}`}>{time.label}</time>;
}
