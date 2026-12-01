import assert from "node:assert/strict";
import test from "node:test";
import { OUTCOME_SPEC_CLAUSE } from "@/lib/taskOutcome";
import { loadPlanningTemplate, PLANNING_PROMPT_KEY, renderPlanningMessage } from "./planningPrompt";

test("planning prompt renders the registry body, not a built-in copy", async () => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ body: "REGISTRY {{project_name}}\n{{task_lines}}\n{{outcome_spec_clause}}\n{{project_context}} {taskUrl}" }));
  }) as unknown as typeof fetch;
  const template = await loadPlanningTemplate("http://llm/", { fetchImpl, now: () => 1e15 });
  assert.deepEqual(urls, [`http://llm/v1/prompts/${PLANNING_PROMPT_KEY}?scope_type=global`]);
  const msg = renderPlanningMessage(template!, { projectName: "Proj", taskLines: "1. T {x}", projectContext: null });
  assert.equal(msg, `REGISTRY Proj\n1. T {x}\n${OUTCOME_SPEC_CLAUSE}\n(none) {taskUrl}`);
});

test("planning prompt returns null when the registry is unavailable, so the cron claims nothing", async () => {
  const fetchImpl = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
  assert.equal(await loadPlanningTemplate("http://down", { fetchImpl, now: () => 2e15 }), null);
});
