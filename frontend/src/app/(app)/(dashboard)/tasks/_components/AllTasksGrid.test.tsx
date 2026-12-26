import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import { countByStatus } from "@/app/tasks/taskStatus";
import type { TaskPriority, TaskStatus } from "@/app/tasks/api";
import { BotCell, comparePriority, compareStatus } from "./AllTasksTable";
import { sortRows } from "./AllTasksMobileList";
import type { AllTasksRow } from "./useTasksGrid";

type Props = ComponentProps<typeof BotCell>;

const context = {
  botBySlug: new Map([["helper", { slug: "helper", name: "Helper Bot", avatar: "🔧" }]]),
  colorMap: {},
  openTask: () => {},
} as unknown as Props["context"];

const cell = (field: string, data: object) => {
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <BotCell data={data as Props["data"]} colDef={{ field } as Props["colDef"]} context={context} />
    </QueryClientProvider>,
  );
  client.clear(); // cached queries hold cleanup timers that keep the process alive
  return html;
};

test("a bot whose name differs from its slug keeps its icon and isn't called deleted", () => {
  for (const html of [
    cell("agentBotId", { agentBotId: "helper", status: "QUEUED" }),
    cell("project.agentBotId", { agentBotId: null, project: { agentBotId: "helper" } }),
  ]) {
    assert.match(html, /Helper Bot/);
    assert.match(html, /🔧/);
    assert.doesNotMatch(html, /deleted/);
  }
});

test("an owner missing from the bot list still reads as deleted", () => {
  assert.match(cell("agentBotId", { agentBotId: "gone", status: "QUEUED" }), /gone.*\(deleted\)/);
});

test("status and priority sort by the shared order, in the table and on phones", () => {
  const priorities: TaskPriority[] = ["LOW", "NONE", "URGENT", "MEDIUM", "HIGH"];
  assert.deepEqual([...priorities].sort(comparePriority), ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"]);
  const statuses: TaskStatus[] = ["COMPLETED", "BLOCKED", "WAITING", "QUEUED", "REVIEW", "IN_PROGRESS"];
  const expected = ["QUEUED", "IN_PROGRESS", "WAITING", "REVIEW", "BLOCKED", "COMPLETED"];
  assert.deepEqual([...statuses].sort(compareStatus), expected);
  const rows = statuses.map((status) => ({ status, updatedAt: "2026-01-01T00:00:00Z" }) as AllTasksRow);
  assert.deepEqual(sortRows(rows, "status").map((row) => row.status), expected);
});

test("a project's chips cover every status its tasks are in, except deleted", () => {
  const tasks = (["BUG", "WAITING", "BLOCKED", "WAITING", "DELETED"] as TaskStatus[]).map((status) => ({ status }));
  assert.deepEqual(countByStatus(tasks), [{ status: "WAITING", count: 2 }, { status: "BLOCKED", count: 1 }, { status: "BUG", count: 1 }]);
});
