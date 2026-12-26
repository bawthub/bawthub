import { useEffect, useId, useState } from "react";
import { BookOpen, ChevronRight, History } from "lucide-react";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { BotChip, type BotChipProps } from "@/lib/bots/BotChip";
import { canonicalMessageAuthor } from "../messageAuthor";
import type { ContinuitySource } from "./sessionDetailsApi";
import { groupContinuitySources } from "./sessionDetailsPresentation";
import { continuityDayLabel, continuityTimeLabel, groupContinuityDays } from "./sessionContinuityTime";

const MORE = "rounded px-1 text-caption font-medium text-sky-300 hover:bg-white/5 hover:text-sky-200 focus-visible:outline-2 focus-visible:outline-sky-300";

interface Props {
  messages: ContinuitySource[];
  party: BotChipProps;
  userId: string | null;
}

/** Dense log-style source transcript: one row per message, thin day rules, clamped long bodies. */
export function SessionContinuityTranscript({ messages, party, userId }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <ol aria-label="Context sources" className="space-y-3">
    {groupContinuityDays(messages, timeZone).map((day) => {
      const label = continuityDayLabel(day.timestamp, now, timeZone);
      return <li key={day.messages[0].index}>
        <div data-context-day={day.key} className="sticky top-0 z-10 -mx-1 flex items-center gap-2 bg-slate-950/95 px-1 py-1 text-caption">
          <span className="font-semibold capitalize text-sky-200">{label.relative}</span>
          {label.exact ? <span className="text-white/50">{label.exact}</span> : null}
          <span aria-hidden="true" className="h-px flex-1 bg-white/10" />
        </div>
        <ol className="divide-y divide-white/[0.06]" aria-label={label.exact || label.relative}>
          {groupContinuitySources(day.messages).map((group) => <li key={group.messages[0].index}>
            {group.bookkeeping ? <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 py-1.5 text-caption text-white/50 hover:text-white/70 focus-visible:outline-2 focus-visible:outline-sky-300 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" />
                <History className="size-3.5 shrink-0" />
                Earlier session reset · {group.messages.length} {group.messages.length === 1 ? "record" : "records"}
              </summary>
              <div className="divide-y divide-white/[0.06] border-l border-white/10 pl-3">
                {group.messages.map((message) => <SourceMessage key={message.index} message={message} party={party} userId={userId} now={now} timeZone={timeZone} />)}
              </div>
            </details> : <SourceMessage message={group.messages[0]} party={party} userId={userId} now={now} timeZone={timeZone} />}
          </li>)}
        </ol>
      </li>;
    })}
  </ol>;
}

function SourceMessage({ message, party, userId, now, timeZone }: Omit<Props, "messages"> & { message: ContinuitySource; now: number; timeZone: string }) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  if (!message.available) return <p className="py-1.5 text-caption italic text-white/45">Source {message.index + 1} is no longer available.</p>;
  const content = message.content ?? "";
  const long = content.length > 600 || content.split("\n").length > 8;
  const summary = message.role === "summary";
  const user = message.role === "user";
  const timestamp = continuityTimeLabel(message.timestamp, now, timeZone);
  return <article data-source-index={message.index} className={`min-w-0 py-2 ${summary ? "-mx-2 rounded-md bg-sky-300/[0.05] px-2" : ""}`}>
    <header className="flex min-w-0 items-center gap-2 text-caption leading-5">
      {summary ? <h5 className="flex items-center gap-1.5 font-semibold text-sky-200"><BookOpen className="size-3.5" />Summary</h5>
        : user ? <span className="font-semibold text-white/80">{userId ? canonicalMessageAuthor("user", userId).displayName : "User"}</span>
          : message.role === "assistant" ? <BotChip {...party} size="xs" variant="plain" uppercase={false} />
            : <span className="font-semibold text-white/70">{message.role ?? "Source"}</span>}
      {message.shortened ? <span className="rounded bg-amber-200/10 px-1.5 text-caption text-amber-200">shortened</span> : null}
      {timestamp ? <time dateTime={timestamp.iso} title={`${timestamp.exact} · ${timestamp.relative}`} className="ml-auto shrink-0 tabular-nums text-white/45">{timestamp.clock}</time>
        : <span className="ml-auto text-white/40">no time</span>}
    </header>
    <div id={bodyId} className={`mt-0.5 ${user ? "text-white/95" : "text-white/80"}`}>
      <CoreMarkdown content={long && !expanded ? `${content.slice(0, 400).split("\n").slice(0, 5).join("\n").trimEnd()}…` : content} className="text-body leading-6 [overflow-wrap:anywhere] [&_p]:my-1 [&_pre]:my-1.5 [&_ul]:my-1 [&_ol]:my-1" />
    </div>
    {long ? <button type="button" className={MORE} aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>{expanded ? "less" : "more"}</button> : null}
  </article>;
}
