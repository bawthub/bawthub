/**
 * Unraid container groups: Prisma CRUD.
 * Split from docker-unraid.ts (TASK-1169); registered in its original order.
 */

import type { Hono } from "hono";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";

export function registerUnraidContainerGroupRoutes(app: Hono<AppEnv>): void {
  // ═══════════════════════════════════════════════════════════════════════
  // UNRAID CONTAINER GROUPS — CRUD
  // ═══════════════════════════════════════════════════════════════════════
  app.get("/api/unraid/container-groups", async (c) => {
    try {
      const data = await prisma.unraidContainerGroup.findMany({
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      });
      return c.json({ data });
    } catch (error) {
      console.error("Failed to load Unraid container groups:", error);
      return c.json(
        { error: "Failed to load container groups" },
        500,
      );
    }
  });

  app.post(
    "/api/unraid/container-groups",
    async (c) => {
      try {
        const body = await c.req.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return c.json({ error: "Expected a JSON object" }, 400);
        }
        const name =
          typeof body?.name === "string" ? body.name.trim() : "";
        if (!name) {
          return c.json({ error: "name is required" }, 400);
        }

        const currentMax =
          await prisma.unraidContainerGroup.aggregate({
            _max: { sortOrder: true },
          });

        const created = await prisma.unraidContainerGroup.create({
          data: {
            name,
            sortOrder: (currentMax._max.sortOrder || 0) + 1,
          },
        });

        return c.json({ data: created });
      } catch (error) {
        console.error(
          "Failed to create Unraid container group:",
          error,
        );
        return c.json(
          { error: "Failed to create container group" },
          500,
        );
      }
    },
  );

  app.patch(
    "/api/unraid/container-groups",
    async (c) => {
      try {
        const body = await c.req.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return c.json({ error: "Expected a JSON object" }, 400);
        }
        const id =
          typeof body?.id === "string" ? body.id : "";
        if (!id) {
          return c.json({ error: "id is required" }, 400);
        }

        const updated = await prisma.unraidContainerGroup.update({
          where: { id },
          data: {
            ...(typeof body.name === "string"
              ? { name: body.name.trim() || body.name }
              : {}),
            ...(typeof body.sortOrder === "number"
              ? { sortOrder: body.sortOrder }
              : {}),
          },
        });

        return c.json({ data: updated });
      } catch (error) {
        console.error(
          "Failed to update Unraid container group:",
          error,
        );
        return c.json(
          { error: "Failed to update container group" },
          500,
        );
      }
    },
  );

  app.delete(
    "/api/unraid/container-groups",
    async (c) => {
      try {
        const id = c.req.query("id");
        if (!id) {
          return c.json({ error: "id is required" }, 400);
        }

        await prisma.unraidContainer.updateMany({
          where: { groupId: id },
          data: { groupId: null },
        });

        await prisma.unraidContainerGroup.delete({
          where: { id },
        });

        return c.json({ ok: true });
      } catch (error) {
        console.error(
          "Failed to delete Unraid container group:",
          error,
        );
        return c.json(
          { error: "Failed to delete container group" },
          500,
        );
      }
    },
  );
}
