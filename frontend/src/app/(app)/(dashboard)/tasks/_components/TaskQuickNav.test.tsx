import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import type { AgentTask } from "@/app/tasks/api";
import TaskHistoryDisclosure from "./TaskHistoryDisclosure";
import TaskQuickNav, { sectionOrder } from "./TaskQuickNav";

test("closed cards move conversations ahead of the description without duplicating them", () => {
  const closed = sectionOrder(true);
  assert.equal(new Set(closed).size, closed.length);
  assert.deepEqual(closed.slice(0, 6), ["Top", "What changed", "Conversations", "checks", "Attachments", "Description"]);
  assert.deepEqual(sectionOrder(false).slice(-2), ["Conversations", "Changed files"]);
});

test("jump opens folded content, returns to Top and follows late section data", async (t) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  const body = createRef<HTMLDivElement>();
  const task = { status: "COMPLETED" } as AgentTask;
  await act(async () => root.render(<>
    <TaskQuickNav body={body} task={task} />
    <div ref={body}><TaskHistoryDisclosure jump="Description" label="Description"><p>Details</p></TaskHistoryDisclosure></div>
  </>));
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`nav button[title="${name}"]`)!;
  assert.equal(button("Changed files").disabled, true);
  const description = body.current!.firstElementChild!;
  description.getBoundingClientRect = () => new window.DOMRect(0, 310, 300, 40);
  await act(async () => button("Description").click());
  assert.equal(body.current!.scrollTop, 298);
  assert.equal(button("Description").getAttribute("aria-current"), "location");
  assert.equal(description.querySelector("p")?.textContent, "Details");
  await act(async () => button("Description").click());
  assert.ok(description.querySelector("p"));
  await act(async () => button("Top").click());
  assert.equal(body.current!.scrollTop, 0);
  const files = document.createElement("section");
  files.dataset.taskJump = "Changed files";
  await act(async () => { body.current!.append(files); await new Promise(resolve => setTimeout(resolve, 10)); });
  assert.equal(button("Changed files").disabled, false);
});
