import type {
  CompanionMemoryStatus, CompanionMemoryUpdate, CompanionMoment, CompanionMomentKind, CompanionMomentsResponse,
} from "@/lib/api-types";
import { toEpochMs } from "@/lib/dates";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const KIND_LABELS: Record<CompanionMomentKind, string> = {
  life: "Your life", promise: "Promise", style: "How to talk to you", joke: "Running joke", milestone: "Milestone",
};

// ─── Cache ───────────────────────────────────────────────────────────────

/** One bot's memories of one person, as the page caches them. */
export interface CompanionMemoryData {
  memories: CompanionMoment[];
  status: CompanionMemoryStatus;
  /** When the server sent the newest live change, so an older one can't undo it. */
  ts: number;
  /** The same for each memory: a change of one arriving late says nothing about the others. */
  seen: Record<string, number>;
  /** Goes up with every read and every new status. */
  rev: number;
}

export function fromResponse(response: CompanionMomentsResponse, old?: CompanionMemoryData): CompanionMemoryData {
  return {
    memories: [...response.moments, ...response.retired], status: response.status,
    ts: old?.ts ?? 0, seen: old?.seen ?? {}, rev: (old?.rev ?? 0) + 1,
  };
}

/** Put changed memories in, and take deleted ones out. */
export function mergeMemories(old: CompanionMoment[], changed: CompanionMoment[], deleted: string[] = []): CompanionMoment[] {
  const next = new Map(changed.map((m) => [m.id, m]));
  const kept = old.filter((m) => !deleted.includes(m.id)).map((m) => {
    const now = next.get(m.id) ?? m;
    next.delete(m.id);
    return now;
  });
  return [...kept, ...next.values()];
}

/** The server's `companion_memory` event. */
export interface CompanionMemoryEvent {
  bot_id: string;
  user_id: string;
  ts: number;
  status: CompanionMemoryStatus;
  memories: CompanionMoment[];
  deleted: string[];
}

export function isEventFor(detail: unknown, botId: string, userId: string): detail is CompanionMemoryEvent {
  const event = detail as Partial<CompanionMemoryEvent> | null;
  return event?.bot_id === botId && !!event.status && Array.isArray(event.memories)
    && String(event.user_id).toLowerCase() === userId.toLowerCase();
}

export function applyEvent(old: CompanionMemoryData, event: CompanionMemoryEvent): CompanionMemoryData {
  const fresh = (id: string) => event.ts >= (old.seen[id] ?? 0);
  const memories = event.memories.filter((m) => fresh(m.id)), deleted = event.deleted.filter(fresh);
  const changed = {
    ...old, memories: mergeMemories(old.memories, memories, deleted),
    seen: { ...old.seen, ...Object.fromEntries([...memories.map((m) => m.id), ...deleted].map((id) => [id, event.ts])) },
  };
  return event.ts < old.ts ? changed : { ...changed, status: event.status, ts: event.ts, rev: old.rev + 1 };
}

// ─── Dates in words ──────────────────────────────────────────────────────

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
const daysAgo = (ms: number, now: number) => Math.round((startOfDay(now) - startOfDay(ms)) / DAY);

const calendar = (ms: number, now: number) => new Date(ms).toLocaleDateString("en-US", {
  month: "short", day: "numeric",
  ...(new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
});
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** "Today", "Yesterday", "Dec 22", "Dec 22, 2025". */
export function dayLabel(value: unknown, now: number): string {
  const at = toEpochMs(value);
  if (at === null) return "";
  const ago = daysAgo(at, now);
  return ago === 0 ? "Today" : ago === 1 ? "Yesterday" : calendar(at, now);
}

/** "Today, 3:04 AM". */
export function whenLabel(value: unknown, now: number): string {
  const at = toEpochMs(value);
  return at === null ? "" : `${dayLabel(at, now)}, ${clock(at)}`;
}

/** Midnight here on a plain "2026-12-29" (which on its own means midnight UTC). */
const plainDay = (value: string) => toEpochMs(new Date(`${value.slice(0, 10)}T00:00:00`));

/** Inside a sentence: "last night" for the nightly update's hours, else "today", "yesterday" or "on Dec 20". */
export function nightWord(value: unknown, now: number): string {
  const at = toEpochMs(value);
  if (at === null) return "";
  const ago = daysAgo(at, now);
  if (ago === 0) return new Date(at).getHours() < 6 ? "last night" : "today";
  return ago === 1 ? "yesterday" : `on ${calendar(at, now)}`;
}

/** When a failed update is tried again: "at 4:10 AM", "tonight at about 3 AM". */
export function retryWord(value: unknown, now: number): string {
  const at = toEpochMs(value);
  if (at === null || at <= now) return "shortly";
  if (daysAgo(at, now) === 0) return `at ${clock(at)}`;
  const hour = new Date(at).getHours();
  if (at - now < DAY + 6 * HOUR && hour < 6) return `tonight at about ${hour || 12} AM`;
  return `on ${whenLabel(at, now)}`;
}

/** "Comes up Jan 6", until that day has passed. */
export function comesUp(memory: Pick<CompanionMoment, "follow_up_after" | "status">, now: number): string | null {
  const at = memory.follow_up_after ? plainDay(memory.follow_up_after) : null;
  if (at === null || memory.status !== "active") return null;
  const ahead = -daysAgo(at, now);
  return ahead < 0 ? null : `Comes up ${ahead === 0 ? "today" : ahead === 1 ? "tomorrow" : calendar(at, now)}`;
}

// ─── What an update did ──────────────────────────────────────────────────

export type ChangeKind = "New" | "Changed" | "Forgotten";
export interface UpdateGroup {
  id: string;
  at: string;
  read: number;
  discarded: boolean;
  /** Each memory once, by what became of it. */
  changes: { id: string; kind: ChangeKind }[];
}

/** Finished updates, newest first, with the parts of one run put together. */
export function updateGroups(updates: CompanionMemoryUpdate[]): UpdateGroup[] {
  const runs = new Map<string, CompanionMemoryUpdate[]>();
  for (const update of updates) {
    if (update.status !== "done") continue;
    const run = update.run_id ?? update.id;
    runs.set(run, [...(runs.get(run) ?? []), update]);
  }
  return [...runs].map(([id, parts]) => {
    const kinds = new Map<string, ChangeKind>();
    // A memory both written and dropped in one run is gone; one written and reworded is new.
    for (const part of parts) for (const memory of part.revised) kinds.set(memory, "Changed");
    for (const part of parts) for (const memory of part.added) kinds.set(memory, "New");
    for (const part of parts) for (const memory of part.retired) kinds.set(memory, "Forgotten");
    const order: ChangeKind[] = ["New", "Changed", "Forgotten"];
    return {
      id, at: parts.reduce((last, p) => ((toEpochMs(p.at) ?? 0) > (toEpochMs(last) ?? 0) ? p.at : last), parts[0].at),
      read: parts.reduce((sum, p) => sum + p.messages_read, 0),
      discarded: parts.every((p) => p.discarded),
      changes: [...kinds].map(([memory, kind]) => ({ id: memory, kind }))
        .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
    };
  });
}

/** "2 new, 1 changed, 1 forgotten". */
export function groupSummary(group: UpdateGroup): string {
  if (group.discarded) return "Discarded by you";
  const count = (kind: ChangeKind) => group.changes.filter((c) => c.kind === kind).length;
  const said = [[count("New"), "new"], [count("Changed"), "changed"], [count("Forgotten"), "forgotten"]]
    .filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
  return said.length ? said.join(", ") : "Nothing worth keeping";
}

/** "New last night" on what the newest update wrote or changed, for a day and unless the user has reworded it since. */
export function recentTag(memory: CompanionMoment, latest: UpdateGroup | undefined, now: number): { kind: ChangeKind; when: string } | null {
  if (!latest || memory.status !== "active") return null;
  const at = toEpochMs(latest.at);
  const kind = latest.changes.find((c) => c.id === memory.id)?.kind;
  if (at === null || now - at > DAY || !kind || kind === "Forgotten" || memory.old_versions.at(-1)?.by === "user") return null;
  return { kind, when: nightWord(at, now) };
}

// ─── What the status box shows ───────────────────────────────────────────

export type StatusView =
  | "off" | "cannot" | "first" | "updating" | "held" | "put-aside" | "missed" | "missed-nights" | "none" | "normal";

export function statusView(status: CompanionMemoryStatus): StatusView {
  if (!status.on) return "off";
  if (!status.can_update) return "cannot";
  if (status.first_update && !status.problem) return "first";
  if (status.updating) return "updating";
  if (status.problem) {
    if (status.problem.held) return "held";
    if (status.problem.nights >= 2) return "missed-nights";
    return status.problem.kind === "refused" ? "put-aside" : "missed";
  }
  return status.updates.some((u) => u.status === "done") ? "normal" : "none";
}

/** Green, amber, red or grey. */
export function statusDot(view: StatusView): "ok" | "warn" | "bad" | "off" {
  if (view === "off") return "off";
  if (view === "missed-nights") return "bad";
  return view === "held" || view === "put-aside" || view === "missed" || view === "cannot" ? "warn" : "ok";
}

/** The server's reason as a clause: "the model sent a blank reply". */
export function reasonClause(detail: string | null): string {
  const text = (detail ?? "").trim().replace(/\.+$/, "");
  return text ? text.length > 180 ? `${text.slice(0, 179)}…` : text : "it stopped partway";
}

// ─── The list ────────────────────────────────────────────────────────────

export type MemoryTab = "active" | "muted" | "retired";

/** Newest first: by when it was said, or when it was forgotten. */
export function inTab(memories: CompanionMoment[], tab: MemoryTab): CompanionMoment[] {
  const at = (m: CompanionMoment) => toEpochMs(tab === "retired" ? m.retired_at ?? m.told_at : m.told_at) ?? 0;
  return memories.filter((m) => m.status === tab).sort((a, b) => at(b) - at(a));
}

/** Why a forgotten memory is gone: "Dash let this go last night: the trip is over." */
export function whyForgotten(memory: CompanionMoment, botName: string, now: number): string {
  const when = nightWord(memory.retired_at, now);
  const lead = `${memory.retired_by === "user" ? "You forgot this" : `${botName} let this go`}${when ? ` ${when}` : ""}`;
  const why = memory.retired_by === "user" ? "" : (memory.retired_why ?? "").trim().replace(/\.+$/, "");
  return why ? `${lead}: ${why.charAt(0).toLowerCase()}${why.slice(1)}.` : `${lead}.`;
}

/** One line for a bot's settings: "8 memories. Last update today, 3:04 AM." */
export function memoryNote(data: CompanionMemoryData, now: number): string {
  const kept = data.memories.filter((m) => m.status !== "retired").length;
  const latest = updateGroups(data.status.updates)[0];
  const count = `${kept} ${kept === 1 ? "memory" : "memories"}.`;
  if (!latest) return `${count} No update yet.`;
  return `${count} Last update ${whenLabel(latest.at, now).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase())}.`;
}
