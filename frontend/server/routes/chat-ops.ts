/** Operator Run is a verified-person approval, not the legacy build-only proxy. */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { createLlmServiceCall, defaultLlmServiceDeps, type LlmServiceDeps, type ServiceTokenFailure } from "../lib/auth/llmServiceClient";
import { isRecord, noStore, readJsonBody, refuse, verifiedPerson } from "../lib/systemRoutes";

type UnavailableCode = ServiceTokenFailure | "operator_jobs_unreachable" | "operator_jobs_bad_response";
class OperatorJobsUnavailable extends Error {
  constructor(readonly code: UnavailableCode, message: string = code) { super(message); }
}

export function createChatOpsRoutes(deps: LlmServiceDeps = defaultLlmServiceDeps) {
  const call = createLlmServiceCall<UnavailableCode>(deps, "/ops", {
    unreachable: "operator_jobs_unreachable",
    badResponse: "operator_jobs_bad_response",
    upstream503: new Set<UnavailableCode>(["service_token_unconfigured"]),
  }, (code, message) => new OperatorJobsUnavailable(code, message));
  const routes = new Hono<AppEnv>();
  routes.post("/api/chat/ops/run", async (c) => {
    // The same operator boundary as system-freeze and bot-grants. Never use a
    // selected user, request header, or client actor to name the approver.
    // Only this verified server hop may assert operator_run; the backend must
    // validate the service bearer before granting this one invocation's scope.
    const actor = verifiedPerson(c);
    if (!actor) return refuse(c, 403, "sign_in_required", "Sign in to run an operation");
    const body = await readJsonBody(c);
    if (!isRecord(body) || Object.keys(body).some((key) => !["operation", "args", "idempotency_key"].includes(key))
      || typeof body.operation !== "string" || !body.operation.trim() || body.operation !== body.operation.trim()
      || !isRecord(body.args) || typeof body.idempotency_key !== "string" || !body.idempotency_key.trim()
      || body.idempotency_key !== body.idempotency_key.trim()) {
      return refuse(c, 400, "invalid_request", "Only operation, args and a non-empty stable idempotency_key are required and accepted");
    }
    try {
      const reply = await call("POST", "/operator-jobs", {
        operation: body.operation, args: body.args, idempotency_key: body.idempotency_key,
        operator_user_id: actor, operator_run: true,
      });
      noStore(c);
      if (reply.status >= 200 && reply.status < 300) {
        if (!isRecord(reply.body) || typeof reply.body.id !== "string" || !reply.body.id
          || typeof reply.body.state !== "string" || !reply.body.state) {
          throw new OperatorJobsUnavailable("operator_jobs_bad_response");
        }
        return c.json(reply.body, reply.status as 200);
      }
      if ([400, 403, 404, 409, 422].includes(reply.status)) {
        // Keep immutable-scope/baseline refusals actionable and machine-readable.
        const detail = isRecord(reply.body) ? reply.body.detail : undefined;
        return c.json({ detail: detail ?? { code: "operator_job_refused", message: "The operation was refused" } }, reply.status as 400);
      }
      throw new OperatorJobsUnavailable("operator_jobs_bad_response");
    } catch (err) {
      if (!(err instanceof OperatorJobsUnavailable)) throw err;
      return refuse(c, 503, err.code, "The operator job service is unavailable; check Audit before starting a new run");
    }
  });
  return routes;
}

export const chatOpsRoutes = createChatOpsRoutes();
