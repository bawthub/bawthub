/**
 * TASK-2927: GitHub webhook (public port, mounted before the /api/* identity
 * chain like the Grafana and monitor hooks). Authenticated only by GitHub's
 * HMAC signature over the raw body with the hook secret (lib/githubHook.ts).
 *
 * POST /api/hooks/github
 *   Subscribe the repository or organization webhook to "Workflow jobs".
 *   A failed job on the default branch wakes BAWTHUB_GITHUB_HOOK_BOT (the
 *   coordinator) in its chat with BAWTHUB_GITHUB_HOOK_USER, shown as System
 *   (TASK-2927), never as that user. Routing is server
 *   configuration only: the signature covers the body, not the URL, so the
 *   URL selects nothing. The bot is fixed rather than picked per request so
 *   a redelivery can never reach a second bot.
 *   Everything else (ping, other events, passing jobs, other branches) is 200.
 *
 * Only an accepted delivery answers 200 for a failure. Each failed job has
 * its own trigger id and fixed bytes, so GitHub's redelivery is the same
 * delivery again; anything not accepted is 502 so the redelivery can retry.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../lib/env";
import { resolveLlmUrl } from "../lib/llmUrl";
import { wakeTriggerId } from "../lib/monitorWakes";
import { submitTaskDispatchDelivery, type TaskDispatchDeliveryRequest, type TaskDispatchSubmission } from "../lib/taskDispatchDelivery";
import { failureKey, failureMessage, githubHookSecret, githubSignatureValid, parseJobFailure } from "../lib/githubHook";
import { BOT_SLUG_RE } from "../../src/lib/botSlug";

const USER_ID = /^[A-Za-z0-9_.@:-]{1,128}$/;
/** GitHub caps webhook payloads at 25 MB; job events are a few KB. */
const MAX_BODY = 1024 * 1024;

type Deps = {
  secret?: () => string | null;
  env?: NodeJS.ProcessEnv;
  submit?: (req: TaskDispatchDeliveryRequest) => Promise<TaskDispatchSubmission>;
};

export function githubHookRoutes(deps: Deps = {}) {
  const routes = new Hono<AppEnv>();
  routes.post(
    "/api/hooks/github",
    bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: "payload too large" }, 413) }),
    async (c) => {
      const secret = (deps.secret ?? githubHookSecret)();
      const env = deps.env ?? process.env;
      const userId = env.BAWTHUB_GITHUB_HOOK_USER?.trim() ?? "";
      const botId = env.BAWTHUB_GITHUB_HOOK_BOT?.trim() ?? "";
      if (!secret || !USER_ID.test(userId) || !BOT_SLUG_RE.test(botId)) {
        return c.json({ error: "github hook not configured" }, 503);
      }
      const raw = Buffer.from(await c.req.arrayBuffer());
      if (!githubSignatureValid(raw, c.req.header("x-hub-signature-256"), secret)) return c.json({ error: "invalid signature" }, 401);

      let payload: unknown;
      try { payload = JSON.parse(raw.toString("utf8")); } catch { return c.json({ error: "body is not JSON" }, 400); }
      const failure = parseJobFailure(c.req.header("x-github-event"), payload);
      if (!failure) return c.json({ ok: true, ignored: true });

      try {
        const submit = deps.submit ?? (async (req: TaskDispatchDeliveryRequest) => submitTaskDispatchDelivery(await resolveLlmUrl(), req));
        const result = await submit({
          botId, userId, triggerMessageId: wakeTriggerId(failureKey(failure)),
          message: failureMessage(failure), origin: "manual", systemNotice: true,
        });
        if (result.kind === "queued") return c.json({ ok: true, botId });
        const reason = result.kind === "not_durable" ? "bot has no durable agent turn" : result.reason.slice(0, 300);
        console.warn(`[github-hook] ${failureKey(failure)} not delivered (${result.kind}): ${reason}`);
        return c.json({ error: "could not notify the fleet" }, 502);
      } catch (err) {
        console.error("POST /api/hooks/github error:", err instanceof Error ? err.message : "unknown");
        return c.json({ error: "could not notify the fleet" }, 502);
      }
    },
  );
  return routes;
}
