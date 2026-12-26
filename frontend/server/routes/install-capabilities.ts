import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { installCapabilities } from "../lib/installCapabilities";

export const installCapabilitiesRoutes = new Hono<AppEnv>();

installCapabilitiesRoutes.get("/api/system/capabilities", async (c) =>
  c.json(await installCapabilities(), 200, { "Cache-Control": "no-store" }),
);
