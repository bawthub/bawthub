import type { StepStatus } from "@/lib/wire/tasks";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentStep } from "@/app/tasks/api";
import TaskStepsSection, { RECENT_STEP_COUNT, visibleSteps } from "./TaskStepsSection";

function step(index: number, status: StepStatus = "COMPLETED", output: string | null = null): AgentStep {
  return {
    id: `step-${index}`, taskId: "task-1", orderIndex: index, title: `Step title ${index}`,
    status, type: "PLAN", output, filePath: null, startedAt: null, completedAt: null,
    createdAt: "2026-10-28T00:00:00.000Z", updatedAt: "2026-10-28T00:00:00.000Z",
  };
}

const steps = (count: number) => Array.from({ length: count }, (_, index) => step(index));

test("short lists show every step", () => {
  const all = steps(RECENT_STEP_COUNT + 1);
  assert.deepEqual(visibleSteps(all, false), { visible: all, hiddenCount: 0 });
});

test("long lists keep the recent steps and every open earlier step, in order", () => {
  const all = steps(12);
  all[1] = step(1, "PENDING");
  all[3] = step(3, "FAILED");
  all[4] = step(4, "RUNNING");
  all[5] = step(5, "SKIPPED");
  const { visible, hiddenCount } = visibleSteps(all, false);
  assert.deepEqual(visible.map((s) => s.orderIndex), [1, 3, 4, 7, 8, 9, 10, 11]);
  assert.equal(hiddenCount, 4);
  assert.equal(visibleSteps(all, true).visible.length, 12);
});

test("renders nothing for a task without steps", () => {
  assert.equal(renderToStaticMarkup(<TaskStepsSection steps={[]} />), "");
});

test("renders numbered steps with text status, a done count and a collapsed output toggle", () => {
  const all = [step(0, "COMPLETED", "## Finding\nDetails"), step(1, "PENDING"), step(2, "SKIPPED")];
  const html = renderToStaticMarkup(<TaskStepsSection steps={all} />);
  assert.match(html, /Steps/);
  assert.match(html, /2 of 3 done/);
  assert.match(html, /Step title 0/);
  assert.match(html, />Done</);
  assert.match(html, />Pending</);
  assert.match(html, />Skipped</);
  // Only the step with output is a toggle, and its output starts collapsed.
  assert.equal(html.match(/aria-expanded="false"/g)?.length, 1);
  assert.match(html, /aria-controls="task-step-output-step-0"/);
  // The controlled panel exists while collapsed (hidden, empty), so the reference resolves.
  assert.match(html, /<div id="task-step-output-step-0" hidden=""/);
  assert.doesNotMatch(html, /Details/);
});

test("offers the earlier steps it folded away", () => {
  const html = renderToStaticMarkup(<TaskStepsSection steps={steps(9)} />);
  assert.match(html, /Show 4 earlier steps/);
  assert.doesNotMatch(html, /Step title 3</);
  assert.match(html, /Step title 4</);
});

test("closed tasks fold the whole work log, including leftover pending and failed steps", () => {
  const all = [step(0, "PENDING", "Retained receipt"), step(1, "FAILED"), step(2)];
  const original = structuredClone(all);
  const html = renderToStaticMarkup(<TaskStepsSection steps={all} closedTask />);
  assert.match(html, /Work log: 3 steps/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Step title|Retained receipt|>Pending<|>Failed</);
  assert.deepEqual(all, original);
  assert.match(renderToStaticMarkup(<TaskStepsSection steps={[step(0)]} closedTask />), /Work log: 1 step</);
});
