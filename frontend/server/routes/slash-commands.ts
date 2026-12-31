import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";
import { applyOnce } from "../lib/dataChanges/applyOnce";
import { BUILT_IN_SLASH_COMMANDS_CHANGE, moveBuiltInSlashCommands } from "../lib/dataChanges/builtInSlashCommands";
import { findAppAction, isAppActionId } from "@/lib/appActions";
import { builtInActionId, type SavedSlashCommands, type SlashCommandRecord } from "@/lib/slashCommandRecords";

/**
 * Saved slash commands. The built-ins live in code (src/lib/appActions.ts) and
 * are merged in by the client (src/lib/slashCommands.ts); this stores the
 * user's own commands and which built-ins they removed. A built-in is
 * addressed as `builtin:<action id>`: changing one saves a copy and retires
 * the original together, deleting one only retires it (TASK-4896).
 */

/** Normalize an optional app-action binding: null/"" clears it; unknown ids are invalid. */
function parseActionId(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: null };
  return isAppActionId(raw) ? { ok: true, value: raw } : { ok: false };
}

/**
 * A command runs exactly one thing: a prompt template or an app action. Checked on the
 * effective row (stored values merged with the patch) so a hidden prompt can't sit
 * behind an action and resurface when the action is cleared (TASK-1694 r1). PUT runs
 * it under a row lock in the same transaction as the write (r2: racing PUTs).
 */
export function bindingError(effective: { template: string; actionId: string | null }): string | null {
  const hasPrompt = effective.template.trim().length > 0;
  if (effective.actionId && hasPrompt) return "A command runs either a prompt or an action, not both; clear the template";
  if (!effective.actionId && !hasPrompt) return "template or action is required";
  return null;
}

function normalizeTrigger(raw: unknown): string {
  return String(raw ?? "").trim().replace(/^\/+/, "").split(/\s+/)[0] ?? "";
}

/** The slice of Prisma this router uses; injectable for route tests. */
export type SlashCommandDb = Pick<typeof prisma, "slashCommand" | "removedSlashCommand" | "$transaction">;

const nextSortOrder = async (tx: Pick<SlashCommandDb, "slashCommand">) =>
  ((await tx.slashCommand.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1) + 1;

/** The columns of a new command, or why it can't be saved. */
function newCommand(body: Record<string, unknown>) {
  const trigger = normalizeTrigger(body.trigger);
  const template = String(body.template ?? "").trim();
  if (!trigger) return { error: "trigger is required" };
  const actionId = parseActionId(body.actionId);
  if (!actionId.ok) return { error: "Unknown action" };
  const invalid = bindingError({ template, actionId: actionId.value });
  if (invalid) return { error: invalid };
  return {
    data: {
      trigger,
      title: String(body.title ?? trigger).trim() || trigger,
      description: String(body.description ?? "").trim(),
      template,
      promptShort: body.promptShort ? String(body.promptShort).trim() : null,
      color: String(body.color ?? "text-white/70").trim() || "text-white/70",
      icon: String(body.icon ?? "Sparkles").trim() || "Sparkles",
      args: Array.isArray(body.args) && body.args.length ? body.args : undefined,
      actionId: actionId.value,
    },
  };
}

const retire = (tx: Pick<SlashCommandDb, "removedSlashCommand">, actionId: string) =>
  tx.removedSlashCommand.createMany({ data: [{ actionId }], skipDuplicates: true });

/** Lists read before the built-ins moved to code would show two of each. */
const builtInsMoved = () => applyOnce(BUILT_IN_SLASH_COMMANDS_CHANGE, moveBuiltInSlashCommands);

export function createSlashCommandRoutes(db: SlashCommandDb = prisma, ready: () => Promise<void> = builtInsMoved) {
  const routes = new Hono<AppEnv>();
  // Before a write too: a first saved row would make an untouched list look used.
  routes.use("/api/preferences/slash-commands/*", async (c, next) => {
    try {
      await ready();
    } catch (err) {
      console.error("slash commands: one-time change failed:", err);
      return c.json({ error: "Slash commands aren't ready yet. Try again." }, 503);
    }
    await next();
  });

  // GET — the saved commands, and the built-ins that are gone.
  routes.get("/api/preferences/slash-commands", async (c) => {
    try {
      const [commands, removed] = await Promise.all([
        db.slashCommand.findMany({ orderBy: [{ sortOrder: "asc" }, { trigger: "asc" }] }),
        db.removedSlashCommand.findMany({ select: { actionId: true } }),
      ]);
      return c.json({ commands: commands as unknown as SlashCommandRecord[], removed: removed.map((row) => row.actionId) } satisfies SavedSlashCommands);
    } catch (err) {
      console.error("GET /api/preferences/slash-commands error:", err);
      return c.json({ error: "Failed to load slash commands" }, 500);
    }
  });

  // POST — create a command.
  routes.post("/api/preferences/slash-commands", async (c) => {
    try {
      const body = await c.req.json();
      const parsed = newCommand(body);
      if (parsed.error !== undefined) return c.json({ error: parsed.error }, 400);
      const command = await db.slashCommand.create({ data: { ...parsed.data, sortOrder: await nextSortOrder(db) } });
      return c.json(command, 201);
    } catch (err: unknown) {
      if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
        return c.json({ error: "A command with that trigger already exists" }, 409);
      }
      console.error("POST /api/preferences/slash-commands error:", err);
      return c.json({ error: "Failed to create slash command" }, 500);
    }
  });

  // PUT — update a command by id. A built-in becomes a saved command.
  routes.put("/api/preferences/slash-commands/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return c.json({ error: "Expected a JSON object" }, 400);
      }
      const builtIn = builtInActionId(id);
      if (builtIn !== null) {
        if (!isAppActionId(builtIn)) return c.json({ error: "Command not found" }, 404);
        // The editor doesn't send argument hints; a prompt copy keeps the built-in's.
        const parsed = newCommand({ args: body.actionId ? undefined : findAppAction(builtIn)?.command?.args, ...body });
        if (parsed.error !== undefined) return c.json({ error: parsed.error }, 400);
        const command = await db.$transaction(async (tx) => {
          await retire(tx, builtIn);
          return tx.slashCommand.create({ data: { ...parsed.data, sortOrder: await nextSortOrder(tx) } });
        });
        return c.json(command);
      }
      const data: Record<string, unknown> = {};
      if (body.trigger !== undefined) {
        const trigger = normalizeTrigger(body.trigger);
        if (!trigger) return c.json({ error: "trigger is required" }, 400);
        data.trigger = trigger;
      }
      if (body.title !== undefined) data.title = String(body.title).trim();
      if (body.description !== undefined) data.description = String(body.description).trim();
      if (body.template !== undefined) data.template = String(body.template);
      if (body.promptShort !== undefined) data.promptShort = body.promptShort ? String(body.promptShort).trim() : null;
      if (body.color !== undefined) data.color = String(body.color).trim() || "text-white/70";
      if (body.icon !== undefined) data.icon = String(body.icon).trim() || "Sparkles";
      if (body.args !== undefined) data.args = Array.isArray(body.args) && body.args.length ? body.args : null;
      if (body.sortOrder !== undefined) data.sortOrder = Number(body.sortOrder);
      if (body.actionId !== undefined) {
        const actionId = parseActionId(body.actionId);
        if (!actionId.ok) return c.json({ error: "Unknown action" }, 400);
        data.actionId = actionId.value;
      }
      // The binding check and the write share one transaction holding the row lock,
      // so racing partial PUTs serialize: each re-checks the row the previous one left.
      const touchesBinding = data.template !== undefined || data.actionId !== undefined;
      const outcome = await db.$transaction(async (tx) => {
        if (touchesBinding) {
          const [stored] = await tx.$queryRaw<Array<{ template: string; actionId: string | null }>>`
            SELECT "template", "actionId" FROM "SlashCommand" WHERE "id" = ${id} FOR UPDATE`;
          if (!stored) return { status: 404 as const, error: "Command not found" };
          const invalid = bindingError({
            template: data.template !== undefined ? (data.template as string) : stored.template,
            actionId: data.actionId !== undefined ? (data.actionId as string | null) : stored.actionId,
          });
          if (invalid) return { status: 400 as const, error: invalid };
        }
        return { command: await tx.slashCommand.update({ where: { id }, data }) };
      });
      if ("error" in outcome) return c.json({ error: outcome.error }, outcome.status);
      const { command } = outcome;
      return c.json(command);
    } catch (err: unknown) {
      if (err && typeof err === "object" && "code" in err) {
        const code = (err as { code: string }).code;
        if (code === "P2025") return c.json({ error: "Command not found" }, 404);
        if (code === "P2002") return c.json({ error: "A command with that trigger already exists" }, 409);
      }
      console.error("PUT /api/preferences/slash-commands error:", err);
      return c.json({ error: "Failed to update slash command" }, 500);
    }
  });

  // DELETE — remove a command by id. A built-in stays gone.
  routes.delete("/api/preferences/slash-commands/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const builtIn = builtInActionId(id);
      if (builtIn !== null) {
        if (!isAppActionId(builtIn)) return c.json({ error: "Command not found" }, 404);
        await retire(db, builtIn);
        return c.json({ deleted: true });
      }
      await db.slashCommand.delete({ where: { id } });
      return c.json({ deleted: true });
    } catch (err: unknown) {
      if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
        return c.json({ error: "Command not found" }, 404);
      }
      console.error("DELETE /api/preferences/slash-commands error:", err);
      return c.json({ error: "Failed to delete slash command" }, 500);
    }
  });

  return routes;
}

export const slashCommandRoutes = createSlashCommandRoutes();
