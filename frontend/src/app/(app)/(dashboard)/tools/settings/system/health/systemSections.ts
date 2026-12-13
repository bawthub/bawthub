/**
 * TASK-3140: the System page sorted by what things are. Pure: health checks in,
 * sections out. Containers (programs on the server, with the inside checks
 * that test them as their parts), Accounts & keys (providers) and things
 * Watched outside the app (house, backups, network).
 */
import type { HealthCheckResult, HealthStatus } from "@/lib/systemHealth";
import { HEALTH_RANK, worstStatus } from "@/lib/systemHealth";
import { providerGroup } from "./checkDescriptions";

export type SectionId = "containers" | "accounts" | "watched";
export const SECTION_LABEL: Record<SectionId, string> = {
  containers: "Containers",
  accounts: "Accounts & keys",
  watched: "Watched outside the app",
};

/** A row: a check plus the inside checks that test it. */
export interface SystemItem {
  check: HealthCheckResult;
  parts: HealthCheckResult[];
  /** Worst of the check and its parts. */
  status: HealthStatus;
}

export type NoteTone = "ok" | "warn" | "bad" | "muted";
export interface SystemGroup {
  key: string;
  name: string;
  items: SystemItem[];
  status: HealthStatus;
  /** Right side of the folded line: "N ok" or the notable thing. */
  note: { text: string; tone: NoteTone };
  /** Every item is a provider that isn't set up. */
  unconfigured: boolean;
}

export interface SystemSections {
  problems: { check: HealthCheckResult; section: SectionId }[];
  containers: SystemGroup[];
  accounts: SystemGroup[];
  watched: SystemItem[];
}

/** Service checks' free-text groups that belong to the llm-bawt app. */
const CONTAINER_GROUP_ALIAS: Record<string, string> = { Core: "llm-bawt", "Agent bridges": "llm-bawt" };
const CONTAINER_GROUP_ORDER = ["BawtHub", "llm-bawt", "Voice", "Tools"];
const ACCOUNT_GROUP_ORDER = ["AI models", "Search & news", "GitHub & vault", "Other", "Not set up"];

export const isUnconfigured = (check: HealthCheckResult) => check.provider?.state === "unconfigured";

function sectionOf(check: HealthCheckResult): SectionId {
  if (check.kind === "provider") return "accounts";
  if (check.kind === "service" || check.kind === "docker" || check.kind === "builtin" || check.partOf) return "containers";
  return "watched";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function restartCount(check: HealthCheckResult): number {
  return (check.containers ?? []).reduce((sum, c) => sum + (c.restartCount ?? 0), 0);
}

function groupNote(name: string, items: SystemItem[], unconfigured: boolean): SystemGroup["note"] {
  if (unconfigured) return { text: items.map((i) => i.check.name).join(", "), tone: "muted" };
  const down = items.filter((i) => i.status === "down").length;
  const degraded = items.filter((i) => i.status === "degraded").length;
  if (down) return { text: `${down} down`, tone: "bad" };
  // An expiring credential reports its own words ("token expires in 3 days").
  const advisory = items.find((i) => i.check.advisory && i.check.status !== "ok");
  if (advisory && degraded === 1) return { text: `${advisory.check.name}: ${advisory.check.reason ?? "needs attention soon"}`, tone: "warn" };
  if (degraded) return { text: `${degraded} degraded`, tone: "warn" };
  const restarts = items.reduce((sum, i) => sum + restartCount(i.check), 0);
  if (restarts) return { text: plural(restarts, "restart"), tone: "warn" };
  return { text: `${items.length} ok`, tone: "ok" };
}

function makeGroups(entries: [string, SystemItem[]][], order: string[]): SystemGroup[] {
  const rank = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
  return entries
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([name, items]) => {
      const unconfigured = items.every((i) => isUnconfigured(i.check));
      return { key: name, name, items, status: worstStatus(items.map((i) => i.status)), note: groupNote(name, items, unconfigured), unconfigured };
    });
}

function pushTo(map: Map<string, SystemItem[]>, key: string, item: SystemItem) {
  map.set(key, [...(map.get(key) ?? []), item]);
}

export function buildSystemSections(checks: HealthCheckResult[]): SystemSections {
  const bySlug = new Map(checks.map((c) => [c.slug, c]));
  // A part whose container isn't on the page stands on its own row.
  const partsOf = new Map<string, HealthCheckResult[]>();
  for (const check of checks) {
    if (check.partOf && bySlug.has(check.partOf)) partsOf.set(check.partOf, [...(partsOf.get(check.partOf) ?? []), check]);
  }
  const containers = new Map<string, SystemItem[]>();
  const accounts = new Map<string, SystemItem[]>();
  const watched: SystemItem[] = [];
  for (const check of checks) {
    if (check.partOf && bySlug.has(check.partOf)) continue;
    const parts = partsOf.get(check.slug) ?? [];
    const item: SystemItem = { check, parts, status: worstStatus([check.status, ...parts.map((p) => p.status)]) };
    const section = sectionOf(check);
    if (section === "containers") pushTo(containers, CONTAINER_GROUP_ALIAS[check.group] ?? check.group, item);
    else if (section === "accounts") pushTo(accounts, isUnconfigured(check) ? "Not set up" : providerGroup(check), item);
    else watched.push(item);
  }
  const problems = checks
    .filter((c) => c.status !== "ok")
    .sort((a, b) => HEALTH_RANK[b.status] - HEALTH_RANK[a.status])
    .map((check) => ({ check, section: sectionOf(check) }));
  return {
    problems,
    containers: makeGroups([...containers], CONTAINER_GROUP_ORDER),
    accounts: makeGroups([...accounts], ACCOUNT_GROUP_ORDER),
    watched,
  };
}

/** Parts in an item: each part check's components, or the part itself. */
export function partCounts(item: SystemItem): { total: number; ok: number } {
  let total = 0, ok = 0;
  for (const part of item.parts) {
    const units = part.children?.length ? part.children.map((c) => c.status) : [part.status];
    total += units.length;
    ok += units.filter((s) => s === "ok").length;
  }
  return { total, ok };
}
