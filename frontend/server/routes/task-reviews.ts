import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { AppEnv } from "../lib/env";
import { resolveActor } from "../lib/agentActivity";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { createServiceAuth } from "../middleware/serviceAuth";
import { verifiedUser } from "../lib/identity/requestUser";
import {
  appendRecheck, resolveFinding, ReviewRuleError, type ResolutionInput,
} from "../lib/taskReviewRecheck";
import {
  appendTaskReview, decodeReviewCursor, getReviewTask, getTaskReviewSchemaStatus, isTaskReviewSchemaReady,
  listTaskReviews, PROVENANCE_STRING_FIELDS, ReviewConflictError, type ReviewFindingInput, type ReviewInput,
  type ReviewProvenance, type TaskReviewSchemaStatus,
} from "../lib/taskReviewStore";
import { TASK_REVIEW_DOCS } from "../lib/taskReviewDocs";
import { parseFixedRevision } from "@/lib/taskReviewRevision";
import type { DeferralInput } from "@/lib/taskReviewDeferral";

interface ReviewDependencies {
  ready: typeof isTaskReviewSchemaReady;
  status?: typeof getTaskReviewSchemaStatus;
  getTask: typeof getReviewTask;
  list: typeof listTaskReviews;
  append: typeof appendTaskReview;
}

const STAGES = new Set(["DESIGN", "IMPLEMENTATION"]);
const VERDICTS = new Set(["APPROVE", "APPROVE_WITH_CHANGES", "REQUEST_CHANGES", "COMMENT"]);
const ALLOWED_FIELDS = new Set(["stage", "verdict", "body", "targetRevision", "idempotencyKey", "findings"]);
// TASK-1615: structured findings (peer-review §6). Immutable once recorded.
const SEVERITIES = new Set(["BLOCKER", "SHOULD_FIX", "NIT", "QUESTION", "PRE_EXISTING"]);
const FINDING_FIELDS = new Set(["severity", "title", "detail", "file", "line", "failureScenario"]);
export const MAX_FINDINGS = 40;
// TASK-1249: model provenance. llm-bawt's tasks_reviews_add resolves these from
// the reviewer's signed turn; only a bot actor may send them, never a browser.
const PROVENANCE_FIELDS = new Set<string>([...PROVENANCE_STRING_FIELDS, "crossProvider", "provenanceNotes"]);
const PROVENANCE_KINDS = new Set(["signed_turn", "unsigned"]);
const INTERNAL_ONLY_FIELDS = ["rechecksReviewId", "resolutions", "deferrals", "round", "signedVia"];

export function hasProvenance(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).some((key) => PROVENANCE_FIELDS.has(key));
}

function shortText(value: unknown, max: number): boolean {
  return typeof value === "string" && !!value.trim() && value.length <= max;
}

function parseProvenance(input: Record<string, unknown>): ReviewProvenance | null {
  const out: ReviewProvenance = {};
  for (const field of PROVENANCE_STRING_FIELDS) {
    const value = input[field];
    if (value === undefined || value === null) continue;
    if (!shortText(value, 200)) return null;
    out[field] = value as string;
  }
  if (out.provenance && !PROVENANCE_KINDS.has(out.provenance)) return null;
  const notes = input.provenanceNotes;
  if (notes !== undefined && notes !== null) {
    if (!Array.isArray(notes) || notes.length > 8 || !notes.every((note) => shortText(note, 160))) return null;
    out.provenanceNotes = notes as string[];
  }
  const cross = input.crossProvider;
  if (cross !== undefined && cross !== null) {
    // Only a signed turn with both providers proved can claim a comparison,
    // and the claim must be the comparison itself.
    if (typeof cross !== "boolean" || out.provenance !== "signed_turn" ||
        !out.reviewerProvider || !out.authorProvider ||
        cross !== (out.reviewerProvider !== out.authorProvider)) return null;
    out.crossProvider = cross;
  }
  return out;
}

function optionalText(value: unknown, max: number): boolean {
  return value === undefined || shortText(value, max);
}

/** A finding list, or an error message naming the first rule it breaks. */
export function parseFindings(value: unknown, verdict: string): ReviewFindingInput[] | string {
  if (!Array.isArray(value)) return "findings must be an array";
  if (value.length > MAX_FINDINGS) return `at most ${MAX_FINDINGS} findings per review`;
  const findings: ReviewFindingInput[] = [];
  for (const [index, raw] of value.entries()) {
    const at = `findings[${index}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return `${at} must be an object`;
    const item = raw as Record<string, unknown>;
    const unknown = Object.keys(item).find((key) => !FINDING_FIELDS.has(key));
    if (unknown) return `${at} has unknown field ${unknown}`;
    if (typeof item.severity !== "string" || !SEVERITIES.has(item.severity)) return `${at}.severity must be one of ${[...SEVERITIES].join(", ")}`;
    if (!shortText(item.title, 200)) return `${at}.title must be 1-200 characters`;
    if (!shortText(item.detail, 8000)) return `${at}.detail must be 1-8000 characters`;
    if (!optionalText(item.file, 300)) return `${at}.file must be 1-300 characters`;
    if (item.line !== undefined && (!Number.isInteger(item.line) || (item.line as number) < 1 || (item.line as number) > 10_000_000)) {
      return `${at}.line must be a positive integer`;
    }
    if (item.line !== undefined && item.file === undefined) return `${at}.line needs file`;
    if (!optionalText(item.failureScenario, 4000)) return `${at}.failureScenario must be 1-4000 characters`;
    if (item.severity === "BLOCKER") {
      // peer-review §6/§7: no failure scenario means no Blocker, and an
      // approval or comment carries none (a comment raises Questions).
      if (verdict !== "REQUEST_CHANGES") return `${at}: a BLOCKER is allowed only on REQUEST_CHANGES`;
      if (item.failureScenario === undefined) return `${at}: a BLOCKER needs failureScenario`;
    }
    findings.push({
      severity: item.severity as ReviewFindingInput["severity"], title: item.title as string, detail: item.detail as string,
      ...(item.file !== undefined && { file: item.file as string }),
      ...(item.line !== undefined && { line: item.line as number }),
      ...(item.failureScenario !== undefined && { failureScenario: item.failureScenario as string }),
    });
  }
  return findings;
}

function parseInput(value: unknown, extraFields: ReadonlySet<string> = new Set()): ReviewInput | string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !ALLOWED_FIELDS.has(key) && !PROVENANCE_FIELDS.has(key) && !extraFields.has(key))) return null;
  if (typeof input.stage !== "string" || !STAGES.has(input.stage) ||
      typeof input.verdict !== "string" || !VERDICTS.has(input.verdict) ||
      typeof input.body !== "string" || !input.body.trim() || input.body.length > 20_000 ||
      (input.targetRevision !== undefined && (typeof input.targetRevision !== "string" ||
        !input.targetRevision.trim() || input.targetRevision.length > 512)) ||
      (input.idempotencyKey !== undefined && (typeof input.idempotencyKey !== "string" ||
        !input.idempotencyKey.trim() || input.idempotencyKey.length > 160))) return null;
  // Existing targetRevision prose remains valid. Only the typed catalog kind
  // must use its canonical syntax, shared with FIXED resolution evidence.
  const target = input.targetRevision as string | undefined;
  const isCatalogTarget = target !== undefined && /^ops-catalog:/i.test(target);
  const catalogTarget = isCatalogTarget ? parseFixedRevision(target) : null;
  if (isCatalogTarget && catalogTarget?.kind !== "ops-catalog") return "Invalid targetRevision: use ops-catalog:<slug>@v<version>#sha256:<64-hex>";
  const review: ReviewInput = {
    stage: input.stage as ReviewInput["stage"], verdict: input.verdict as ReviewInput["verdict"], body: input.body,
    ...(target !== undefined && { targetRevision: catalogTarget?.value ?? target }),
    ...(input.idempotencyKey !== undefined && { idempotencyKey: input.idempotencyKey as string }),
  };
  if (input.findings !== undefined) {
    const findings = parseFindings(input.findings, review.verdict);
    if (typeof findings === "string") return `Invalid findings: ${findings}`;
    if (findings.length) review.findings = findings;
  }
  if (!hasProvenance(input)) return review;
  const provenance = parseProvenance(input);
  return provenance ? { ...review, provenance } : null;
}

export function createTaskReviewRoutes(deps: ReviewDependencies = {
  ready: isTaskReviewSchemaReady, status: getTaskReviewSchemaStatus,
  getTask: getReviewTask, list: listTaskReviews, append: appendTaskReview,
}) {
  const routes = new Hono<AppEnv>();

  // The generic docs handler may render a DB-owned agents.docs prompt instead
  // of its inline fallback. Append this focused section to either response,
  // without changing the oversized task router or touching live prompt storage.
  routes.get("/api/tasks/docs", async (c, next) => {
    await next();
    if (!c.res.ok) return;
    const original = c.res;
    const text = await original.text();
    c.res = new Response(`${text}\n\n${TASK_REVIEW_DOCS}`, {
      status: original.status, headers: original.headers,
    });
  });
  routes.get("/api/tasks/reviews/docs", (c) => c.text(TASK_REVIEW_DOCS));

  routes.get("/api/tasks/reviews/availability", async (c) => {
    const { ready, missing, error }: TaskReviewSchemaStatus = deps.status
      ? await deps.status() : { ready: await deps.ready(), missing: [] };
    // Browsers cannot choose their own reviewer identity. Internal bot tools
    // provide their established actor header on POST, not on this browser probe.
    return c.json({
      ready, canWrite: ready && !!verifiedUser(c),
      // TASK-1499: name what an unready schema lacks, so callers fail closed with a reason.
      ...(!ready && missing.length > 0 && { missing }),
      ...(!ready && error && { error }),
    });
  });

  routes.get("/api/tasks/tasks/:id/reviews", async (c) => {
    if (!(await deps.ready())) return c.json({ error: "Review history is not installed yet" }, 503);
    const id = c.req.param("id");
    if (!id || id.length > 128) return c.json({ error: "Invalid task reference" }, 400);
    const limitParam = c.req.query("limit");
    if (limitParam !== undefined && !/^[1-9]\d*$/.test(limitParam)) {
      return c.json({ error: "limit must be an integer from 1 to 50" }, 400);
    }
    const limit = limitParam ? Number(limitParam) : 20;
    if (limit > 50) return c.json({ error: "limit must be an integer from 1 to 50" }, 400);
    const cursorParam = c.req.query("cursor");
    const cursor = cursorParam === undefined ? undefined : decodeReviewCursor(cursorParam);
    if (cursorParam !== undefined && !cursor) return c.json({ error: "Invalid review cursor" }, 400);
    try {
      const task = await deps.getTask(id);
      if (!task) return c.json({ error: "Task not found" }, 404);
      if (cursor && cursor.taskId !== task.id) return c.json({ error: "Cursor belongs to another task" }, 400);
      const result = await deps.list(task.id, limit, cursor || undefined);
      return c.json(result);
    } catch (error) {
      console.error("GET task reviews error:", error);
      return c.json({ error: "Failed to list task reviews" }, 500);
    }
  });

  routes.post("/api/tasks/tasks/:id/reviews", async (c) => {
    const id = c.req.param("id");
    if (!id || id.length > 128) return c.json({ error: "Invalid task reference" }, 400);
    // On an authenticated browser request, the proxy's resolved user identity
    // wins over any caller-controlled bot header. Internal MCP requests have no
    // proxy identity and retain the established x-agent-bot-id attribution.
    // A user reviewer must be the proxy-authenticated identity: resolveActor's
    // picked-user fallback (LAN dev, unauthenticated) never writes a review.
    const verified = verifiedUser(c);
    const fallback = resolveActor(c);
    const actor = verified
      ? { actorType: "user" as const, actorId: verified.id }
      : fallback.actorType === "user" ? { actorType: "user" as const, actorId: null } : fallback;
    if (!actor.actorId) return c.json({ error: "Authenticated reviewer required" }, 401);
    if (!(await deps.ready())) return c.json({ error: "Review history is not installed yet" }, 503);
    const raw: unknown = await c.req.json().catch(() => null);
    // TASK-1615 slice 2: rounds, rechecks and the signed-review marker are
    // written only through the bearer-protected internal routes.
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const body = raw as Record<string, unknown>;
      if (INTERNAL_ONLY_FIELDS.some((field) => field in body)) {
        return c.json({ error: "Rechecks and rounds are recorded only through the signed review tool", code: "recheck_internal_only" }, 403);
      }
      if (body.provenance === "signed_turn") {
        return c.json({ error: "A signed review is recorded only through the internal review route", code: "signed_review_internal_only" }, 403);
      }
    }
    if (actor.actorType !== "bot" && hasProvenance(raw)) {
      return c.json({ error: "Model provenance is recorded only by the bot review tool" }, 403);
    }
    const input = parseInput(raw);
    if (typeof input === "string") return c.json({ error: input }, 400);
    if (!input) return c.json({ error: "Invalid review: stage, verdict and non-empty body are required; only targetRevision, idempotencyKey and findings are optional" }, 400);
    try {
      const task = await deps.getTask(id);
      if (!task) return c.json({ error: "Task not found" }, 404);
      const { review, replayed } = await deps.append(task, { ...actor, actorId: actor.actorId }, input);
      return c.json(review, replayed ? 200 : 201);
    } catch (error) {
      if (error instanceof ReviewConflictError) return c.json({ error: error.message }, 409);
      console.error("POST task review error:", error);
      return c.json({ error: "Failed to append task review" }, 500);
    }
  });

  return routes;
}

export const taskReviewRoutes = createTaskReviewRoutes();

// ── TASK-1615 slice 2: internal signed-review routes ────────────────────
// Mounted only on the internal listener. Each route checks the service bearer
// itself, whatever the sessions mode: with sessions off the internal port
// lets an unauthenticated request through, so the port alone is no boundary.

const ACTOR_BOT_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RESOLUTIONS = new Set(["FIXED", "DEFERRED", "WITHDRAWN"]);
const RESOLUTION_FIELDS = new Set(["findingId", "resolution", "revision", "task", "note"]);
const RESOLVE_FIELDS = new Set(["actorBotId", "resolution", "revision", "task", "note", ...PROVENANCE_FIELDS]);
const MAX_RESOLUTIONS = 40;

// The auth layer checks the token (identitySeam.test.ts keeps it there). It
// runs in sessions-on mode here so a missing or wrong bearer is rejected and a
// valid one yields a verified caller even while sessions are off app-wide.
const internalServiceAuth = createServiceAuth({ sessions: true, requireToken: true });

export const requireServiceBearer: MiddlewareHandler = async (c, next) => {
  let verified = false;
  const response = await internalServiceAuth(c, async () => { verified = !!verifiedServiceCaller(c); });
  if (response) return response;
  if (!verified) return c.json({ error: "Service token required", code: "service_token_required" }, 401);
  await next();
};

function parseResolutionFields(item: Record<string, unknown>, at: string): Omit<ResolutionInput, "findingId"> | string {
  if (typeof item.resolution !== "string" || !RESOLUTIONS.has(item.resolution)) return `${at}.resolution must be FIXED, DEFERRED or WITHDRAWN`;
  if (item.revision !== undefined && !parseFixedRevision(item.revision)) return `${at}.revision must be a 7-64 hex commit or ops-catalog:<slug>@v<version>#sha256:<64-hex>`;
  if (!optionalText(item.task, 128)) return `${at}.task must be a task reference`;
  if (!optionalText(item.note, 2000)) return `${at}.note must be 1-2000 characters`;
  return {
    resolution: item.resolution as ResolutionInput["resolution"],
    ...(item.revision !== undefined && { revision: parseFixedRevision(item.revision)!.value }),
    ...(item.task !== undefined && { task: item.task as string }),
    ...(item.note !== undefined && { note: item.note as string }),
  };
}

export function parseResolutions(value: unknown): ResolutionInput[] | string {
  if (!Array.isArray(value)) return "resolutions must be an array";
  if (value.length > MAX_RESOLUTIONS) return `at most ${MAX_RESOLUTIONS} resolutions`;
  const out: ResolutionInput[] = [];
  for (const [index, raw] of value.entries()) {
    const at = `resolutions[${index}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return `${at} must be an object`;
    const item = raw as Record<string, unknown>;
    const unknown = Object.keys(item).find((key) => !RESOLUTION_FIELDS.has(key));
    if (unknown) return `${at} has unknown field ${unknown}`;
    if (!shortText(item.findingId, 128)) return `${at}.findingId is required`;
    const fields = parseResolutionFields(item, at);
    if (typeof fields === "string") return fields;
    out.push({ findingId: item.findingId as string, ...fields });
  }
  return out;
}

export function parseDeferrals(value: unknown): DeferralInput[] | string {
  if (!Array.isArray(value) || value.length > MAX_RESOLUTIONS) return "deferrals must be an array of at most 40 entries";
  const out: DeferralInput[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return `deferrals[${index}] must be an object`;
    const item = raw as Record<string, unknown>;
    if (Object.keys(item).some((field) => !["findingId", "task", "scopeStep"].includes(field)) ||
        !["findingId", "task", "scopeStep"].every((field) => shortText(item[field], 128))) {
      return `deferrals[${index}] needs only findingId, task and scopeStep references`;
    }
    out.push({ findingId: item.findingId as string, task: item.task as string, scopeStep: item.scopeStep as string });
  }
  return out;
}

interface InternalReviewDependencies {
  ready: typeof isTaskReviewSchemaReady;
  getTask: typeof getReviewTask;
  append: typeof appendTaskReview;
  recheck: typeof appendRecheck;
  resolve: typeof resolveFinding;
}

type JsonBody = Record<string, unknown>;

async function jsonObject(c: Context): Promise<JsonBody | null> {
  const raw: unknown = await c.req.json().catch(() => null);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as JsonBody : null;
}

function actorFrom(body: JsonBody): { actorType: "bot"; actorId: string } | null {
  return typeof body.actorBotId === "string" && ACTOR_BOT_RE.test(body.actorBotId)
    ? { actorType: "bot", actorId: body.actorBotId } : null;
}

function withoutActor(body: JsonBody): JsonBody {
  const { actorBotId: _actor, resolutions: _resolutions, deferrals: _deferrals, ...rest } = body;
  return rest;
}

function ruleError(c: Context, error: ReviewRuleError) {
  return c.json({ error: error.message, code: error.code, ...(error.details && { details: error.details }) }, error.status);
}

export function createInternalTaskReviewRoutes(deps: InternalReviewDependencies = {
  ready: isTaskReviewSchemaReady, getTask: getReviewTask, append: appendTaskReview,
  recheck: appendRecheck, resolve: resolveFinding,
}) {
  const routes = new Hono();
  const notReady = (c: Context) => c.json({ error: "Review history is not installed yet", code: "schema_not_ready" }, 503);
  const taskRefOk = (ref: string | undefined) => !!ref && ref.length <= 128;

  // Every signed review, r1 or plain: stored with the INTERNAL_SIGNED marker.
  routes.post("/internal/tasks/:taskRef/reviews", requireServiceBearer, async (c) => {
    const ref = c.req.param("taskRef");
    if (!taskRefOk(ref)) return c.json({ error: "Invalid task reference" }, 400);
    const body = await jsonObject(c);
    const actor = body && actorFrom(body);
    if (!body || !actor) return c.json({ error: "actorBotId is required", code: "invalid_review" }, 400);
    if (INTERNAL_ONLY_FIELDS.some((field) => field in body)) {
      return c.json({ error: "A recheck goes to the recheck route", code: "invalid_review" }, 400);
    }
    const input = parseInput(withoutActor(body));
    if (typeof input === "string") return c.json({ error: input, code: "invalid_review" }, 400);
    if (!input) return c.json({ error: "Invalid review", code: "invalid_review" }, 400);
    if (input.provenance?.provenance !== "signed_turn") {
      return c.json({ error: "The internal route records signed reviews only", code: "signed_turn_required" }, 403);
    }
    if (!(await deps.ready())) return notReady(c);
    try {
      const task = await deps.getTask(ref);
      if (!task) return c.json({ error: "Task not found", code: "task_not_found" }, 404);
      const { review, replayed } = await deps.append(task, actor, input, { signedVia: "INTERNAL_SIGNED" });
      return c.json(review, replayed ? 200 : 201);
    } catch (error) {
      if (error instanceof ReviewConflictError) return c.json({ error: error.message, code: "idempotency_conflict" }, 409);
      console.error("POST internal task review error:", error);
      return c.json({ error: "Failed to append task review" }, 500);
    }
  });

  routes.post("/internal/tasks/:taskRef/reviews/:reviewId/recheck", requireServiceBearer, async (c) => {
    const ref = c.req.param("taskRef");
    const reviewId = c.req.param("reviewId");
    if (!taskRefOk(ref) || !reviewId || reviewId.length > 128) return c.json({ error: "Invalid reference" }, 400);
    const body = await jsonObject(c);
    const actor = body && actorFrom(body);
    if (!body || !actor) return c.json({ error: "actorBotId is required", code: "invalid_review" }, 400);
    const input = parseInput(withoutActor(body));
    if (typeof input === "string") return c.json({ error: input, code: "invalid_review" }, 400);
    if (!input) return c.json({ error: "Invalid review", code: "invalid_review" }, 400);
    if (!input.idempotencyKey) return c.json({ error: "idempotencyKey is required", code: "invalid_review" }, 400);
    const resolutions = parseResolutions(body.resolutions ?? []);
    if (typeof resolutions === "string") return c.json({ error: resolutions, code: "invalid_resolution" }, 400);
    const deferrals = parseDeferrals(body.deferrals ?? []);
    if (typeof deferrals === "string") return c.json({ error: deferrals, code: "invalid_deferral" }, 400);
    if (!(await deps.ready())) return notReady(c);
    try {
      const task = await deps.getTask(ref);
      if (!task) return c.json({ error: "Task not found", code: "task_not_found" }, 404);
      const result = await deps.recheck(task, actor, reviewId, {
        ...input, idempotencyKey: input.idempotencyKey, resolutions, ...(deferrals.length && { deferrals }),
      });
      return c.json({ ...result.review, resolved: result.resolved, deferred: result.deferred ?? [] }, result.replayed ? 200 : 201);
    } catch (error) {
      if (error instanceof ReviewRuleError) return ruleError(c, error);
      console.error("POST internal review recheck error:", error);
      return c.json({ error: "Failed to record the recheck" }, 500);
    }
  });

  routes.post("/internal/tasks/:taskRef/reviews/:reviewId/findings/:findingId/resolve", requireServiceBearer, async (c) => {
    const ref = c.req.param("taskRef");
    const reviewId = c.req.param("reviewId");
    const findingId = c.req.param("findingId");
    if (!taskRefOk(ref) || !reviewId || reviewId.length > 128 || !findingId || findingId.length > 128) {
      return c.json({ error: "Invalid reference" }, 400);
    }
    const body = await jsonObject(c);
    const actor = body && actorFrom(body);
    if (!body || !actor) return c.json({ error: "actorBotId is required", code: "invalid_resolution" }, 400);
    const unknown = Object.keys(body).find((key) => !RESOLVE_FIELDS.has(key));
    if (unknown) return c.json({ error: `Unknown field ${unknown}`, code: "invalid_resolution" }, 400);
    const fields = parseResolutionFields(body, "resolution");
    if (typeof fields === "string") return c.json({ error: fields, code: "invalid_resolution" }, 400);
    const provenance = parseProvenance(body);
    if (!provenance) return c.json({ error: "Invalid provenance", code: "invalid_resolution" }, 400);
    if (!(await deps.ready())) return notReady(c);
    try {
      const task = await deps.getTask(ref);
      if (!task) return c.json({ error: "Task not found", code: "task_not_found" }, 404);
      const { finding, replayed } = await deps.resolve(task, actor, reviewId, findingId, { ...fields, provenance });
      return c.json(finding, replayed ? 200 : 201);
    } catch (error) {
      if (error instanceof ReviewRuleError) return ruleError(c, error);
      console.error("POST internal finding resolve error:", error);
      return c.json({ error: "Failed to resolve the finding" }, 500);
    }
  });

  return routes;
}

export const internalTaskReviewRoutes = createInternalTaskReviewRoutes();
