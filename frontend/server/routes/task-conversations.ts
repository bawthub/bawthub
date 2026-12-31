import { settlePendingHandoff, withdrawOvertakenHandoff } from "../lib/taskHandoff";
import { TaskUpdateHandler } from "../lib/taskWrites/handler";
import type { TaskAssociationSource } from "@prisma/client";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  listTaskAssociations,
  resolveTaskAssociationsBatch,
  setPrimaryTaskSession,
  TaskConversationStoreError,
  unlinkTaskSession,
  unlinkTaskTurn,
  upsertTaskAssociation,
} from "../lib/taskConversationStore";
import {
  dedupeIdentifierBatch,
  isActorId,
  isCanonicalTurnId,
  isCanonicalUuid,
  isTaskRef,
  MAX_BATCH_IDS,
  MAX_BATCH_INPUT_ITEMS,
} from "../lib/taskConversationValidation";

/**
 * Trusted runtime routes mounted only on INTERNAL_PORT. The public app mounts
 * no association routes at all; TASK-703/704 will provide purpose-built,
 * user-authorized task context without exposing raw provenance keys.
 */
export const internalTaskConversationRoutes = new Hono();

/** Explicit public JSON denials, registered before task routes and SPA fallback. */
export const taskConversationPublicDenialRoutes = new Hono();
taskConversationPublicDenialRoutes.all("/internal", (c) =>
  c.json({ error: "Not found" }, 404));
taskConversationPublicDenialRoutes.all("/internal/*", (c) =>
  c.json({ error: "Not found" }, 404));
taskConversationPublicDenialRoutes.all(
  "/api/tasks/tasks/:taskRef/associations",
  (c) => c.json({ error: "Not found" }, 404),
);
taskConversationPublicDenialRoutes.all(
  "/api/tasks/tasks/:taskRef/associations/*",
  (c) => c.json({ error: "Not found" }, 404),
);
taskConversationPublicDenialRoutes.all(
  "/api/tasks/associations/*",
  (c) => c.json({ error: "Not found" }, 404),
);

/** `RECON` stays in the DB enum for two old rows; nothing writes it (TASK-4059). */
const ASSOCIATION_SOURCES = new Set<string>([
  "DISPATCH",
  "CHAT",
  "AGENT",
  "MANUAL",
]);

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function associationSource(value: unknown): TaskAssociationSource | null {
  return typeof value === "string" && ASSOCIATION_SOURCES.has(value)
    ? (value as TaskAssociationSource)
    : null;
}

async function jsonObject(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function hasOnlyKeys(body: Record<string, unknown>, allowed: readonly string[]): boolean {
  const accepted = new Set(allowed);
  return Object.keys(body).every((key) => accepted.has(key));
}

function storeErrorResponse(c: Context, error: unknown) {
  if (error instanceof TaskConversationStoreError) {
    const status: ContentfulStatusCode = error.code === "ASSOCIATION_CONFLICT" ? 409 : 404;
    return c.json({ error: error.message, code: error.code }, status);
  }
  throw error;
}

function validTaskRef(c: Context, param = "taskRef"): string | null {
  const value = c.req.param(param)?.trim();
  return value && isTaskRef(value) ? value : null;
}

function validSessionId(c: Context, param = "sessionId"): string | null {
  const value = c.req.param(param)?.trim();
  return value && isCanonicalUuid(value) ? value : null;
}

// ── Authenticated internal contract ───────────────────────────────────────

internalTaskConversationRoutes.get("/internal/tasks/:taskRef/associations", async (c) => {
  const taskRef = validTaskRef(c);
  if (!taskRef) return c.json({ error: "Invalid task reference" }, 400);
  try {
    return c.json(await listTaskAssociations(taskRef));
  } catch (error) {
    try {
      return storeErrorResponse(c, error);
    } catch (unhandled) {
      console.error("GET internal task associations error:", unhandled);
      return c.json({ error: "Failed to load task conversations" }, 500);
    }
  }
});

internalTaskConversationRoutes.put("/internal/tasks/:taskRef/associations", async (c) => {
  const taskRef = validTaskRef(c);
  if (!taskRef) return c.json({ error: "Invalid task reference" }, 400);
  try {
    const body = await jsonObject(c);
    if (!body) return c.json({ error: "Request body must be a JSON object" }, 400);
    if (!hasOnlyKeys(body, ["sessionId", "botId", "userId", "source", "makePrimary", "turn"])) {
      return c.json({ error: "Request body contains unsupported fields" }, 400);
    }
    const sessionId = requiredString(body.sessionId);
    const botId = requiredString(body.botId);
    const userId = requiredString(body.userId);
    const source = associationSource(body.source);
    if (!sessionId || !isCanonicalUuid(sessionId)) {
      return c.json({ error: "sessionId must be a canonical UUID" }, 400);
    }
    if (!botId || !isActorId(botId) || !userId || !isActorId(userId)) {
      return c.json({ error: "botId and userId have invalid formats or lengths" }, 400);
    }
    if (!source) return c.json({ error: "A valid source is required" }, 400);
    if (body.makePrimary !== undefined && typeof body.makePrimary !== "boolean") {
      return c.json({ error: "makePrimary must be a boolean" }, 400);
    }

    let turn:
      | { triggerMessageId: string; turnId?: string | null; source?: TaskAssociationSource }
      | undefined;
    if (body.turn !== undefined) {
      if (!body.turn || typeof body.turn !== "object" || Array.isArray(body.turn)) {
        return c.json({ error: "turn must be an object" }, 400);
      }
      const rawTurn = body.turn as Record<string, unknown>;
      if (!hasOnlyKeys(rawTurn, ["triggerMessageId", "turnId", "source"])) {
        return c.json({ error: "turn contains unsupported fields" }, 400);
      }
      const triggerMessageId = requiredString(rawTurn.triggerMessageId);
      const rawTurnId = rawTurn.turnId;
      const turnId = rawTurnId === undefined || rawTurnId === null
        ? rawTurnId
        : requiredString(rawTurnId);
      const turnSource = rawTurn.source === undefined ? undefined : associationSource(rawTurn.source);
      if (!triggerMessageId || !isCanonicalUuid(triggerMessageId)) {
        return c.json({ error: "turn.triggerMessageId must be a canonical UUID" }, 400);
      }
      if (turnId !== undefined && turnId !== null && !isCanonicalTurnId(turnId)) {
        return c.json({ error: "turn.turnId must match turn- plus 32 lowercase hex characters" }, 400);
      }
      if (rawTurn.source !== undefined && !turnSource) {
        return c.json({ error: "turn.source is invalid" }, 400);
      }
      turn = { triggerMessageId, turnId, source: turnSource ?? undefined };
    }

    const association = await upsertTaskAssociation({
      taskRef,
      sessionId,
      botId,
      userId,
      source,
      makePrimary: body.makePrimary === true,
      turn,
    });
    // TASK-1754: a bot linking its own turn to its assigned task is working
    // on it. Best-effort: the association stands if the status write fails.
    if (source === "AGENT" && turn) {
      try {
        await TaskUpdateHandler.run({ actorType: "bot", actorId: botId }, async (ctx) => {
          await ctx.startWork(association.taskId);
          // TASK-4789: the bot has the card, so a notice of it must not follow.
          await settlePendingHandoff(ctx, association.taskId, botId);
        });
      } catch (err) {
        console.error("task association: start-work status write failed", { taskId: association.taskId, err });
      }
      void withdrawOvertakenHandoff(association.taskId, botId, turn.triggerMessageId).catch((err) => {
        console.error("task association: waiting handoff withdrawal failed", { taskId: association.taskId, botId, err });
      });
    }
    return c.json({ association });
  } catch (error) {
    try {
      return storeErrorResponse(c, error);
    } catch (unhandled) {
      console.error("PUT internal task association error:", unhandled);
      return c.json({ error: "Failed to associate task conversation" }, 500);
    }
  }
});

internalTaskConversationRoutes.post("/internal/tasks/associations/resolve", async (c) => {
  try {
    const body = await jsonObject(c);
    if (!body) return c.json({ error: "Request body must be a JSON object" }, 400);
    if (!hasOnlyKeys(body, ["triggerMessageIds", "turnIds"])) {
      return c.json({ error: "Request body contains unsupported fields" }, 400);
    }
    const triggerBatch = dedupeIdentifierBatch(body.triggerMessageIds, isCanonicalUuid);
    const turnBatch = dedupeIdentifierBatch(body.turnIds, isCanonicalTurnId);
    if ("error" in triggerBatch) {
      return c.json({ error: `triggerMessageIds ${triggerBatch.error}` }, 400);
    }
    if ("error" in turnBatch) return c.json({ error: `turnIds ${turnBatch.error}` }, 400);
    if (triggerBatch.inputCount + turnBatch.inputCount > MAX_BATCH_INPUT_ITEMS) {
      return c.json({ error: `At most ${MAX_BATCH_INPUT_ITEMS} input identifiers are allowed` }, 400);
    }
    if (triggerBatch.values.length === 0 && turnBatch.values.length === 0) {
      return c.json({ error: "At least one triggerMessageId or turnId is required" }, 400);
    }
    if (triggerBatch.values.length + turnBatch.values.length > MAX_BATCH_IDS) {
      return c.json({ error: `At most ${MAX_BATCH_IDS} unique identifiers are allowed` }, 400);
    }
    return c.json(await resolveTaskAssociationsBatch({
      triggerMessageIds: triggerBatch.values,
      turnIds: turnBatch.values,
    }));
  } catch (error) {
    console.error("POST internal task association resolution error:", error);
    return c.json({ error: "Failed to resolve task associations" }, 500);
  }
});

internalTaskConversationRoutes.put(
  "/internal/tasks/:taskRef/associations/sessions/:sessionId/primary",
  async (c) => {
    const taskRef = validTaskRef(c);
    const sessionId = validSessionId(c);
    if (!taskRef || !sessionId) return c.json({ error: "Invalid task or session identifier" }, 400);
    try {
      return c.json({ association: await setPrimaryTaskSession(taskRef, sessionId) });
    } catch (error) {
      try {
        return storeErrorResponse(c, error);
      } catch (unhandled) {
        console.error("PUT internal primary association error:", unhandled);
        return c.json({ error: "Failed to set primary task conversation" }, 500);
      }
    }
  },
);

internalTaskConversationRoutes.delete(
  "/internal/tasks/:taskRef/associations/sessions/:sessionId",
  async (c) => {
    const taskRef = validTaskRef(c);
    const sessionId = validSessionId(c);
    if (!taskRef || !sessionId) return c.json({ error: "Invalid task or session identifier" }, 400);
    try {
      return c.json(await unlinkTaskSession(taskRef, sessionId));
    } catch (error) {
      try {
        return storeErrorResponse(c, error);
      } catch (unhandled) {
        console.error("DELETE internal session association error:", unhandled);
        return c.json({ error: "Failed to unlink task conversation" }, 500);
      }
    }
  },
);

internalTaskConversationRoutes.delete(
  "/internal/tasks/:taskRef/associations/sessions/:sessionId/turns/:triggerMessageId",
  async (c) => {
    const taskRef = validTaskRef(c);
    const sessionId = validSessionId(c);
    const triggerMessageId = c.req.param("triggerMessageId")?.trim();
    if (!taskRef || !sessionId || !triggerMessageId || !isCanonicalUuid(triggerMessageId)) {
      return c.json({ error: "Invalid task, session, or trigger message identifier" }, 400);
    }
    try {
      return c.json(await unlinkTaskTurn(taskRef, sessionId, triggerMessageId));
    } catch (error) {
      try {
        return storeErrorResponse(c, error);
      } catch (unhandled) {
        console.error("DELETE internal turn association error:", unhandled);
        return c.json({ error: "Failed to unlink task turn" }, 500);
      }
    }
  },
);
