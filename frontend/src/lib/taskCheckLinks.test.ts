import assert from "node:assert/strict";
import test from "node:test";
import { CHECK_LINKS_MAX, isAppRelativePath, parseCheckLinks, readCheckLinks } from "./taskCheckLinks";

test("app-relative paths stay on the current origin", () => {
  for (const path of ["/", "/tasks/board", "/ops/approvals?tab=operations", "/tasks/tasks/TASK-1#steps", "/a%20b"]) {
    assert.equal(isAppRelativePath(path), true, path);
  }
  for (const path of ["", "tasks", "//evil.example/x", "/\\evil.example", "https://x.example/", "javascript:alert(1)", "/a b", "/a\tb", "/a\nb",
    "/tasks/./board", "/tasks/../tools", "/..", "/a/%2e%2E/b", "/a/%2e", "/tasks​/board", "/tools‮/x", "/x﻿"]) {
    assert.equal(isAppRelativePath(path), false, JSON.stringify(path));
  }
});

test("parseCheckLinks trims and keeps exactly label, path, steps", () => {
  assert.deepEqual(parseCheckLinks([{ label: "  Board ", path: " /tasks/board ", steps: [" Open a task "] }]), {
    ok: true, links: [{ label: "Board", path: "/tasks/board", steps: ["Open a task"] }],
  });
  assert.deepEqual(parseCheckLinks([]), { ok: true, links: [] });
});

test("parseCheckLinks rejects bad shapes with a field-named error", () => {
  const bad: Array<[unknown, RegExp]> = [
    [null, /must be an array/],
    [[{ label: "x", path: "/x", steps: ["a"], url: "/x" }], /unknown fields: url/],
    [[{ label: "x", path: "/x", steps: ["a", "b", "c", "d", "e"] }], /1–4 short checks/],
    [[{ label: "x", path: "/x", steps: ["  "] }], /steps\[0\] must be a non-empty/],
    [[{ label: "x".repeat(121), path: "/x", steps: ["a"] }], /at most 120/],
    [Array.from({ length: CHECK_LINKS_MAX + 1 }, () => ({ label: "x", path: "/x", steps: ["a"] })), /at most 8 links/],
  ];
  for (const [value, error] of bad) {
    const result = parseCheckLinks(value);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, error);
  }
});

test("readCheckLinks drops malformed stored entries instead of failing the page", () => {
  assert.deepEqual(readCheckLinks(null), []);
  assert.deepEqual(readCheckLinks([{ label: "Board", path: "/tasks", steps: ["Look"] }, { label: "Bad", path: "https://x" }, 7]), [
    { label: "Board", path: "/tasks", steps: ["Look"] },
  ]);
});
