import type { Context, MiddlewareHandler } from "hono";
import { verifiedUser } from "../identity/requestUser";
import { sessionsEnforced } from "./deployment";
import { inspectionOwnerLogin } from "./inspectionOwnerLogin";
import type { createInspectionSessions } from "./inspectionSessions";
import type { AuthRuntime } from "./runtime";

const webAdmission = new WeakMap<Context, [accountId: string, origin: string]>();

/** Mount on POST /api/chat only, after the session-based user guard. */
export function createInspectionChatAdmission(
  runtime: AuthRuntime, sessions: Pick<ReturnType<typeof createInspectionSessions>, "ownerFor">,
): MiddlewareHandler {
  return async (c, next) => {
    const deployment = runtime.deployment;
    const user = verifiedUser(c);
    if (c.req.method === "POST" && deployment.sessions && sessionsEnforced(deployment)
      && c.req.header("Origin") === deployment.baseURL && user?.via === "session" && user.role === "admin") {
      try {
        const owner = await inspectionOwnerLogin(c, runtime, sessions);
        if (typeof owner !== "string" && owner.entityId === user.id) {
          webAdmission.set(c, [owner.accountId, deployment.baseURL]);
        }
      } catch {
        // Edge failure removes inspection authority, not ordinary chat access.
      }
    }
    await next();
  };
}

/** Never copy a browser header here. llm-bawt also verifies the web API key. */
export function inspectionChatHeaders(c: Context): Record<string, string> {
  const admission = webAdmission.get(c);
  return admission ? { "X-LLM-Bawt-Inspection-Admission": JSON.stringify(admission) } : {};
}
