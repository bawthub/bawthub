/**
 * Unraid overview: aggregated read-only Unraid queries.
 * Split from docker-unraid.ts (TASK-1169); registered in its original order.
 */

import type { Hono } from "hono";
import { ConnectionUnavailable } from "../lib/connections";
import type { AppEnv } from "../lib/env";
import {
  DEFAULT_UNRAID_URL,
  resolveUnraidConfig,
  type UnraidConfig,
} from "../lib/unraidConfig";
import {
  runUnraidQuery,
  type UnraidQueryName,
} from "../lib/unraidGraphql";

// ═══════════════════════════════════════════════════════════════════════
// UNRAID OVERVIEW — aggregated queries
// ═══════════════════════════════════════════════════════════════════════

type HealthStatus = "healthy" | "degraded" | "critical" | "unknown";

interface OverviewHealthCheck {
  key: string;
  label: string;
  status: HealthStatus;
  value?: string;
  detail?: string;
}

interface OverviewDiskMetric {
  name: string;
  status: string | null;
  fsType: string | null;
  sizeBytes: number | null;
  usedBytes: number | null;
  freeBytes: number | null;
  tempC: number | null;
}

interface OverviewResponse {
  ok: boolean;
  fetchedAt: string;
  source: string;
  errors: string[];
  metrics: {
    os: {
      platform: string | null;
      distro: string | null;
      release: string | null;
      uptimeRaw: string | null;
      uptimeSeconds: number | null;
    };
    cpu: {
      manufacturer: string | null;
      brand: string | null;
      cores: number | null;
      threads: number | null;
    };
    memory: {
      totalBytes: number | null;
      usedBytes: number | null;
      freeBytes: number | null;
      usedPct: number | null;
    };
    storage: {
      arrayState: string | null;
      diskCount: number;
      healthyDiskCount: number;
      warningDiskCount: number;
      totalBytes: number | null;
      usedBytes: number | null;
      freeBytes: number | null;
      usedPct: number | null;
      disks: OverviewDiskMetric[];
    };
    containers: {
      total: number;
      running: number;
      paused: number;
      exited: number;
      unknown: number;
    };
    health: {
      status: HealthStatus;
      checks: OverviewHealthCheck[];
    };
  };
}

const INFO_QUERIES: UnraidQueryName[] = ["info", "infoFallback"];

const ARRAY_QUERIES: UnraidQueryName[] = ["array", "arrayStateOnly"];

const SHARE_QUERIES: UnraidQueryName[] = ["shares"];

const DOCKER_QUERIES: UnraidQueryName[] = ["docker"];

type GraphResult = {
  data: Record<string, unknown> | null;
  errors: string[];
};

function unwrapObject(
  value: unknown,
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return null;
  return value as Record<string, unknown>;
}

function parseString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized : null;
}

function parseNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value))
    return value;
  if (typeof value === "string") {
    const normalized = value.replace(/,/g, "").trim();
    if (!normalized) return null;
    if (/^-?\d+(\.\d+)?$/.test(normalized)) {
      const parsed = Number(normalized);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }
  return null;
}

function parseUptimeSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value))
    return value;
  if (typeof value === "string") {
    const normalized = value.trim();
    if (!normalized) return null;
    if (/^\d+(\.\d+)?$/.test(normalized)) {
      const parsed = Number(normalized);
      return Number.isFinite(parsed) ? parsed : null;
    }
    const ts = Date.parse(normalized);
    if (!isNaN(ts)) {
      const elapsed = Math.floor((Date.now() - ts) / 1000);
      return elapsed >= 0 ? elapsed : null;
    }
  }
  return null;
}

function statusFromChecks(
  checks: OverviewHealthCheck[],
): HealthStatus {
  if (!checks.length) return "unknown";
  if (checks.some((check) => check.status === "critical"))
    return "critical";
  if (checks.some((check) => check.status === "degraded"))
    return "degraded";
  if (checks.every((check) => check.status === "healthy"))
    return "healthy";
  return "unknown";
}

/**
 * Unraid reports disks with its ArrayDiskStatus names (DISK_OK, DISK_DSBL,
 * DISK_INVALID, DISK_NP_MISSING, ...). Only DISK_OK and an empty slot
 * (DISK_NP) are healthy; every other DISK_* status needs attention
 * (TASK-2211). Free-text statuses keep the older keyword rule.
 */
const HEALTHY_UNRAID_DISK_STATUSES = new Set(["DISK_OK", "DISK_NP"]);

function isDiskHealthy(status: string | null): boolean {
  if (!status) return true;
  const upper = status.trim().toUpperCase();
  if (upper.startsWith("DISK_")) return HEALTHY_UNRAID_DISK_STATUSES.has(upper);
  const normalized = upper.toLowerCase();
  return !(
    normalized.includes("disabled") ||
    normalized.includes("fail") ||
    normalized.includes("error")
  );
}

/** Every overview query failed: there is nothing to report as healthy. */
class UnraidUnavailable extends Error {
  constructor(readonly errors: string[]) {
    super(errors[0] || "Unraid API returned no data");
  }
}

async function executeGraphql(
  config: UnraidConfig,
  name: UnraidQueryName,
): Promise<GraphResult> {
  const { ok, status, payload } = await runUnraidQuery(config, name);

  if (!ok) {
    const message =
      payload?.errors?.[0]?.message ||
      `Unraid API returned ${status}`;
    throw new Error(message);
  }

  const errors = Array.isArray(payload?.errors)
    ? payload!.errors
        .map((item) => parseString(item?.message))
        .filter((item): item is string => Boolean(item))
    : [];

  const data = unwrapObject(payload?.data) || null;
  return { data, errors };
}

/**
 * Whether a response carries the root its query asked for. GraphQL can
 * answer HTTP 200 with `{data: {info: null}, errors: [...]}`; a present but
 * null root is not an answer (TASK-2211). Empty lists are valid answers.
 */
type RootCheck = (data: Record<string, unknown>) => boolean;

const HAS_INFO: RootCheck = (data) => unwrapObject(data.info) !== null;
const HAS_ARRAY: RootCheck = (data) => unwrapObject(data.array) !== null;
const HAS_SHARES: RootCheck = (data) => Array.isArray(data.shares);
const HAS_CONTAINERS: RootCheck = (data) =>
  Array.isArray(unwrapObject(data.docker)?.containers);

async function queryWithFallback(
  config: UnraidConfig,
  candidates: UnraidQueryName[],
  hasRoot: RootCheck,
): Promise<GraphResult> {
  const collectedErrors: string[] = [];
  let partialData: Record<string, unknown> | null = null;
  for (const query of candidates) {
    try {
      const raw = await executeGraphql(config, query);
      // Data without the expected root counts as no data.
      const result: GraphResult = {
        data: raw.data && hasRoot(raw.data) ? raw.data : null,
        errors: raw.errors,
      };
      if (!result.errors.length && result.data) return result;
      if (result.data && !partialData) partialData = result.data;
      if (!result.data && !raw.errors.length)
        collectedErrors.push(`${query} returned no usable data`);
      if (result.errors.length)
        collectedErrors.push(...result.errors);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unraid GraphQL query failed";
      collectedErrors.push(message);
    }
  }
  return { data: partialData, errors: collectedErrors };
}

export function registerUnraidOverviewRoutes(app: Hono<AppEnv>): void {

  app.get("/api/unraid/overview", async (c) => {
    const now = new Date().toISOString();
    let source = DEFAULT_UNRAID_URL;
    const errors: string[] = [];

    try {
      const config = await resolveUnraidConfig();
      source = config.url;
      const [infoResult, arrayResult, shareResult, dockerResult] =
        await Promise.all([
          queryWithFallback(config, INFO_QUERIES, HAS_INFO),
          queryWithFallback(config, ARRAY_QUERIES, HAS_ARRAY),
          queryWithFallback(config, SHARE_QUERIES, HAS_SHARES),
          queryWithFallback(config, DOCKER_QUERIES, HAS_CONTAINERS),
        ]);

      if (infoResult.errors.length) errors.push(...infoResult.errors);
      if (arrayResult.errors.length) errors.push(...arrayResult.errors);
      if (shareResult.errors.length) errors.push(...shareResult.errors);
      if (dockerResult.errors.length)
        errors.push(...dockerResult.errors);

      const results = [infoResult, arrayResult, shareResult, dockerResult];
      const answered = results.filter((result) => result.data).length;
      if (answered === 0) throw new UnraidUnavailable([...new Set(errors)]);

      const info = unwrapObject(infoResult.data?.info);
      const os = unwrapObject(info?.os);
      const cpu = unwrapObject(info?.cpu);
      const memory = unwrapObject(info?.memory);

      const uptimeRaw = parseString(os?.uptime);
      const uptimeSeconds = parseUptimeSeconds(os?.uptime);

      const memoryLayout = Array.isArray(memory?.layout)
        ? (memory.layout as unknown[])
        : [];
      let memoryTotal: number | null = null;
      if (memoryLayout.length > 0) {
        let sum = 0;
        for (const dimm of memoryLayout) {
          const d = unwrapObject(dimm);
          const size = parseNumber(d?.size);
          if (size !== null) sum += size;
        }
        memoryTotal = sum > 0 ? sum : null;
      }
      const memoryUsed: number | null = null;
      const memoryFree: number | null = null;
      const memoryUsedPct: number | null = null;

      const array = unwrapObject(arrayResult.data?.array);

      const diskCandidates = Array.isArray(array?.disks)
        ? (array.disks as unknown[])
        : [];

      const KIB = 1024;
      const disks: OverviewDiskMetric[] = diskCandidates
        .map((item): OverviewDiskMetric | null => {
          const disk = unwrapObject(item);
          if (!disk) return null;
          const name = parseString(disk.name);
          if (!name) return null;
          const sizeKiB = parseNumber(disk.size);
          return {
            name,
            status: parseString(disk.status),
            fsType: parseString(disk.type),
            sizeBytes: sizeKiB !== null ? sizeKiB * KIB : null,
            usedBytes: null,
            freeBytes: null,
            tempC: parseNumber(disk.temp),
          };
        })
        .filter(
          (item): item is OverviewDiskMetric => item !== null,
        );

      const warningDiskCount = disks.filter(
        (disk) => !isDiskHealthy(disk.status),
      ).length;
      const healthyDiskCount = Math.max(
        disks.length - warningDiskCount,
        0,
      );

      const dataDisks = diskCandidates
        .map((d) => unwrapObject(d))
        .filter(
          (d): d is Record<string, unknown> =>
            d !== null &&
            (parseString(d.type) === "DATA" ||
              parseString(d.type) === "Parity"),
        );
      const storageTotalBytes =
        dataDisks.reduce((sum, d) => {
          const s = parseNumber(d.size);
          return s !== null ? sum + s * KIB : sum;
        }, 0) || null;

      const shareItems = Array.isArray(shareResult.data?.shares)
        ? (shareResult.data.shares as unknown[])
        : [];
      let maxShareFreeKiB = 0;
      let matchingShareUsedKiB = 0;
      for (const s of shareItems) {
        const sh = unwrapObject(s);
        if (!sh) continue;
        const fKiB = parseNumber(sh.free);
        if (fKiB !== null && fKiB > maxShareFreeKiB) {
          maxShareFreeKiB = fKiB;
          matchingShareUsedKiB = parseNumber(sh.used) ?? 0;
        }
      }
      const poolTotalFromShares =
        maxShareFreeKiB + matchingShareUsedKiB;
      const storageFreeBytes =
        poolTotalFromShares > 0 ? maxShareFreeKiB * KIB : null;
      const storageUsedBytes =
        poolTotalFromShares > 0 ? matchingShareUsedKiB * KIB : null;
      const effectiveTotal =
        poolTotalFromShares > 0
          ? poolTotalFromShares * KIB
          : storageTotalBytes;

      const storageUsedPct =
        effectiveTotal &&
        storageUsedBytes !== null &&
        effectiveTotal > 0
          ? (storageUsedBytes / effectiveTotal) * 100
          : null;

      // Judge the original list: a missing or null list is unknown, while an
      // empty list is a real "0 containers" answer.
      const rawContainerList = unwrapObject(dockerResult.data?.docker)?.containers;
      const containerListKnown = Array.isArray(rawContainerList);
      const dockerContainers = containerListKnown ? rawContainerList : [];

      const containerStates = {
        total: 0,
        running: 0,
        paused: 0,
        exited: 0,
        unknown: 0,
      };

      if (Array.isArray(dockerContainers)) {
        for (const item of dockerContainers) {
          const container = unwrapObject(item);
          if (!container) continue;
          containerStates.total += 1;
          const state = (
            parseString(container.state) || ""
          ).toUpperCase();
          if (state === "RUNNING") containerStates.running += 1;
          else if (state === "PAUSED") containerStates.paused += 1;
          else if (
            state === "EXITED" ||
            state === "REMOVED" ||
            state === "STOPPED"
          )
            containerStates.exited += 1;
          else containerStates.unknown += 1;
        }
      }

      const checks: OverviewHealthCheck[] = [];
      checks.push(
        answered === results.length
          ? {
              key: "api",
              label: "Unraid API",
              status: "healthy",
              value: "reachable",
              detail: "GraphQL endpoint responded.",
            }
          : {
              key: "api",
              label: "Unraid API",
              status: "degraded",
              value: `${answered}/${results.length} queries answered`,
              detail: errors[0] || "Some Unraid queries returned no data.",
            },
      );

      const arrayState = parseString(array?.state);
      if (arrayState) {
        const normalized = arrayState.toLowerCase();
        const status: HealthStatus =
          normalized.includes("started") ||
          normalized.includes("valid")
            ? "healthy"
            : normalized.includes("stopped")
              ? "critical"
              : "degraded";
        checks.push({
          key: "array",
          label: "Array State",
          status,
          value: arrayState,
        });
      } else {
        checks.push({
          key: "array",
          label: "Array State",
          status: "unknown",
          value: "unknown",
        });
      }

      if (storageUsedPct !== null) {
        const status: HealthStatus =
          storageUsedPct >= 92
            ? "critical"
            : storageUsedPct >= 82
              ? "degraded"
              : "healthy";
        checks.push({
          key: "storage",
          label: "Array Usage",
          status,
          value: `${storageUsedPct.toFixed(1)}%`,
          detail:
            status === "critical"
              ? "Storage is nearly full."
              : status === "degraded"
                ? "Storage utilization is elevated."
                : "Storage headroom is healthy.",
        });
      } else {
        checks.push({
          key: "storage",
          label: "Array Usage",
          status: "unknown",
          value: "unknown",
        });
      }

      // No disk list (array query failed, or only its state-only fallback
      // answered) is unknown, not "0/0 healthy".
      checks.push(
        Array.isArray(array?.disks)
          ? {
              key: "disks",
              label: "Disk Health",
              status: warningDiskCount > 0 ? "degraded" : "healthy",
              value: `${healthyDiskCount}/${disks.length || 0} healthy`,
              detail:
                warningDiskCount > 0
                  ? `${warningDiskCount} disk(s) reported warnings.`
                  : "No disk warnings detected.",
            }
          : {
              key: "disks",
              label: "Disk Health",
              status: "unknown",
              value: "unknown",
              detail: "Unraid returned no disk list.",
            },
      );

      checks.push(
        containerListKnown
          ? {
              key: "containers",
              label: "Container Runtime",
              status: containerStates.exited > 0 ? "degraded" : "healthy",
              value: `${containerStates.running}/${containerStates.total} running`,
              detail:
                containerStates.exited > 0
                  ? `${containerStates.exited} container(s) are stopped.`
                  : "All discovered containers are running.",
            }
          : {
              key: "containers",
              label: "Container Runtime",
              status: "unknown",
              value: "unknown",
              detail: "Unraid returned no container list.",
            },
      );

      const response: OverviewResponse = {
        ok: true,
        fetchedAt: now,
        source,
        errors,
        metrics: {
          os: {
            platform: parseString(os?.platform),
            distro: parseString(os?.distro),
            release: parseString(os?.release),
            uptimeRaw,
            uptimeSeconds,
          },
          cpu: {
            manufacturer: parseString(cpu?.manufacturer),
            brand: parseString(cpu?.brand),
            cores: parseNumber(cpu?.cores),
            threads: parseNumber(cpu?.threads),
          },
          memory: {
            totalBytes: memoryTotal,
            usedBytes: memoryUsed,
            freeBytes: memoryFree,
            usedPct: memoryUsedPct,
          },
          storage: {
            arrayState,
            diskCount: disks.length,
            healthyDiskCount,
            warningDiskCount,
            totalBytes: effectiveTotal,
            usedBytes: storageUsedBytes,
            freeBytes: storageFreeBytes,
            usedPct: storageUsedPct,
            disks,
          },
          containers: containerStates,
          health: {
            status: statusFromChecks(checks),
            checks,
          },
        },
      };

      return c.json(response);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to load Unraid overview";
      const fallback: OverviewResponse = {
        ok: false,
        fetchedAt: now,
        source,
        errors:
          error instanceof UnraidUnavailable && error.errors.length
            ? error.errors
            : [message],
        metrics: {
          os: {
            platform: null,
            distro: null,
            release: null,
            uptimeRaw: null,
            uptimeSeconds: null,
          },
          cpu: {
            manufacturer: null,
            brand: null,
            cores: null,
            threads: null,
          },
          memory: {
            totalBytes: null,
            usedBytes: null,
            freeBytes: null,
            usedPct: null,
          },
          storage: {
            arrayState: null,
            diskCount: 0,
            healthyDiskCount: 0,
            warningDiskCount: 0,
            totalBytes: null,
            usedBytes: null,
            freeBytes: null,
            usedPct: null,
            disks: [],
          },
          containers: {
            total: 0,
            running: 0,
            paused: 0,
            exited: 0,
            unknown: 0,
          },
          health: {
            status: "unknown",
            checks: [
              {
                key: "api",
                label: "Unraid API",
                status: "critical",
                value: "offline",
                detail: message,
              },
            ],
          },
        },
      };
      return c.json(
        fallback,
        error instanceof ConnectionUnavailable ? 503 : 502,
      );
    }
  });
}
