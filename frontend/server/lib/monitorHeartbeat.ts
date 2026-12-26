/**
 * TASK-1712 slice 2: heartbeat (dead-man's switch) checks.
 *
 * An outside job pings POST /api/hooks/monitors/:id/ping after each real
 * success. The row goes down once no ping arrived for period + grace. Only a
 * SHA-256 of the token is stored; it is shown once, on rotate.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "./prisma";
import { formatDurationWords, formatOverdueWords } from "@/lib/dates";
import type { HealthCheckConfig } from "@/lib/systemHealth";

type Verdict = { status: "ok" | "down"; reason: string | null; lastActivityAt?: string | null };

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest();

export function hashHeartbeatToken(token: string): string {
  return sha256(token).toString("hex");
}

export function heartbeatTokenMatches(presented: string | null | undefined, storedHash: string): boolean {
  if (!presented || !/^[0-9a-f]{64}$/.test(storedHash)) return false;
  return timingSafeEqual(sha256(presented), Buffer.from(storedHash, "hex"));
}

export function graceSeconds(config: HealthCheckConfig["heartbeat"]): number {
  if (!config) return 0;
  return config.graceSeconds ?? Math.max(60, Math.round(config.periodSeconds * 0.1));
}

/** Pure verdict from the last ping (or, never pinged, when the token was set). */
export function evaluateHeartbeat(
  row: { tokenSetAt: Date; lastPingAt: Date | null } | null,
  config: HealthCheckConfig,
  nowMs = Date.now(),
): Verdict {
  if (!config.heartbeat) return { status: "down", reason: "no heartbeat period configured" };
  if (!row) return { status: "down", reason: "no ping token yet; rotate one and give it to the sender" };
  const allowed = config.heartbeat.periodSeconds + graceSeconds(config.heartbeat);
  const from = row.lastPingAt ?? row.tokenSetAt;
  const age = Math.max(0, Math.round((nowMs - from.getTime()) / 1000));
  if (age <= allowed) return { status: "ok", reason: null };
  const late = formatOverdueWords(age, config.heartbeat.periodSeconds);
  const period = formatDurationWords(config.heartbeat.periodSeconds);
  return {
    status: "down",
    reason: row.lastPingAt
      ? `no ping for ${late} (expected every ${period})`
      : `never pinged (token set ${late} ago, expected every ${period})`,
  };
}

export async function observeHeartbeat(checkId: string, config: HealthCheckConfig, nowMs = Date.now()): Promise<Verdict> {
  if (!checkId) return { status: "down", reason: "heartbeat check has no stored row" };
  const row = await prisma.monitorHeartbeat.findUnique({ where: { checkId } });
  return { ...evaluateHeartbeat(row, config, nowMs), lastActivityAt: row?.lastPingAt?.toISOString() ?? null };
}

/** New token for a heartbeat check; returns it once. Null if not a heartbeat row. */
export async function rotateHeartbeatToken(checkId: string): Promise<string | null> {
  const check = await prisma.healthCheck.findUnique({ where: { id: checkId }, select: { kind: true } });
  if (!check || check.kind !== "heartbeat") return null;
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashHeartbeatToken(token);
  const now = new Date();
  await prisma.monitorHeartbeat.upsert({
    where: { checkId },
    // A new token restarts the "never pinged" clock but keeps the last ping.
    create: { checkId, tokenHash, tokenSetAt: now },
    update: { tokenHash, tokenSetAt: now },
  });
  return token;
}

/** Record a ping. Unknown, disabled and non-heartbeat checks all read "unknown". */
export async function recordPing(checkId: string, token: string | null): Promise<"ok" | "unknown" | "denied"> {
  const row = await prisma.monitorHeartbeat.findUnique({
    where: { checkId },
    select: { tokenHash: true, check: { select: { kind: true, enabled: true } } },
  });
  if (!row || row.check.kind !== "heartbeat" || !row.check.enabled) return "unknown";
  if (!heartbeatTokenMatches(token, row.tokenHash)) return "denied";
  await prisma.monitorHeartbeat.update({ where: { checkId }, data: { lastPingAt: new Date() } });
  return "ok";
}
