/**
 * What a bug report says about this install (TASK-4919).
 *
 * GET /api/bug-reports/host → {version, platform, install}, as in the report itself
 *
 * llm-bawt runs from its own image, so BawtHub's version has to come from here.
 */

import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { computerAccessClient } from "../lib/auth/computerAccess";
import type { LlmServiceReply } from "../lib/auth/llmServiceClient";
import { kernelHost } from "../lib/kernelHost";
import { releaseInfo } from "../lib/releaseInfo";
import { noStore } from "../lib/systemRoutes";
import { parseComputerAccess } from "@/lib/computerAccess";
import type { ReportHost } from "@/lib/bugReports";

/** The computer's own system. Containers are Linux wherever they run, so that is the answer when nobody can say. */
async function system(read: () => Promise<LlmServiceReply>): Promise<string> {
  try {
    const known = parseComputerAccess((await read()).body)?.host?.system;
    if (known) return known;
  } catch (err) {
    console.error(`[bug-reports] couldn't ask what computer this is: ${err instanceof Error ? err.message : err}`);
  }
  return kernelHost?.system ?? "linux";
}

export function createBugReportHostRoutes(
  read: () => Promise<LlmServiceReply> = computerAccessClient.read, version: () => string | undefined = () => releaseInfo()?.version,
) {
  const routes = new Hono<AppEnv>();
  routes.get("/api/bug-reports/host", async (c) => {
    noStore(c);
    return c.json<ReportHost>({
      version: version()?.replace(/^v/, "") || "dev",
      platform: `${await system(read)}-${process.arch}`,
      install: "docker",
    });
  });
  return routes;
}

export const bugReportHostRoutes = createBugReportHostRoutes();
