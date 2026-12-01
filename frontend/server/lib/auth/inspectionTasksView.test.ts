import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { renderInspectionTasks } from "./inspectionTasksView";

test("task snapshot is a standalone document with only static styling and escaped rows", () => {
  const page = renderInspectionTasks([{
    shortId: "TASK-1",
    title: '<img src="https://fixture.invalid/image"> & more',
    status: "IN_PROGRESS",
    priority: "HIGH",
  }]);
  assert.match(page, /<h1>Tasks<\/h1>/);
  assert.match(page, /&lt;img src=&quot;https:\/\/fixture\.invalid\/image&quot;&gt; &amp; more/);
  assert.match(page, /<dd>In Progress<\/dd>/);
  assert.match(page, /<dd>High<\/dd>/);
  assert.doesNotMatch(page, /<(?:a|script|iframe|img|link|form|button)\b/i);
  const style = page.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  assert.ok(style);
  assert.doesNotMatch(style, /url\(|@import/i);
  const hash = createHash("sha256").update(style).digest("base64");
  assert.ok(page.includes(`default-src &#39;none&#39;; style-src &#39;sha256-${hash}&#39;`));
});

test("empty task snapshot explains that there are no linked tasks", () => {
  const page = renderInspectionTasks([]);
  assert.match(page, /No linked tasks to show/);
  assert.doesNotMatch(page, /<ul\b/);
});
