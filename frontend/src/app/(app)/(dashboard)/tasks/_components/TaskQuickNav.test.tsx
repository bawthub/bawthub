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
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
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
  assert.ok(button("Changed files") === null);
  const all = host.querySelector<HTMLButtonElement>('nav button[aria-label="All sections"]')!;
  const marker = body.current!.firstElementChild as HTMLElement;
  await act(async () => { marker.dataset.jumpPending = "*"; });
  assert.ok(all.disabled);
  await act(async () => { marker.dataset.jumpPending = "Changed files"; });
  assert.ok(!all.disabled);
  await act(async () => all.click());
  const menu = () => Array.from(document.querySelectorAll("body button"))
    .filter(node => !host.contains(node)).map(node => node.textContent);
  assert.deepEqual(menu().slice(0, 4), ["Top", "Description", "Changed filesLoading…", "What changedEmpty"]);
  await act(async () => { delete (body.current!.firstElementChild as HTMLElement).dataset.jumpPending; });
  assert.equal(menu().at(-1), "Changed filesEmpty");
  await act(async () => all.click());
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
