import Link from "@/lib/AppLink";
import type { OpsBellEntry } from "./opsBellEntries";
import { TONE } from "./NotificationItem";
import { emitAppEvent } from "@/lib/appEvents";

/** Inside the existing bell, not a competing floating status surface. */
export default function OpsJobHistorySection({ entries, onNavigate }: { entries: readonly OpsBellEntry[]; onNavigate: () => void }) {
  if (!entries.length) return null;
  return (
    <section aria-label="Operations" className="mb-1 space-y-1">
      <h3 className="px-1 pt-1 text-caption font-semibold uppercase tracking-wide text-white/55">Operations</h3>
      {entries.map((entry) => {
        const { Icon, color } = TONE[entry.tone];
        return (
          <div key={entry.id} data-ops-job={entry.id} className="rounded-lg border border-white/10 px-2 py-1.5">
            <p className="flex items-start gap-2 text-body text-white/85">
              <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} />
              <span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{entry.summary}</span>
            </p>
            <Link href={entry.action.href} onClick={onNavigate}
              className="mt-1 inline-flex min-h-11 items-center rounded-lg px-2 text-body text-sky-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-sky-300">
              {entry.action.label}
            </Link>
          </div>
        );
      })}
      <button type="button" onClick={() => {
        onNavigate();
        emitAppEvent("app:open-event-log");
      }} className="inline-flex min-h-11 items-center rounded-lg px-2 text-body text-sky-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-sky-300">
        All events
      </button>
    </section>
  );
}
