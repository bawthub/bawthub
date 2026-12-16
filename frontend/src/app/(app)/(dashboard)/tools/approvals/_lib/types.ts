/**
 * TASK-859 — shared shapes for the unified governance admin.
 *
 * The catalog owns operations and their approval settings; policy rules cover
 * shell tools. Their types live together with the shared approval audit trail.
 */

import { RequestError } from "@/lib/requestError";

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export type Operation = {
  id: string;
  slug: string;
  title: string | null;
  description: string | null;
  enabled: boolean;
  executor_kind: string | null;
  target_host: string | null;
  run_as_user: string | null;
  working_directory: string | null;
  command_script: string | null;
  args_schema_json: string | null;
  args_defaults_json: string | null;
  timeout_seconds: number;
  start_delay_seconds: number;
  max_output_bytes: number;
  max_concurrent: number | null;
  risk_level: string | null;
  category: string | null;
  /** Absent on older servers; only explicit false skips invocation approval. */
  approval_required?: boolean;
  approval_prompt_prefix: string | null;
  version: number;
  script_hash: string | null;
  created_at: string | null;
  updated_at: string | null;
  soft_deleted_at: string | null;
  /** TASK-1233: hold the scope's agent turns until they drain, then run. */
  quiesce_enabled: boolean;
  quiesce_timeout_seconds: number;
  /** JSON object (see llm-bawt ops/quiesce_settings.py); null = every agent bot. */
  quiesce_scope_json: string | null;
  /** TASK-1183: a bell entry when each job starts and finishes. Off by default. */
  notify_bell?: boolean;
};

/**
 * Fields the PATCH/POST body may carry — llm-bawt's ``OperationUpsert``
 * (routes/ops.py) forbids anything else, so read-only row fields such as
 * ``created_by`` must never be echoed back.
 */
export const OPERATION_WRITABLE = [
  "slug", "title", "description", "enabled", "executor_kind", "target_host", "run_as_user",
  "working_directory", "command_script", "args_schema_json", "args_defaults_json",
  "timeout_seconds", "start_delay_seconds", "max_output_bytes", "max_concurrent", "risk_level",
  "category", "approval_required", "approval_prompt_prefix", "quiesce_enabled", "quiesce_timeout_seconds",
  "quiesce_scope_json", "notify_bell",
] as const satisfies readonly (keyof Operation)[];

/**
 * The writable fields of ``draft`` that differ from ``original`` (every
 * writable field present on a new row). A PATCH carries only real edits, so
 * the revision row records what the operator changed and nothing else.
 */
export function operationBody(draft: Partial<Operation>, original?: Partial<Operation> | null): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of OPERATION_WRITABLE) {
    if (!(key in draft)) continue;
    if (original && original[key] === draft[key]) continue;
    body[key] = draft[key];
  }
  if (original) delete body.slug;
  return body;
}

/** One turn enrolled in a quiesce job's current gate (ops/quiesce_status.py). */
export type QuiesceMember = {
  bot_id: string;
  turn_id: string;
  backend: string | null;
  disposition: string;
  control_state: string;
  control_attempts: number;
  control_error: string | null;
  control_changed_at: string | null;
  ack_status: string | null;
  ack_note: string | null;
  acked_at: string | null;
  enrolled_at: string | null;
  /** The driver's last drain verdict; null = not judged yet. */
  drained: boolean | null;
  drain_reason: string | null;
};

/** ``job.quiesce`` (ops/models.py ``_quiesce_api``); null for ordinary jobs. */
export type JobQuiesce = {
  /** Frozen invocation scope, including idle bots with no enrolled turn. */
  scope?: { all_agents?: boolean; backends?: string[]; bots?: string[] } | null;
  gate_id: number | null;
  deadline_at: string | null;
  /** When a not-yet-opened job fails its quiesce timeout; null once the hold opened. */
  open_deadline_at: string | null;
  phase: { name: string; since: string | null; drained: number; total: number; observed_at: string | null };
  fence: Record<string, unknown> | null;
  receipt: Record<string, unknown>;
  receipt_callback: { bot_id?: string | null; delivery_id: string | null } | null;
  members?: QuiesceMember[];
};

/** GET /v1/ops/holds row (ops/quiesce_status.py ``live_holds``). */
export type Hold = {
  gate_id: number;
  owner_kind: string;
  owner_id: string;
  mode: string;
  scope: unknown;
  reason: string | null;
  allow_actors: unknown;
  created_at: string | null;
  expires_at: string | null;
  members: { total: number; by_disposition: Record<string, number>; by_control_state: Record<string, number> };
  job: { id: string; operation: string; state: string; phase: string | null } | null;
};

export type OpsJob = {
  id: string;
  operation: string;
  state: string;
  args: Record<string, unknown>;
  exit_code: number | null;
  error_text: string | null;
  submitted_at: string | null;
  /** When the worker took the job / its script began (after approval and quiesce waits). */
  dispatched_at?: string | null;
  started_at?: string | null;
  finished_at: string | null;
  terminal: boolean;
  last_reconcile_at?: string | null;
  /** TASK-1233: quiesce status + member roster; null for ordinary jobs. */
  quiesce?: JobQuiesce | null;
  /** `task`: the card (`TASK-N`) the submitting turn was working on, resolved server-side. */
  caller?: { actor?: string | null; bot_id?: string | null; user_id?: string | null; task?: string | null } | null;
  approval_request_id?: string | null;
  /** TASK-997: structured image deploy/rollback record; null for ordinary ops. */
  deployment?: Deployment | null;
  /** Authoritative release lifecycle attached by the live-jobs backend. */
  release?: { id: string; state: string; terminal: boolean; error_code?: string | null; error_text?: string | null } | null;
};

/** Baked release identity as recorded by the ops worker (image labels or /api/health). */
export type DeploymentRelease = Record<string, string | undefined> & {
  version?: string;
  source_sha?: string;
  sourceSha?: string;
  workflow_run_id?: string;
  workflowRunId?: string;
};

export type DeploymentImage = {
  container_id?: string;
  image_id: string;
  image_ref?: string;
  release?: DeploymentRelease | null;
};

/** llm-bawt.ops.image-deploy/v1 — emitted by ops/image_deploy.py. */
export type Deployment = {
  schema: "llm-bawt.ops.image-deploy/v1";
  job_id: string;
  target: string;
  action: "deploy" | "rollback";
  phase: string;
  failed_phase?: string;
  previous: DeploymentImage | null;
  deployed: DeploymentImage | null;
  release?: {
    workflow_run_id: string;
    workflow_run_url?: string;
    source_sha: string;
    version: string;
    tag: string;
    digest: string;
    image_ref: string;
  };
  rollback_of?: string;
  restored: boolean;
  warnings: string[];
  error: string | null;
};

/** Spec fields of a fixed image action, parsed from `command_script`. */
export function imageActionSpec(op: Operation): { action: string; container_name: string } | null {
  try {
    const spec = JSON.parse(op.command_script || "");
    return spec && (spec.action === "deploy_image" || spec.action === "rollback_image")
      ? { action: spec.action, container_name: String(spec.container_name) }
      : null;
  } catch {
    return null;
  }
}

/** The enabled-or-not rollback operation that targets the same container as `deploy`. */
export function rollbackFor(deploy: Operation, operations: Operation[]): Operation | null {
  const target = imageActionSpec(deploy);
  if (target?.action !== "deploy_image") return null;
  return operations.find((op) => {
    const spec = imageActionSpec(op);
    return spec?.action === "rollback_image" && spec.container_name === target.container_name;
  }) ?? null;
}

// ---------------------------------------------------------------------------
// Rules + requests
// ---------------------------------------------------------------------------

export type Policy = {
  id: string;
  enabled: boolean;
  backend_scope: string;
  tool_name: string;
  matcher_type: string;
  pattern: string;
  field: string;
  action: string;
  severity: string;
  category: string | null;
  approval_prompt: string | null;
  order: number;
  version: number;
  created_at: string | null;
  updated_at: string | null;
};

export type ApprovalDecision = {
  id: string;
  created_at?: string | null;
  bot_id?: string | null;
  user_id?: string | null;
  backend?: string | null;
  /** Where the decision was evaluated: mcp, bridge or native. */
  source?: string | null;
  tool_name?: string;
  subject?: string;
  action?: string;
  decision?: string;
  policy_id?: string | null;
  reason?: string | null;
};

export type ApprovalRequest = {
  id: string;
  user_id?: string | null;
  created_at: string | null;
  bot_id: string;
  tool_name: string;
  subject: string;
  label: string | null;
  severity: string;
  prompt: string;
  status: string;
  policy_id: string | null;
  backend: string | null;
  turn_id: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  /** TASK-1609: "bot_grant" when an approve_ops holder decided, else "user". */
  resolved_via?: string | null;
  /** The approving bot's slug, set only when `resolved_via` is "bot_grant". */
  resolved_by_bot?: string | null;
  resolution_message?: string | null;
  execution_state: string | null;
  execution_error: string | null;
  result_is_error: boolean | null;
};

// ---------------------------------------------------------------------------
// Enums the editors offer
// ---------------------------------------------------------------------------

export const MATCHER_TYPES = ["always", "exact", "prefix", "contains", "glob", "regex"] as const;
export const ACTIONS = ["require_approval", "allow", "deny"] as const;
export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export const BACKENDS = ["*", "mcp", "claude-code", "codex", "direct"] as const;

// ---------------------------------------------------------------------------
// Args schema (a JSON-Schema subset — enough to render a run form)
// ---------------------------------------------------------------------------

export type ArgsSchema = {
  type?: string;
  properties?: Record<string, { type?: string; enum?: string[]; description?: string }>;
  required?: string[];
  additionalProperties?: boolean;
};

export function parseArgsSchema(json: string | null): ArgsSchema {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json);
    return typeof parsed === "object" && parsed ? (parsed as ArgsSchema) : {};
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Shared tone maps — severity and risk are the same four-step scale, so they
// share one palette rather than drifting apart across panels.
// ---------------------------------------------------------------------------

export const RISK_COLOR: Record<string, string> = {
  low: "bg-white/10 text-white/60",
  medium: "bg-amber-500/15 text-amber-400",
  high: "bg-orange-500/15 text-orange-400",
  critical: "bg-red-500/15 text-red-400",
};

export const SEV_COLOR = RISK_COLOR;

export const ACTION_COLOR: Record<string, string> = {
  require_approval: "bg-amber-500/15 text-amber-400",
  allow: "bg-emerald-500/15 text-emerald-400",
  deny: "bg-red-500/15 text-red-400",
};

export const JOB_STATE_COLOR: Record<string, string> = {
  succeeded: "bg-emerald-500/15 text-emerald-400",
  failed: "bg-red-500/15 text-red-400",
  running: "bg-sky-500/15 text-sky-400",
  dispatched: "bg-sky-500/15 text-sky-400",
  queued: "bg-white/10 text-white/50",
  quiescing: "bg-amber-500/15 text-amber-400",
  timed_out: "bg-orange-500/15 text-orange-400",
  cancelled: "bg-white/10 text-white/45",
  lost: "bg-red-500/25 text-red-300",
};

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

const PROXY = "/api/chat/proxy/v1";

/** A failed API call that keeps the HTTP status and the server's ``detail.code``. */
/** A RequestError, so a 5xx the global fetch notifier already showed is not toasted again. */
export class ApiError extends RequestError {
  constructor(message: string, status: number, readonly detail: unknown) {
    super(message, status);
    this.name = "ApiError";
  }
  get code(): string | null {
    const d = this.detail;
    return d && typeof d === "object" && "code" in d ? String((d as { code: unknown }).code) : null;
  }
}

export function api<T>(path: string, init?: RequestInit): Promise<T> {
  return requestApi<T>(`${PROXY}${path}`, init);
}

/** Shared response handling for frontend-owned routes and the legacy proxy. */
export async function requestApi<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const payload = (await res.json().catch(() => ({}))) as T & { detail?: unknown; error?: string; code?: string; ok?: boolean };
  if (!res.ok || payload.ok === false || payload.error) {
    const raw = payload?.detail ?? (payload?.code ? { code: payload.code, message: payload.error } : payload?.error);
    const msg =
      typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && "message" in raw
          ? String((raw as { message: unknown }).message)
          : Array.isArray(raw) && raw.length && typeof raw[0]?.msg === "string"
            ? `${raw[0].msg}${Array.isArray(raw[0].loc) ? ` (${raw[0].loc.join(".")})` : ""}`
            : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, raw);
  }
  return payload;
}
