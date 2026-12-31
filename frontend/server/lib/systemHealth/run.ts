/** One run of every enabled check, combined into the verdict GET /api/system/health serves. */
import { OpsHealthClient } from "../opsHealth";
import { sweepFeedbackNotices } from "../feedbackNotice";
import { sendMonitorPushes } from "../monitorPush";
import { sendMonitorWakes } from "../monitorWakes";
import { openEpisodes, monitorSince, monitorsRecentlyWritten, monitorsWriterEnabled, noteProbed, probeDue, recordMonitorRun } from "../monitors";
import { monitorSilenced, type HealthCheckDefinition, type HealthCheckResult, type HealthStatus, type SystemHealthPayload } from "@/lib/systemHealth";
import { DEFAULT_HEALTH_CHECKS, defaultHealthChecks, defaultDefinitions } from "./defaults";
import { listHealthChecks } from "./checks";
import { BACKUP_CHECK, evaluateBackup, readBackupStatus } from "./backup";
import { type Verdict, aggregateStatus, partOfService, applySleepReports } from "./evaluate";
import { fetchProviderHealth, type ProviderReport, runOne, pingDatabase } from "./probe";

/**
 * slug → when it entered its current status. Process-local, so a status this
 * process first saw (at startup, or a new check) may be older than that:
 * `atLeast` marks `since` as a lower bound rather than when it began.
 */
const statusSince = new Map<string, { status: HealthStatus; since: string; atLeast: boolean }>();

export function trackSince(slug: string, status: HealthStatus, now: string): { since: string; sinceAtLeast: boolean } {
  const prev = statusSince.get(slug);
  if (prev && prev.status === status) return { since: prev.since, sinceAtLeast: prev.atLeast };
  const atLeast = !prev;
  statusSince.set(slug, { status, since: now, atLeast });
  return { since: now, sinceAtLeast: atLeast };
}

async function timed(check: Pick<HealthCheckResult, "id" | "slug" | "name" | "group" | "kind" | "critical">, run: () => Promise<Verdict>): Promise<HealthCheckResult & Pick<Verdict, "unobserved">> {
  const started = performance.now();
  let verdict: Verdict;
  try {
    verdict = await run();
  } catch (error) {
    verdict = { status: "down", reason: error instanceof Error ? error.message : String(error) };
  }
  return {
    ...check,
    ...verdict,
    latencyMs: Math.round(performance.now() - started),
    // Set by withSince once every verdict, sleep reports included, is final.
    since: null,
  };
}

function withSince(result: HealthCheckResult, now: string): HealthCheckResult {
  return { ...result, ...trackSince(result.slug, result.status, now) };
}

const DB_CHECK = { id: null, slug: "bawthub.database", name: "BawtHub database", group: "BawtHub", kind: "builtin" as const, critical: true };

/**
 * TASK-1697: drop checks whose `config.requiresService` isn't deployed here.
 * Only observed instances keep a check; an unobserved service or an ops
 * outage skips it (the ops.health built-in already reports the outage), so a
 * tenant without the dev frontend never alarms on it.
 */
/** A row's own requiresService wins. A row seeded before the gate existed
 * (config without it) inherits the default's, but only while its kind and
 * target are still the default's; an operator-edited row is left alone. */
function requiredService(check: HealthCheckDefinition): string | undefined {
  if (check.config.requiresService) return check.config.requiresService;
  // TASK-2141: a tenant may still hold a host-shipped row adoption left alone
  // (e.g. the pre-gate dev-API shape), so the host set's gate applies too.
  for (const seeds of [defaultHealthChecks(), DEFAULT_HEALTH_CHECKS]) {
    const seed = seeds.find((s) => s.slug === check.slug);
    if (seed && seed.kind === check.kind && seed.target === check.target && seed.config?.requiresService) {
      return seed.config.requiresService;
    }
  }
  return undefined;
}

export async function dropUndeployed(
  definitions: HealthCheckDefinition[],
  ops: Pick<OpsHealthClient, "service">,
): Promise<HealthCheckDefinition[]> {
  const kept = await Promise.all(definitions.map(async (check) => {
    const required = requiredService(check);
    if (!required) return true;
    try {
      return ((await ops.service(required)) ?? []).length > 0;
    } catch {
      return false;
    }
  }));
  return definitions.filter((_, i) => kept[i]);
}

/** Last result per slug, reused for rows whose interval isn't due yet or that a run couldn't observe. */
const lastResults = new Map<string, { signature: string; result: HealthCheckResult }>();

/** Everything a reused result depends on. */
export function definitionSignature(check: HealthCheckDefinition): string {
  return JSON.stringify([check.id, check.kind, check.target, check.name, check.group, check.critical, check.config]);
}

/** One wake sweep at a time; it runs beside the health run, never blocking it. */
let wakeSweep: Promise<void> | null = null;
function startWakeSweep(definitions: HealthCheckDefinition[]): void {
  if (wakeSweep) return;
  wakeSweep = sendMonitorWakes(definitions)
    .catch((error: unknown) => console.warn("[monitors] wake sweep failed:", error instanceof Error ? error.message : error))
    .then(() => sweepFeedbackNotices())
    .catch((error: unknown) => console.warn("[feedback] notice sweep failed:", error instanceof Error ? error.message : error))
    .finally(() => { wakeSweep = null; });
}

/** Apart from the wakes, so an llm-bawt that can't take one never holds back a phone notification. */
let pushSweep: Promise<void> | null = null;
function startPushSweep(checks: HealthCheckResult[]): void {
  if (pushSweep) return;
  pushSweep = sendMonitorPushes(checks)
    .catch((error: unknown) => console.warn("[monitors] push sweep failed:", error instanceof Error ? error.message : error))
    .finally(() => { pushSweep = null; });
}

/** Test seam. */
export function resetIntervalResults(): void {
  lastResults.clear();
}

/**
 * TASK-1712: write the damped state for freshly probed checks (the monitor
 * writer only), then show the persisted `since` and the open episode instead
 * of this process's guess. TASK-3921: a server that doesn't write reads them
 * too. Both servers' verdicts reach the same windows, and the bell keys a
 * dismissal by the episode, so they must name one outage the same way. A
 * failure leaves the page on the process-local values.
 */
async function withMonitorState(
  checks: HealthCheckResult[], definitions: HealthCheckDefinition[], probed: Set<string>, now: string,
): Promise<HealthCheckResult[]> {
  try {
    if (monitorsWriterEnabled()) {
      const configs = new Map(definitions.map((d) => [d.slug, d.config]));
      const fresh = checks.filter((c) => c.kind === "builtin" || probed.has(c.slug));
      await recordMonitorRun(fresh.map((c) => ({ slug: c.slug, status: c.status, reason: c.reason, config: configs.get(c.slug) ?? {} })), new Date(now));
      startWakeSweep(definitions);
      startPushSweep(checks);
    } else if (!(await monitorsRecentlyWritten(new Date(now)))) {
      // Nobody keeps the state current, so an episode left open means nothing.
      return checks;
    }
    const phases = await monitorSince(checks.map((c) => c.slug));
    const open = await openEpisodes(checks.map((c) => c.slug));
    return checks.map((c) => {
      // The bell keys an outage by its episode, so a dismissal sticks to it.
      const withEpisode = open.has(c.slug) && c.status !== "ok"
        ? { ...c, episode: open.get(c.slug), ...(c.since ? { failingSince: c.since } : {}) } : c;
      // The damped phase's start applies only while the raw status agrees
      // with it; a first failure (or recovery) keeps its own fresh `since`.
      const phase = phases.get(c.slug);
      if (!phase || phase.state !== (c.status === "ok" ? "up" : "down")) return withEpisode;
      return { ...withEpisode, since: phase.since.toISOString(), sinceAtLeast: false };
    });
  } catch (error) {
    console.warn("[systemHealth] monitor state skipped:", error instanceof Error ? error.message : error);
    return checks;
  }
}

/** `probe` names one check to run now even if its intervalSeconds isn't due (an explicit test). */
export async function runSystemHealth({ probe }: { probe?: string } = {}): Promise<SystemHealthPayload> {
  const now = new Date().toISOString();
  // Built-in: the check list itself lives in this DB, so it can't be a row.
  const db = await timed(DB_CHECK, async () => {
    await pingDatabase();
    return { status: "ok", reason: null };
  });
  // DB down → run the seed defaults so container rows still report.
  const ops = new OpsHealthClient();
  let definitions: HealthCheckDefinition[];
  try {
    definitions = db.status === "ok" ? (await listHealthChecks(ops)).filter((c) => c.enabled) : defaultDefinitions();
  } catch {
    definitions = defaultDefinitions();
  }
  definitions = await dropUndeployed(definitions, ops);
  // At most one provider-health call per run, shared by every provider row,
  // and none when no provider row is enabled.
  let providerFetch: Promise<ProviderReport> | null = null;
  const providers = () => (providerFetch ??= fetchProviderHealth());
  // Collector readiness is a built-in dependency of enabled service/Docker
  // checks, not sixteen invented outages when the observation path is down.
  const paths = {
    services: definitions.some((check) => check.kind === "service"),
    containers: definitions.some((check) => check.kind === "docker"),
  };
  const opsChecks = paths.services || paths.containers
    ? [timed({ id: null, slug: "ops.health", name: "Ops health service", group: "Core", kind: "builtin", critical: true },
      () => ops.health(paths))] : [];
  const backup = await readBackupStatus();
  const backupChecks = backup ? [timed(BACKUP_CHECK, async () => evaluateBackup(backup))] : [];
  // TASK-1712: a row with intervalSeconds reuses its last result until due.
  const nowMs = Date.parse(now);
  const probed = new Set<string>();
  const signatures = new Map(definitions.map((check) => [check.slug, definitionSignature(check)]));
  const results: HealthCheckResult[] = await Promise.all([...opsChecks, ...backupChecks, ...definitions.map(async (check) => {
    // Reuse only the result of this exact definition: an edit, or a row
    // recreated under the same slug, probes again at once.
    const previous = lastResults.get(check.slug);
    const held = previous && previous.signature === signatures.get(check.slug) ? previous.result : null;
    if (held && check.slug !== probe && !probeDue(check.slug, check.config, nowMs)) return held;
    noteProbed(check.slug, nowMs);
    const { unobserved, ...result } = await timed({ id: check.id || null, slug: check.slug, name: check.name, group: check.group, kind: check.kind, critical: check.critical },
      () => runOne(check, ops, providers));
    // Nothing learned: keep showing the last result and record nothing, so a
    // restart neither ends an open outage nor starts one.
    if (unobserved) return held ?? result;
    probed.add(check.slug);
    return result;
  })]);
  for (const result of results) {
    const signature = signatures.get(result.slug);
    if (signature) lastResults.set(result.slug, { signature, result });
  }
  const services = definitions.filter((d) => d.kind === "service");
  const parents = new Map(definitions.map((d) => [d.slug, partOfService(d, services)]));
  let checks = [db, ...applySleepReports(results, definitions)]
    .map((check) => withSince(parents.get(check.slug) ? { ...check, partOf: parents.get(check.slug) } : check, now));
  // Read from the clock each run, not kept with a reused result: a mute ends by itself.
  const muted = new Set(definitions.filter((d) => monitorSilenced(d.config, new Date(now))).map((d) => d.slug));
  checks = checks.map((check) => (muted.has(check.slug) ? { ...check, muted: true } : check));
  checks = await withMonitorState(checks, definitions, probed, now);
  const summary: Record<HealthStatus, number> = { ok: 0, degraded: 0, down: 0 };
  for (const c of checks) summary[c.status] += 1;
  return { status: aggregateStatus(checks), checkedAt: now, summary, checks };
}
