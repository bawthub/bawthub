import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";
import { isReservedSlashTrigger } from "@/lib/reservedSlashTriggers";
import { isAppActionId } from "@/lib/appActions";

/**
 * Slash-command CRUD — runtime-editable chat commands (add-on-demand).
 *
 * Mounted under the frontend-owned `/api/preferences/*` prefix so it needs no
 * new Traefik rule. The table is seeded once from DEFAULT_COMMANDS (the former
 * hardcoded array); the client keeps the same defaults as an offline fallback.
 */

interface DefaultCmd {
  trigger: string;
  title: string;
  description: string;
  template: string;
  promptShort?: string;
  color: string;
  icon: string;
  args?: Array<{ name: string; placeholder: string; required: boolean }>;
  sortOrder: number;
}

// Kept in sync with the client fallback in src/lib/slashCommands.ts.
const DEFAULT_COMMANDS: DefaultCmd[] = [
  {
    trigger: "tail", title: "Tail recent",
    description: "Pull your last messages back into context",
    template: "self tail", color: "text-cyan-300", icon: "History", sortOrder: 0,
  },
  {
    trigger: "recap", title: "Recap",
    description: "Summarize recent history into a cold-start briefing",
    template: "self recap", color: "text-amber-300", icon: "Sparkles", sortOrder: 1,
  },
  {
    trigger: "fwd", title: "Forward to bot",
    description: "Forward your last N messages to another bot",
    template: "self fwd ", color: "text-violet-300", icon: "Forward", sortOrder: 2,
    args: [
      { name: "bot", placeholder: "<bot>", required: true },
      { name: "N", placeholder: "<N>", required: true },
    ],
  },
  {
    trigger: "new", title: "New chat",
    // TASK-3395: an optional leading size sets how much raw history carries over.
    description: "Start a fresh session. Add 1h, 90m or 30k to carry that much recent history",
    template: "/new", color: "text-emerald-300", icon: "Plus", sortOrder: 3,
  },
];

function reservedTriggerError(trigger: string): string {
  return `/${trigger} is built in and can't be used for a custom command`;
}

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
export type SlashCommandDb = Pick<typeof prisma, "slashCommand" | "$transaction">;

async function seedIfEmpty(db: SlashCommandDb) {
  const count = await db.slashCommand.count();
  if (count > 0) return;
  await db.slashCommand.createMany({
    data: DEFAULT_COMMANDS.map((d) => ({ ...d, args: d.args ?? undefined })),
    skipDuplicates: true,
  });
}

export function createSlashCommandRoutes(db: SlashCommandDb = prisma) {
  const routes = new Hono<AppEnv>();
  let seed: Promise<void> | undefined;
  const ensureSeeded = () => {
    seed ??= seedIfEmpty(db).catch((error) => { seed = undefined; throw error; });
    return seed;
  };

  // GET — list all commands (seeds defaults on first call).
  routes.get("/api/preferences/slash-commands", async (c) => {
    try {
      await ensureSeeded();
      const commands = await db.slashCommand.findMany({
        orderBy: [{ sortOrder: "asc" }, { trigger: "asc" }],
      });
      return c.json({ commands });
    } catch (err) {
      console.error("GET /api/preferences/slash-commands error:", err);
      return c.json({ error: "Failed to load slash commands" }, 500);
    }
  });

  // POST — create a command.
  routes.post("/api/preferences/slash-commands", async (c) => {
    try {
      const body = await c.req.json();
      const trigger = normalizeTrigger(body.trigger);
      const template = String(body.template ?? "").trim();
      if (!trigger) return c.json({ error: "trigger is required" }, 400);
      if (isReservedSlashTrigger(trigger)) return c.json({ error: reservedTriggerError(trigger) }, 400);
      const actionId = parseActionId(body.actionId);
      if (!actionId.ok) return c.json({ error: "Unknown action" }, 400);
      const invalid = bindingError({ template, actionId: actionId.value });
      if (invalid) return c.json({ error: invalid }, 400);
      const max = await db.slashCommand.aggregate({ _max: { sortOrder: true } });
      const command = await db.slashCommand.create({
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
          sortOrder: (max._max.sortOrder ?? -1) + 1,
        },
      });
      return c.json(command, 201);
    } catch (err: unknown) {
      if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
        return c.json({ error: "A command with that trigger already exists" }, 409);
      }
      console.error("POST /api/preferences/slash-commands error:", err);
      return c.json({ error: "Failed to create slash command" }, 500);
    }
  });

  // PUT — update a command by id.
  routes.put("/api/preferences/slash-commands/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return c.json({ error: "Expected a JSON object" }, 400);
      }
      const data: Record<string, unknown> = {};
      if (body.trigger !== undefined) {
        const trigger = normalizeTrigger(body.trigger);
        if (!trigger) return c.json({ error: "trigger is required" }, 400);
        if (isReservedSlashTrigger(trigger)) return c.json({ error: reservedTriggerError(trigger) }, 400);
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

  // DELETE — remove a command by id.
  routes.delete("/api/preferences/slash-commands/:id", async (c) => {
    try {
      const id = c.req.param("id");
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
