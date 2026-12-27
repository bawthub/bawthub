import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import {
  InitiativeConflictError,
  InitiativeDeferredError,
  InitiativeHeldError,
  InitiativeNotFoundError,
  setInitiativeHold,
  acquireInitiativeLease,
  getInitiativeState,
  listInitiativeEvents,
  writeInitiativeCheckpoint,
  type InitiativeRunContext,
  type InitiativeSnapshotInput,
} from "../lib/initiativeStore";
import { getBotInfo } from "../lib/botInfo";
import { isWorkEligibleBot } from "@/lib/botTags";
import { publicErrorText } from "../lib/publicError";

export const internalInitiativeRoutes = new Hono<AppEnv>();

const INELIGIBLE_BOT = "private or inactive bot is outside initiative scope";

async function runContext(value: unknown): Promise<InitiativeRunContext> {
  if (!value || typeof value !== "object") throw new Error("run is required");
  const run = value as Record<string, unknown>;
  const sessionId = typeof run.sessionId === "string" ? run.sessionId.trim() : "";
  const triggerMessageId = typeof run.triggerMessageId === "string" ? run.triggerMessageId.trim() : "";
  const botId = typeof run.botId === "string" ? run.botId.trim() : "";
  const turnId = typeof run.turnId === "string" && run.turnId.trim() ? run.turnId.trim() : null;
  if (!sessionId || !triggerMessageId || !botId) {
    throw new Error("run.sessionId, run.triggerMessageId, and run.botId are required");
  }
  // TASK-1329: private or inactive bots (or unreadable tags) are outside initiative scope.
  if (!isWorkEligibleBot(await getBotInfo(botId, { fresh: true }))) throw new Error(INELIGIBLE_BOT);
  return { sessionId, triggerMessageId, botId, turnId };
}

function snapshot(value: unknown): InitiativeSnapshotInput {
  if (!value || typeof value !== "object") throw new Error("snapshot is required");
  return value as InitiativeSnapshotInput;
}

function statusFor(error: unknown): 400 | 404 | 409 | 423 | 429 | 500 {
  if (error instanceof InitiativeNotFoundError) return 404;
  if (error instanceof InitiativeHeldError) return 423;
  if (error instanceof InitiativeDeferredError) return 429;
  if (error instanceof InitiativeConflictError) return 409;
  if (error instanceof Error && (error.message === INELIGIBLE_BOT || /required|exceeds|must be/.test(error.message))) return 400;
  return 500;
}

function errorResponse(c: Context, error: unknown) {
  const body: Record<string, unknown> = { error: publicErrorText(error, "task-initiative", String(error)) };
  if (error instanceof InitiativeHeldError) Object.assign(body, { code: "held", heldBy: error.heldBy, holdReason: error.holdReason });
  if (error instanceof InitiativeDeferredError) {
    Object.assign(body, {
      code: "deferred",
      deferReason: error.deferReason,
      deferUntil: error.deferUntil?.toISOString() ?? null,
      deferRef: error.deferRef,
    });
  }
  return c.json(body, statusFor(error));
}

internalInitiativeRoutes.get("/internal/tasks/:id/initiative", async (c) => {
  const state = await getInitiativeState(c.req.param("id"));
  if (!state) return c.json({ error: "Initiative or task not found" }, 404);
  return c.json({ state });
});

internalInitiativeRoutes.get("/internal/tasks/:id/initiative/events", async (c) => {
  const limit = Number.parseInt(c.req.query("limit") || "50", 10);
  const events = await listInitiativeEvents(c.req.param("id"), Number.isFinite(limit) ? limit : 50);
  if (!events) return c.json({ error: "Task not found" }, 404);
  return c.json({ events });
});

internalInitiativeRoutes.post("/internal/tasks/:id/initiative/acquire", async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    const result = await acquireInitiativeLease({
      taskRef: c.req.param("id"),
      snapshot: body.snapshot === undefined || body.snapshot === null ? undefined : snapshot(body.snapshot),
      run: await runContext(body.run),
      leaseSeconds: typeof body.leaseSeconds === "number" ? body.leaseSeconds : undefined,
      expectedGeneration: typeof body.expectedGeneration === "number" ? body.expectedGeneration : undefined,
      resolvedRef: typeof body.resolvedRef === "string" ? body.resolvedRef : undefined,
    });
    if (!result) return c.json({ error: "Task not found" }, 404);
    return c.json(result);
  } catch (error) {
    return errorResponse(c, error);
  }
});

internalInitiativeRoutes.post("/internal/tasks/:id/initiative/checkpoint", async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    const result = await writeInitiativeCheckpoint({
      taskRef: c.req.param("id"),
      snapshot: snapshot(body.snapshot),
      run: await runContext(body.run),
      runId: typeof body.runId === "string" ? body.runId : "",
      leaseToken: typeof body.leaseToken === "string" ? body.leaseToken : "",
      expectedGeneration: typeof body.expectedGeneration === "number" ? body.expectedGeneration : Number.NaN,
      leaseSeconds: typeof body.leaseSeconds === "number" ? body.leaseSeconds : undefined,
      event: body.event && typeof body.event === "object" ? body.event as never : undefined,
      releaseLease: body.releaseLease === true,
      defer: body.defer && typeof body.defer === "object" ? body.defer as never : undefined,
    });
    if (!result) return c.json({ error: "Task not found" }, 404);
    return c.json({ state: result });
  } catch (error) {
    return errorResponse(c, error);
  }
});

// Pause or resume future runs. `actor` is the bot or user making the change.
internalInitiativeRoutes.post("/internal/tasks/:id/initiative/hold", async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    if (typeof body.held !== "boolean") throw new Error("held must be a boolean");
    const result = await setInitiativeHold({
      taskRef: c.req.param("id"),
      held: body.held,
      actor: typeof body.actor === "string" ? body.actor : "",
      reason: typeof body.reason === "string" ? body.reason : null,
    });
    if (!result) return c.json({ error: "Task not found" }, 404);
    return c.json({ state: result });
  } catch (error) {
    return errorResponse(c, error);
  }
});
