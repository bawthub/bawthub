/** GET /api/outside-ai: the outside companies whose AI this server uses (TASK-4766). Any signed-in person may read it. */
import { Hono } from "hono";
import { OUTSIDE_AI_API } from "@/lib/outsideAi";
import type { AppEnv } from "../lib/env";
import { llmUnavailable } from "../lib/llmFetch";
import { readOutsideAi } from "../lib/outsideAi";

export const outsideAiRoutes = new Hono<AppEnv>();

outsideAiRoutes.get(OUTSIDE_AI_API, async (c) => {
  try {
    const companies = await readOutsideAi();
    // The app takes a 404 as "nothing to ask about", as on a BawtHub without this route.
    if (!companies) return c.json({ error: "This server has no list", code: "no_list" }, 404);
    c.header("Cache-Control", "no-store");
    return c.json({ companies });
  } catch (err) {
    return llmUnavailable(c, err);
  }
});
