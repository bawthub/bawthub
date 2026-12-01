/** Narrow read-only ops health client. Never forwards Docker API paths or commands. */
import type { HealthCheckChild, HealthStatus } from "@/lib/systemHealth";
import { SERVICE_ID_RE, worstStatus } from "@/lib/systemHealth";

const MAX_AGE_MS = 30_000;
const MAX_FUTURE_MS = 5_000;
const MAX_BODY_BYTES = 512 * 1024;
const STATES = new Set(["created", "running", "paused", "restarting", "removing", "exited", "dead"]);
const HEALTH = new Set(["healthy", "unhealthy", "starting"]);
const STATUSES = new Set(["ok", "degraded", "down"]);
// llm-bawt ops/health_state.py MAX_SERVICES, plus the container inventory bound.
const MAX_SERVICES = 256;
const MAX_INSTANCES = 2048;
const CONTAINER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export type OpsContainerState = {
  State: string;
  Status: string;
  Health: string | null;
  StartedAt: string | null;
};
export type OpsReadiness = { status: HealthStatus; reason: string | null; children: HealthCheckChild[] };
type Inventory = { checkedAt: string; containers: Map<string, OpsContainerState> };
export type OpsServiceInstance = {
  instanceId: string;
  name: string;
  state: string;
  health: string | null;
  startedAt: string | null;
  restartCount: number | null;
};
export type OpsServiceCapability = { operation: string; action: string; args: Record<string, string> };
export type OpsServiceEntry = {
  id: string;
  project: string;
  service: string;
  instances: OpsServiceInstance[];
  /** null = catalog unavailable; [] = fresh catalog, no action for this service. */
  capabilities: OpsServiceCapability[] | null;
};
export type OpsServiceDetails = {
  inventoryObservedAt: string;
  catalogObservedAt: string;
  catalogFresh: boolean;
  services: OpsServiceEntry[];
};
/** The observed half of `/v1/health/services`: every Compose service the inventory saw. */
type ServiceInventory = OpsServiceDetails & { servicesById: Map<string, OpsServiceInstance[]> };
const OPERATION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARG_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SELECTOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
// Only actions with a known, catalogued executor meaning are offered as controls.
const SERVICE_ACTIONS = new Set([
  "restart", "start", "stop", "deploy_image", "rollback_image",
  "reconcile_app_config", "reconcile_dev_config", "reconcile_frontend_config",
  "reconcile_frontend_routing", "reconcile_tagged_config",
]);

function safeCapability(value: unknown): OpsServiceCapability | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.operation !== "string" || !OPERATION_RE.test(row.operation)
    || typeof row.action !== "string" || !SERVICE_ACTIONS.has(row.action)
    || !row.args || typeof row.args !== "object" || Array.isArray(row.args)) return null;
  const pairs = Object.entries(row.args);
  if (pairs.length > 1 || pairs.some(([key, val]) => !ARG_RE.test(key)
    || ["__proto__", "constructor", "prototype"].includes(key)
    || typeof val !== "string" || !SELECTOR_RE.test(val))) return null;
  return { operation: row.operation, action: row.action, args: Object.fromEntries(pairs) };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("malformed ops health response");
  return value as Record<string, unknown>;
}
function text(value: unknown, limit = 1000): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit;
}
function nullableText(value: unknown): value is string | null {
  return value === null || text(value);
}
function status(value: unknown): value is HealthStatus {
  return typeof value === "string" && STATUSES.has(value);
}
function fresh(value: unknown, now: number): asserts value is string {
  const age = typeof value === "string" ? now - Date.parse(value) : NaN;
  if (!Number.isFinite(age)) throw new Error("ops health observation timestamp is invalid");
  if (age > MAX_AGE_MS) throw new Error("ops health observation is stale");
  if (age < -MAX_FUTURE_MS) throw new Error("ops health observation timestamp is in the future");
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("empty ops health response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw new Error("ops health response exceeds size limit");
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      throw new Error("malformed ops health JSON");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** One instance per aggregate: a single inventory request shared by all container rows. */
export class OpsHealthClient {
  private inventory: Promise<Inventory> | undefined;
  private serviceInventory: Promise<ServiceInventory> | undefined;
  private readonly baseUrl: string;
  constructor(
    baseUrl = process.env.BAWTHUB_OPS_HEALTH_URL || "http://ops-reconciler:8650",
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  /** Long-poll the ops health version (TASK-2105): resolves when it differs
   * from `seen` (0 reads it at once) or after the ops-side hold (~25s). */
  async waitForChange(seen: number, signal?: AbortSignal): Promise<number> {
    const timeout = AbortSignal.timeout(35_000);
    const response = await this.fetcher(`${this.baseUrl}/v1/health/changes/${Math.max(0, Math.trunc(seen))}`, {
      cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status !== 200) throw new Error(`ops health changes returned HTTP ${response.status}`);
    const body = record(await boundedJson(response));
    if (body.schemaVersion !== 1 || typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 0) {
      throw new Error("malformed ops health change");
    }
    return body.version;
  }

  private async request(path: "/health/ready" | "/v1/health/containers" | "/v1/health/services") {
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (response.status !== 200 && response.status !== 503) {
      throw new Error(`ops health endpoint returned HTTP ${response.status}`);
    }
    return { httpStatus: response.status, body: record(await boundedJson(response)) };
  }

  private async loadInventory(): Promise<Inventory> {
    const { httpStatus, body } = await this.request("/v1/health/containers");
    fresh(body.checkedAt, this.now());
    if (body.schemaVersion !== 1 || !["ok", "down"].includes(String(body.status)) || !nullableText(body.reason)) {
      throw new Error("malformed ops container observation");
    }
    if (httpStatus !== 200 || body.status !== "ok") {
      throw new Error(text(body.reason) ? body.reason : "ops Docker collector unavailable");
    }
    if (!Array.isArray(body.containers) || body.containers.length > 2048) throw new Error("malformed ops container inventory");
    const containers = new Map<string, OpsContainerState>();
    for (const value of body.containers) {
      const row = record(value);
      if (!text(row.name, 255) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(row.name)
        || !text(row.state) || !STATES.has(row.state)
        || !(row.health === null || (typeof row.health === "string" && HEALTH.has(row.health)))
        || !(row.startedAt === null || (text(row.startedAt) && Number.isFinite(Date.parse(row.startedAt))))
        || containers.has(row.name)) throw new Error("malformed ops container observation");
      containers.set(row.name, { State: row.state, Status: "", Health: row.health, StartedAt: row.startedAt });
    }
    return { checkedAt: body.checkedAt, containers };
  }

  private async snapshot(): Promise<Inventory> {
    this.inventory ??= this.loadInventory();
    const inventory = await this.inventory;
    fresh(inventory.checkedAt, this.now());
    return inventory;
  }

  async container(name: string): Promise<OpsContainerState | null> {
    return (await this.snapshot()).containers.get(name) ?? null;
  }

  /**
   * TASK-1169 S2b. 200, or a 503 whose body is valid schemaVersion 1: a stale
   * catalog alone still leaves the inventory half usable. Instances are trusted
   * only when `inventoryFresh` is true and `inventoryObservedAt` is fresh; any
   * other status, a malformed body or a stale inventory is unavailable.
   */
  private async loadServices(): Promise<ServiceInventory> {
    const { httpStatus, body } = await this.request("/v1/health/services");
    if (body.schemaVersion !== 1 || typeof body.fresh !== "boolean" || typeof body.inventoryFresh !== "boolean"
      || typeof body.catalogFresh !== "boolean" || !nullableText(body.reason)
      || body.fresh !== (body.inventoryFresh && body.catalogFresh) || (httpStatus === 200) !== body.fresh) {
      throw new Error("malformed ops service observation");
    }
    if (!body.inventoryFresh) throw new Error(text(body.reason) ? body.reason : "ops service inventory unavailable");
    fresh(body.inventoryObservedAt, this.now());
    if (body.catalogFresh) fresh(body.catalogObservedAt, this.now());
    else if (typeof body.catalogObservedAt !== "string" || !Number.isFinite(Date.parse(body.catalogObservedAt))) {
      throw new Error("malformed ops catalog timestamp");
    }
    if (!Array.isArray(body.services) || body.services.length > MAX_SERVICES) throw new Error("malformed ops service inventory");
    const servicesById = new Map<string, OpsServiceInstance[]>();
    const services: OpsServiceEntry[] = [];
    const instanceIds = new Set<string>();
    let capabilityCount = 0;
    for (const value of body.services) {
      const entry = record(value);
      if (!text(entry.id, 127) || !SERVICE_ID_RE.test(entry.id) || !text(entry.project, 63) || !text(entry.service, 63)
        || entry.id !== `${entry.project}.${entry.service}`
        || servicesById.has(entry.id) || !Array.isArray(entry.instances)
        || (body.catalogFresh ? !Array.isArray(entry.capabilities) : entry.capabilities !== null)) {
        throw new Error("malformed ops service observation");
      }
      const instances = entry.instances.map((item): OpsServiceInstance => {
        const row = record(item);
        if (!text(row.instanceId, 64) || !/^[0-9a-f]{16}$/.test(row.instanceId) || instanceIds.has(row.instanceId)
          || !text(row.name, 255) || !CONTAINER_NAME_RE.test(row.name)
          || !text(row.state) || !STATES.has(row.state)
          || !(row.health === null || (typeof row.health === "string" && HEALTH.has(row.health)))
          || !(row.startedAt === null || (text(row.startedAt) && Number.isFinite(Date.parse(row.startedAt))))
          || !(row.restartCount === null || (Number.isInteger(row.restartCount) && (row.restartCount as number) >= 0))) {
          throw new Error("malformed ops service instance");
        }
        instanceIds.add(row.instanceId);
        return { instanceId: row.instanceId, name: row.name, state: row.state, health: row.health,
          startedAt: row.startedAt, restartCount: row.restartCount as number | null };
      });
      if (instanceIds.size > MAX_INSTANCES) throw new Error("malformed ops service inventory");
      const rawCapabilities = body.catalogFresh ? entry.capabilities as unknown[] : [];
      capabilityCount += rawCapabilities.length;
      if (capabilityCount > 512) throw new Error("malformed ops service capabilities");
      const capabilities = body.catalogFresh ? rawCapabilities.map(safeCapability).filter((cap): cap is OpsServiceCapability => cap !== null) : null;
      servicesById.set(entry.id, instances);
      services.push({ id: entry.id, project: entry.project, service: entry.service, instances, capabilities });
    }
    return { inventoryObservedAt: body.inventoryObservedAt, catalogObservedAt: body.catalogObservedAt,
      catalogFresh: body.catalogFresh, services, servicesById };
  }

  private async serviceSnapshot(): Promise<ServiceInventory> {
    this.serviceInventory ??= this.loadServices();
    const inventory = await this.serviceInventory;
    fresh(inventory.inventoryObservedAt, this.now());
    if (inventory.catalogFresh) fresh(inventory.catalogObservedAt, this.now());
    return inventory;
  }

  /** Instances of one Compose service; `null` when a fresh inventory did not observe it. Throws when unavailable. */
  async service(id: string): Promise<OpsServiceInstance[] | null> {
    return (await this.serviceSnapshot()).servicesById.get(id) ?? null;
  }

  /** Every observed service (fresh inventory only); throws when unavailable. */
  async services(): Promise<ReadonlyMap<string, OpsServiceInstance[]>> {
    return (await this.serviceSnapshot()).servicesById;
  }

  /** Detailed observations for the first-party service console; no Docker adapter calls. */
  async servicesDetailed(): Promise<OpsServiceDetails> {
    const snapshot = await this.serviceSnapshot();
    return { inventoryObservedAt: snapshot.inventoryObservedAt,
      catalogObservedAt: snapshot.catalogObservedAt, catalogFresh: snapshot.catalogFresh, services: snapshot.services };
  }

  /** Monitor the read paths the enabled checks use, not just the remote readiness claim. */
  async health(paths: { containers?: boolean; services?: boolean } = { containers: true }): Promise<OpsReadiness> {
    const [ready, inventory, services] = await Promise.allSettled([
      this.readiness(),
      paths.containers ? this.snapshot() : Promise.resolve(null),
      paths.services ? this.serviceSnapshot() : Promise.resolve(null),
    ]);
    const children: HealthCheckChild[] = ready.status === "fulfilled" ? [...ready.value.children] : [{
      name: "ops.readiness", status: "down", reason: ready.reason instanceof Error ? ready.reason.message : "readiness unavailable",
    }];
    if (inventory.status === "rejected") children.push({
      name: "ops.observations", status: "down", reason: inventory.reason instanceof Error ? inventory.reason.message : "observations unavailable",
    });
    if (services.status === "rejected") children.push({
      name: "ops.services", status: "down", reason: services.reason instanceof Error ? services.reason.message : "service observations unavailable",
    });
    const status = worstStatus([ready.status === "fulfilled" ? ready.value.status : "down", ...children.map((c) => c.status)]);
    return { status, children, reason: status === "ok" ? null : children.filter((c) => c.status !== "ok").map((c) => c.name).join(", ") || "ops not ready" };
  }

  async readiness(): Promise<OpsReadiness> {
    const { httpStatus, body } = await this.request("/health/ready");
    fresh(body.checkedAt, this.now());
    if (!status(body.status) || !Array.isArray(body.checks) || !body.checks.length || body.checks.length > 64) {
      throw new Error("malformed ops readiness response");
    }
    const children = body.checks.map((value): HealthCheckChild => {
      const row = record(value);
      if (!text(row.name, 128) || !status(row.status) || !nullableText(row.reason)) throw new Error("malformed ops readiness check");
      return { name: row.name, status: row.status, reason: row.reason };
    });
    // A valid degraded readiness response uses 503 too. Only contradictory
    // HTTP503 + entirely healthy content is forced down.
    const reported = worstStatus([body.status, ...children.map((c) => c.status)]);
    const verdict = httpStatus === 503 && reported === "ok" ? "down" : reported;
    return {
      status: verdict,
      reason: verdict === "ok" ? null : children.filter((c) => c.status !== "ok").map((c) => c.name).join(", ") || "ops not ready",
      children,
    };
  }
}
