/**
 * Agent harness versions on Campus (TASK-2470): what each house and the
 * mansion run (llm-bawt `harness.slots`, kept current by
 * `harness_versions_changed`) next to the newest checked releases
 * (`harness.latest`, kept current by `harness_latest_changed`).
 */

export type HarnessSlotStatus = "running" | "unknown" | "last_reported";

export interface HarnessVersions {
  harness?: Record<string, string | null>;
  claude_cli?: string | null;
  image?: string | null;
  started_at?: string | null;
}

export interface HarnessSlot {
  /** A house id, or "mansion". */
  slot: string;
  backend: string;
  status: HarnessSlotStatus;
  /** null unless the record is current (running) or the mansion's last report. */
  versions: HarnessVersions | null;
  started_at: string | null;
}

export interface HarnessLatest {
  packages: Record<string, { version: string; observed_at: string | null }>;
  claude_cli: { version: string; observed_at: string | null } | null;
}

export interface HarnessInfo {
  /** null: the version store couldn't be read. */
  slots: Record<string, HarnessSlot> | null;
  /** null: the latest-release record couldn't be read. */
  latest: HarnessLatest | null;
  /** The codex client version the app's ChatGPT model discovery declares. */
  declaredCodex: string | null;
}

export const EMPTY_HARNESS: HarnessInfo = { slots: null, latest: null, declaredCodex: null };

export const MANSION_SLOT = "mansion";

export function slotKey(slot: string, backend: string): string {
  return `${slot}/${backend}`;
}

const STATUSES = new Set(["running", "unknown", "last_reported"]);

export function parseSlot(d: unknown): HarnessSlot | null {
  const s = d as Partial<HarnessSlot> | null;
  if (!s || typeof s !== "object" || typeof s.slot !== "string" || typeof s.backend !== "string") return null;
  const status = STATUSES.has(s.status as string) ? s.status as HarnessSlotStatus : "unknown";
  const versions = s.versions && typeof s.versions === "object" ? s.versions : null;
  return { slot: s.slot, backend: s.backend, status, versions, started_at: typeof s.started_at === "string" ? s.started_at : null };
}

export function parseLatest(d: unknown): HarnessLatest | null {
  const l = d as Partial<HarnessLatest> | null;
  if (!l || typeof l !== "object" || !l.packages || typeof l.packages !== "object") return null;
  return { packages: l.packages, claude_cli: l.claude_cli && typeof l.claude_cli === "object" ? l.claude_cli : null };
}

export function harnessFromSnapshot(h: unknown): HarnessInfo {
  const raw = h as { slots?: unknown; latest?: unknown; declared?: { codex_client_version?: unknown } } | null | undefined;
  if (!raw || typeof raw !== "object") return EMPTY_HARNESS;
  let slots: Record<string, HarnessSlot> | null = null;
  if (Array.isArray(raw.slots)) {
    slots = {};
    for (const r of raw.slots) {
      const s = parseSlot(r);
      if (s) slots[slotKey(s.slot, s.backend)] = s;
    }
  }
  const declared = raw.declared?.codex_client_version;
  return { slots, latest: parseLatest(raw.latest), declaredCodex: typeof declared === "string" && declared ? declared : null };
}

/** One displayed version line. */
export interface VersionLine {
  name: string;
  running: string | null;
  latest: string | null;
  behind: boolean;
}

const PEP440 =
  /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?(\d*))?(?:(?:-(\d+))|(?:[-_.]?(?:post|rev|r)[-_.]?(\d*)))?(?:[-_.]?dev[-_.]?(\d*))?(?:\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/i;
const PRE_RANK: Record<string, number> = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };

/** A PEP 440 sort key, or null when the string isn't a PEP 440 version. */
export function versionKey(v: string): number[] | null {
  const m = PEP440.exec(v.trim());
  if (!m) return null;
  const [, epoch, release, pre, preN, postImplicit, postN, devN] = m;
  const rel = release.split(".").map(Number);
  while (rel.length > 1 && rel[rel.length - 1] === 0) rel.pop();
  const hasPost = postImplicit !== undefined || postN !== undefined;
  const hasDev = devN !== undefined;
  // Pre-release slot: dev-only releases sort before a/b/rc; finals after.
  const preKey = pre ? [PRE_RANK[pre.toLowerCase()], Number(preN || 0)]
    : hasDev && !hasPost ? [-1, 0] : [3, 0];
  const postKey = hasPost ? [1, Number(postImplicit ?? postN ?? 0)] : [0, 0];
  const devKey = hasDev ? [0, Number(devN || 0)] : [1, 0];
  // Local labels (+abc) don't change ordering against a public release here.
  return [Number(epoch || 0), rel.length, ...rel, ...preKey, ...postKey, ...devKey];
}

function cmpKeys(a: number[], b: number[]): number {
  // Release lengths differ: compare releases segment-wise, padded with zeros.
  const [ea, la] = [a[0], a[1]], [eb, lb] = [b[0], b[1]];
  if (ea !== eb) return ea - eb;
  const ra = a.slice(2, 2 + la), rb = b.slice(2, 2 + lb);
  for (let i = 0; i < Math.max(la, lb); i++) {
    const d = (ra[i] ?? 0) - (rb[i] ?? 0);
    if (d) return d;
  }
  const ta = a.slice(2 + la), tb = b.slice(2 + lb);
  for (let i = 0; i < ta.length; i++) if (ta[i] !== tb[i]) return ta[i] - tb[i];
  return 0;
}

/** Running is older than the latest known release (PEP 440 order); an
 * unparseable version never gets a badge. */
export function isBehind(running: string | null, latest: string | null): boolean {
  if (!running || !latest) return false;
  const a = versionKey(running), b = versionKey(latest);
  return !!a && !!b && cmpKeys(a, b) < 0;
}

export function versionLines(slot: HarnessSlot, latest: HarnessLatest | null): VersionLine[] {
  const v = slot.versions;
  if (!v) return [];
  const lines: VersionLine[] = [];
  for (const [name, running] of Object.entries(v.harness ?? {})) {
    if (!running) continue;
    const l = latest?.packages[name]?.version ?? null;
    lines.push({ name, running, latest: l, behind: isBehind(running, l) });
  }
  if (v.claude_cli) {
    const l = latest?.claude_cli?.version ?? null;
    lines.push({ name: "claude CLI", running: v.claude_cli, latest: l, behind: isBehind(v.claude_cli, l) });
  }
  return lines;
}

/** The running codex CLI differs from what model discovery declares. */
export function codexMismatch(slot: HarnessSlot, declared: string | null): string | null {
  const running = slot.versions?.harness?.["openai-codex-cli-bin"] ?? null;
  if (!declared || !running || running === declared) return null;
  return `Model discovery declares codex ${declared}; this runs ${running}`;
}

/** Slots shown for a Campus place: a house's backends, or the mansion's. */
export function slotsFor(info: HarnessInfo, slot: string): HarnessSlot[] {
  if (!info.slots) return [];
  return Object.values(info.slots).filter((s) => s.slot === slot).sort((a, b) => a.backend.localeCompare(b.backend));
}
