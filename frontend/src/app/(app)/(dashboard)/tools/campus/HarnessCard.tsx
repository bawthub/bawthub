/** Running vs latest agent harness versions for one Campus place (TASK-2470). */
import { MANSION_RUNTIME, runtimePlace, type CampusState, type PlaceId } from "./campusModel";
import { MANSION_SLOT, codexMismatch, slotsFor, versionLines, type HarnessSlot } from "./campusHarness";

/** The harness slot a place stands for, or null when it has none. */
export function harnessSlotOf(place: PlaceId): string | null {
  if (place.startsWith("house:")) return place.slice(6);
  if (place === runtimePlace(MANSION_RUNTIME)) return MANSION_SLOT;
  return null;
}

const STATUS_TEXT: Record<HarnessSlot["status"], string> = {
  running: "running",
  last_reported: "last reported",
  unknown: "not reporting",
};

/** "at Nov 18, 09:54": a mansion report never expires, so its age must show. */
export function reportedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `at ${d.toLocaleString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "2-digit", minute: "2-digit" })}`;
}

export function HarnessCard({ state, place, compact }: { state: CampusState; place: PlaceId; compact?: boolean }) {
  const slot = harnessSlotOf(place);
  if (!slot) return null;
  const info = state.harness;
  const rows = slotsFor(info, slot);
  if (info.slots === null) {
    return compact ? null : <p className="mt-2 text-caption text-white/45">Harness versions unavailable.</p>;
  }
  if (!rows.length) return null;

  if (compact) {
    const behind = rows.some((r) => versionLines(r, info.latest).some((l) => l.behind));
    const mismatch = rows.some((r) => codexMismatch(r, info.declaredCodex));
    const unknown = rows.every((r) => r.status === "unknown");
    if (!behind && !mismatch && !unknown) return null;
    return (
      <p className="mt-1 text-caption text-amber-200/80">
        {[unknown ? "versions not reporting" : null, behind ? "harness update available" : null, mismatch ? "codex version mismatch" : null]
          .filter(Boolean).join(" · ")}
      </p>
    );
  }

  return (
    <div className="mt-3" aria-label="Harness versions">
      <h3 className="mb-1.5 text-caption font-semibold uppercase tracking-wide text-white/45">Harness</h3>
      {info.latest === null && <p className="mb-1 text-caption text-white/45">Latest releases unknown.</p>}
      <div className="flex flex-col gap-2">
        {rows.map((r) => {
          const lines = versionLines(r, info.latest);
          const mismatch = codexMismatch(r, info.declaredCodex);
          return (
            <div key={r.backend} className="rounded-[var(--radius-md)] border border-white/10 bg-white/[0.02] p-2">
              <p className="text-caption text-white/80">
                {r.backend} <span className="text-white/45">· {STATUS_TEXT[r.status]}</span>
                {r.status === "last_reported" && r.started_at && (
                  <span className="text-white/45"> {reportedAt(r.started_at)}</span>
                )}
              </p>
              {lines.length > 0 && (
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-caption">
                  {lines.map((l) => (
                    <div key={l.name} className="contents">
                      <dt className="break-all text-white/50">{l.name}</dt>
                      <dd className={l.behind ? "text-amber-200/90" : "text-white/85"}>
                        {l.running}
                        {l.behind ?<span className="text-white/45"> → {l.latest}</span> : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {mismatch && <p className="mt-1 text-caption text-amber-200/80">{mismatch}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
