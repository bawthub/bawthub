import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { adminOutcome, decisionError, fieldText, noAnswer, requestData } from "./adminRequest";
import type { PendingApproval } from "./useChatStore";

let admin = true;
mock.module("@/lib/useIsAdmin", { namedExports: { useAdminCheck: () => ({ checked: true, verifiedAdmin: admin }) } });
const loss = { kind: "irreversible", action: "Delete messages", target: "Whole conversation", consequence: "Gone for good" };
async function show(effect: unknown, verified = true) {
  admin = verified;
  const { AdminRequestCard } = await import("./AdminRequestCard");
  const decisions: string[] = [];
  const pending = { toolName: "admin_change", label: "A harmless label", effect,
    arguments: { method: "POST", path: "/v1/messages?tag=a&tag=b", body: { script: "<u>plain</u>\nnext" } } } as PendingApproval;
  const { host } = await mountTest(<AdminRequestCard pending={pending} bot="Sample" busy={false} failed={null} decide={d => decisions.push(d)} />);
  const press = async (name: string) => {
    const node = [...host.querySelectorAll("button")].find(b => b.textContent === name);
    assert.ok(node);
    await act(async () => node.click());
  };
  return { host, decisions, press };
}

test("review and back do not decide; only the named button approves", async () => {
  const { host, decisions, press } = await show(loss);
  assert.ok(host.querySelector("u") === null);
  assert.deepEqual([...host.querySelectorAll("dd")].map(d => d.textContent), ["a", "b", "<u>plain</u>\nnext"]);
  await press("Review deletion");
  assert.equal(document.activeElement?.textContent, "Go back");
  assert.match(host.textContent!, /Whole conversation.*Gone for good/);
  await press("Go back");
  await press("Review deletion");
  assert.deepEqual(decisions, []);
  await press("Delete messages");
  assert.deepEqual(decisions, []);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
  await press("Delete messages");
  assert.deepEqual(decisions, ["approve"]);
});

test("unknown effects and incomplete loss descriptions cannot be approved", async () => {
  for (const effect of [null, { ...loss, target: "" }]) {
    const { decisions, press } = await show(effect);
    await press("Approve once");
    await press("Not now");
    assert.deepEqual(decisions, ["deny"]);
  }
});

test("member sees no decision controls", async () => {
  const { host } = await show(loss, false);
  assert.ok(host.querySelector("button") === null);
});

test("one read and one change use the existing approve decision", async () => {
  for (const kind of ["read", "change"]) {
    const { press, decisions } = await show({ kind });
    await press(kind === "read" ? "Allow once" : "Approve once");
    assert.deepEqual(decisions, ["approve"]);
  }
});

test("every settings preview cut preserves the leading HTTP outcome", () => {
  const preferences = Object.fromEntries(Array.from({ length: 32 }, (_, i) =>
    [`preference_${i}`, { enabled: true, speed: 1.05, voice: "sample", volume: null }]));
  for (const code of [200, 400]) {
    const full = JSON.stringify({ http_status: code, result: { preferences }, status: code === 200 ? "done" : "failed" });
    const expected = code === 200 ? "Done" : "That didn’t work (HTTP 400).";
    for (let end = full.indexOf(",") + 1; end <= full.length; end++) {
      assert.equal(adminOutcome(full.slice(0, end)), expected, `${code} at ${end}`);
    }
  }
  assert.equal(adminOutcome('{"result":{"http_status":200,"prefer'), noAnswer);
});

test("history preview and MCP content keep the actual outcome", () => {
  const full = JSON.stringify({ http_status: 200, result: { data: "a".repeat(12000) }, status: "done" });
  assert.equal(adminOutcome(full.slice(0, 2000)), "Done");
  assert.equal(adminOutcome([{ type: "text", text: full }]), "Done");
  assert.equal(adminOutcome(null, "cancelled"), "No longer needed");
  assert.match(adminOutcome({ http_status: 400, result: { detail: "Check address" } }), /Check address/);
});

test("gateway errors, reads, refusals and declines are distinct", () => {
  for (const http_status of [502, 503, 504]) {
    const reply = { status: "failed", http_status };
    assert.equal(adminOutcome(reply), noAnswer);
    assert.match(adminOutcome(reply, "approved", { method: "GET" }), /hasn’t received/);
  }
  assert.match(decisionError("deny", Error(), loss), /decline/);
  assert.equal(decisionError("approve", Object.assign(Error("admin_required"), { status: 403 }), loss), "admin_required");
  assert.equal(decisionError("approve", Error(), loss), noAnswer);
  assert.equal(fieldText("a\u202e\u200bb"), "a\\u202e\\u200bb");
  assert.notEqual(fieldText(null), fieldText("null"));
});

test("an approved decision alone does not establish success", () => {
  assert.equal(adminOutcome(undefined, "approved"), noAnswer);
  assert.equal(adminOutcome({ status: "failed", error: "timeout" }), noAnswer);
  assert.equal(adminOutcome({ status: "done" }), "Done");
  assert.match(adminOutcome({ status: "failed", http_status: 400 }), /400/);
  assert.equal(requestData({ method: "POST", path: "/api/system/updates/upgrade" })?.update, true);
});
