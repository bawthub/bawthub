import { formatDuration, toEpochMs } from "@/lib/dates";
import type { HelperPc, HelperRun } from "./useHelperPcs";

export const since = (at: string | null, now: number): string => {
  const ms = toEpochMs(at);
  return ms === null ? "" : formatDuration(Math.max(0, (now - ms) / 1000), { wholeMinutes: true });
};
const gb = (mb: number) => `${Math.round(mb / 1024)} GB`;
export const installed = (pc: HelperPc): string =>
  [pc.cpus && `${pc.cpus} CPU cores`, pc.memory_mb && `${gb(pc.memory_mb)} of memory`].filter(Boolean).join(" and ");
const memoryLimit = (pc: HelperPc): string => pc.memory_limit_mb ? `${gb(pc.memory_limit_mb)} limit` : "No set limit";

export const canRun = (pc: HelperPc): [what: string, how: string] => [
  pc.suites.length > 1 ? "Focused + full tests" : pc.suites[0] === "full" ? "Full test suite only" : "Focused tests only",
  `Docker · ${memoryLimit(pc)}${pc.only_when_idle ? " · When idle" : ""}`,
];

const runLine = (run: HelperRun, now: number): string =>
  [run.repo, run.task, since(run.started_at, now)].filter(Boolean).join(" · ");

/** What a PC is doing, in two lines. */
export function activity(pc: HelperPc, now: number): { title: string; sub: string; tone: "busy" | "warn" | "calm" } {
  if (pc.answering === null) return { title: "Checking…", sub: "Looking for this computer.", tone: "calm" };
  if (!pc.answering) return {
    title: ["Not answering", since(pc.answering_since, now)].filter(Boolean).join(" · "),
    sub: pc.enabled ? "Other computers run its tests until it's back." : "No new work when it reconnects.", tone: "warn",
  };
  const [run, ...more] = pc.running;
  if (run) return {
    title: pc.enabled ? "Running tests" : "Finishing tests",
    sub: pc.enabled ? runLine(run, now) + (more.length ? ` · and ${more.length} more` : "")
      : [run.repo, "No new work after this."].filter(Boolean).join(" · "),
    tone: "busy",
  };
  if (pc.enabled && pc.only_when_idle && pc.in_use !== false) return {
    title: "Waiting for idle time", sub: pc.in_use ? "Someone is using this PC." : "It can't tell BawtHub whether someone is using it.",
    tone: pc.in_use ? "calm" : "warn",
  };
  return pc.enabled ? { title: "Ready", sub: "No tests running.", tone: "calm" } : { title: "Connected", sub: "Not taking new work", tone: "calm" };
}

const SIZES_GB = [8, 16, 32, 64, 128, 256];

/** The limits this PC has room for, smallest first, after "No set limit". A single test takes 6 GB, so none is smaller. */
export function memoryChoices(pc: Pick<HelperPc, "memory_mb" | "memory_limit_mb">): { value: string; label: string }[] {
  const sizes = SIZES_GB.map((size) => size * 1024).filter((mb) => mb < (pc.memory_mb ?? Infinity));
  if (pc.memory_limit_mb && !sizes.includes(pc.memory_limit_mb)) sizes.push(pc.memory_limit_mb);
  return [{ value: "", label: "No set limit" }, ...sizes.sort((a, b) => a - b).map((mb) => ({ value: String(mb), label: gb(mb) }))];
}

/** What a new PC starts with: about half its memory, so the person using it notices little. */
export const startingLimit = (memory: number | null): number | null =>
  SIZES_GB.map((size) => size * 1024).filter((mb) => memory !== null && mb <= memory * 0.55).at(-1) ?? null;
