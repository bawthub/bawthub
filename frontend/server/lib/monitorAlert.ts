/**
 * TASK-2458: `alert` monitors follow a Grafana alert already delivered to the
 * bell (TASK-2066), so an outage Grafana detects opens a monitor episode and
 * wakes a bot without a second probe or new storage.
 *
 * Arrival order is not lifecycle order: an old resolve can arrive after a
 * newer firing. Each alert instance is identified by fingerprint + startsAt.
 * An instance with a resolve on record is resolved however late its firing
 * repeats arrive. Per fingerprint the instance with the newest startsAt is
 * current, and the monitor is down while any current instance fires.
 */
import { prisma } from "./prisma";
import { ALERT_BOT_ID } from "./grafanaAlerts";
import type { HealthCheckConfig } from "@/lib/systemHealth";

type Verdict = { status: "ok" | "down"; reason: string | null };

export type AlertRecord = {
  status: unknown; alertname: unknown; fingerprint: unknown; startsAt: unknown; title?: string | null; body?: string | null;
};

const LOOKBACK = 500;

/** Pure verdict from the bell's alert rows for one alertname. */
export function evaluateAlert(records: AlertRecord[], alertname: string, fingerprints?: string[]): Verdict {
  const instances = new Map<string, { fingerprint: string; startsMs: number; resolved: boolean; summary: string | null }>();
  for (const r of records) {
    if (r.alertname !== alertname || typeof r.fingerprint !== "string" || typeof r.startsAt !== "string") continue;
    if (fingerprints?.length && !fingerprints.includes(r.fingerprint)) continue;
    if (r.status !== "firing" && r.status !== "resolved") continue;
    const startsMs = Date.parse(r.startsAt);
    if (!Number.isFinite(startsMs)) continue;
    const key = `${r.fingerprint}\u0000${startsMs}`;
    const prev = instances.get(key);
    const resolved = (prev?.resolved ?? false) || r.status === "resolved";
    instances.set(key, { fingerprint: r.fingerprint, startsMs, resolved, summary: prev?.summary ?? r.body ?? r.title ?? null });
  }
  const current = new Map<string, { startsMs: number; resolved: boolean; summary: string | null }>();
  for (const inst of instances.values()) {
    const cur = current.get(inst.fingerprint);
    if (!cur || inst.startsMs > cur.startsMs) current.set(inst.fingerprint, inst);
  }
  const firing = [...current.values()].filter((i) => !i.resolved).sort((a, b) => a.startsMs - b.startsMs);
  if (firing.length === 0) return { status: "ok", reason: null };
  const since = new Date(firing[0].startsMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  const what = firing[0].summary ? `: ${firing[0].summary.slice(0, 300)}` : "";
  return { status: "down", reason: `Grafana alert ${alertname} firing since ${since}${what}` };
}

export async function observeAlert(alertname: string, config: HealthCheckConfig): Promise<Verdict> {
  if (!config.alert) return { status: "down", reason: "no alert user configured" };
  const rows = await prisma.botReplyNotification.findMany({
    where: { entityId: config.alert.user, botId: ALERT_BOT_ID, kind: "alert", metadata: { path: ["alertname"], equals: alertname } },
    orderBy: { createdAt: "desc" },
    take: LOOKBACK,
    select: { metadata: true, title: true, body: true },
  });
  return evaluateAlert(rows.map((row) => {
    const m = (row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata : {}) as Record<string, unknown>;
    return { status: m.status, alertname: m.alertname, fingerprint: m.fingerprint, startsAt: m.startsAt, title: row.title, body: row.body };
  }), alertname, config.alert.fingerprints);
}
