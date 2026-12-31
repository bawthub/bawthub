import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { freezesShownAt, type SystemFreeze, type SystemFreezeStatus } from "@/lib/systemGate";
import { freezeLocksMessaging, SystemFreezeRowView } from "./SystemFreezeRow";
import { SystemFreezePanelView } from "../(app)/(dashboard)/tools/approvals/_components/SystemFreezePanel";

const now = Date.parse("2026-10-26T12:00:00Z");
const freeze = (patch: Partial<SystemFreeze> = {}): SystemFreeze => ({
  gateId: 7, actor: "operator-1", reason: "deploy window", scope: { allAgents: true, bots: [], backends: [] },
  createdAt: "2026-10-26T11:58:00Z", expiresAt: "2026-10-26T12:05:00Z", mine: false, admitUser: false, ...patch,
});
const status = (patch: Partial<SystemFreezeStatus> = {}): SystemFreezeStatus => ({
  frozen: true, freezes: [freeze()], supported: true, maxTtlSeconds: 43_200, canManage: false, signInAt: "here", ...patch,
});

const banner = (value: SystemFreezeStatus | undefined) => renderToStaticMarkup(
  <MemoryRouter><SystemFreezeRowView status={value} formatTime={(iso) => `T(${iso})`} /></MemoryRouter>,
);

const panel = (value: SystemFreezeStatus | undefined, extra: { error?: string; actionError?: string } = {}) => renderToStaticMarkup(
  <SystemFreezePanelView status={value} error={extra.error ?? null} now={now} busy={false}
    actionError={extra.actionError ?? null} onFreeze={async () => undefined} onThaw={() => undefined} />,
);

test("row: who, why and when it lifts; nothing when not frozen or unavailable", () => {
  const html = banner(status());
  assert.match(html, /data-system-freeze-row/);
  assert.match(html, /System frozen/);
  assert.match(html, /operator-1/);
  assert.match(html, /deploy window/);
  assert.match(html, /until T\(2026-10-26T12:05:00Z\)/);
  assert.doesNotMatch(html, /❌/);
  assert.equal(banner(undefined), "");
  assert.equal(banner(status({ frozen: false, freezes: [] })), "");
});

test("row: lifting happens in the row, or it offers sign-in; in-the-room freezes are labelled", () => {
  // TASK-2854: a picked user is offered sign-in right here, never a dead link.
  const signedOut = banner(status());
  assert.match(signedOut, />Sign in to lift</);
  assert.doesNotMatch(signedOut, /href=/);
  // Your own freeze lifts directly; someone else's asks to confirm first.
  assert.match(banner(status({ canManage: true, freezes: [freeze({ mine: true })] })), />Lift</);
  const foreign = banner(status({ canManage: true }));
  assert.match(foreign, />Lift</);
  assert.doesNotMatch(foreign, /Override/);
  // A site that can't verify anyone sends them to the manage page on one that
  // can, never a sign-in that would leave them unable to lift.
  const away = banner(status({ signInAt: "https://manage.example.com/ops/approvals?tab=operations" }));
  assert.doesNotMatch(away, /Sign in to lift/);
  assert.match(away, /href="https:\/\/manage\.example\.com\/ops\/approvals\?tab=operations"/);
  assert.match(away, /target="_blank"/);
  assert.match(away, /at manage\.example\.com/);
  const nowhere = banner(status({ signInAt: null }));
  assert.doesNotMatch(nowhere, /Sign in to lift|href=/);
  assert.match(nowhere, /Can(&#x27;|')t lift here/);
  const room = banner(status({ freezes: [freeze({ admitUser: true })] }));
  assert.match(room, /In the room/);
  assert.match(room, /data-in-room/);
});

test("row: the longest freeze leads; the rest are counted; a narrow scope is named", () => {
  const html = banner(status({ freezes: [
    freeze({ gateId: 1, actor: "early", expiresAt: "2026-10-26T12:01:00Z" }),
    freeze({ gateId: 2, actor: "late", expiresAt: "2026-10-26T13:00:00Z", scope: { allAgents: false, bots: ["bot-a"], backends: [] } }),
  ] }));
  assert.match(html, /late/);
  assert.doesNotMatch(html, /early/);
  assert.match(html, /\+1 more/);
  assert.match(html, /bot-a/);
});

test("row: a gate on named bots says what it holds, never System frozen (TASK-3295)", () => {
  const html = banner(status({ freezes: [freeze({ scope: { allAgents: false, bots: ["bot-a"], backends: [] } })] }));
  assert.match(html, /bot-a held/);
  assert.doesNotMatch(html, /System frozen/);
});

test("row: yellow when it stops messages to bots in general, else ice blue (TASK-4971)", () => {
  const scope = (patch: Partial<SystemFreeze["scope"]>) => ({ allAgents: false, bots: [], backends: [], ...patch });
  const named = freeze({ scope: scope({ bots: ["bot-a"] }) });
  const cases: [string, SystemFreeze[], boolean][] = [
    ["every bot", [freeze()], true],
    ["a whole backend", [freeze({ scope: scope({ backends: ["claude-code"] }) })], true],
    ["named bots", [named], false],
    ["in the room: the user's own messages still arrive", [freeze({ admitUser: true })], false],
    ["named bots leading a freeze on every bot", [{ ...named, expiresAt: "2026-10-26T13:00:00Z" }, freeze({ gateId: 8 })], true],
  ];
  for (const [name, freezes, locks] of cases) {
    const html = banner(status({ freezes }));
    assert.equal(html.includes("data-locks-messaging"), locks, name);
    assert.equal(/sky-/.test(html), !locks, name);
  }
  assert.equal(freezeLocksMessaging(undefined), false);
  assert.equal(freezeLocksMessaging(status({ frozen: false, freezes: [] })), false);
});

test("strip: a bot-scoped gate shows only in that bot's chat and on ops (TASK-3295)", () => {
  const scoped = status({ freezes: [freeze({ scope: { allAgents: false, bots: ["bot-a"], backends: [] } })] });
  assert.equal(freezesShownAt(scoped, "/chat/bot-b")?.frozen, false);
  assert.equal(freezesShownAt(scoped, "/tasks")?.frozen, false);
  assert.equal(freezesShownAt(scoped, "/chat/bot-a")?.frozen, true);
  assert.equal(freezesShownAt(scoped, "/ops")?.frozen, true);
  assert.equal(freezesShownAt(status(), "/chat/bot-b")?.frozen, true);
});

test("panel: a picked user sees the state but every control reads Sign in", () => {
  const html = panel(status());
  assert.match(html, /Frozen/);
  assert.match(html, /Sign in to freeze/);
  assert.match(html, /Sign in to thaw/);
  assert.doesNotMatch(html, /Override thaw/);
  assert.match(html, /<button type="submit" disabled=""/);
  assert.match(html, /<input disabled=""[^>]*aria-label="Freeze reason"/);
});

test("panel: a verified person thaws their own freeze and overrides another's", () => {
  const html = panel(status({ canManage: true, freezes: [freeze({ mine: true }), freeze({ gateId: 8, actor: "other" })] }));
  assert.match(html, />Thaw</);
  assert.match(html, /Override thaw/);
  assert.match(html, /You have a live freeze/);
  const free = panel(status({ canManage: true, frozen: false, freezes: [] }));
  assert.match(free, /Not frozen/);
  assert.match(free, /> Freeze</);
  assert.doesNotMatch(free, /Sign in/);
});

test("unknown or unsupported status: no banner, only a quiet line in the panel", () => {
  const unsupported = status({ frozen: false, freezes: [], supported: false, maxTtlSeconds: null, canManage: true });
  assert.equal(banner(unsupported), "");
  const html = panel(unsupported);
  assert.match(html, /doesn&#x27;t support freezing yet|doesn’t support freezing yet/);
  assert.doesNotMatch(html, /type="submit"/);
  const failed = panel(undefined, { error: "The freeze service is unavailable" });
  assert.doesNotMatch(failed, /text-red/);
  assert.doesNotMatch(failed, /type="submit"/);
});

test("panel: durations stay inside llm-bawt's cap; errors are shown", () => {
  const capped = panel(status({ canManage: true, maxTtlSeconds: 900, freezes: [], frozen: false }));
  assert.match(capped, /5 minutes/); // the selected option is the trigger label
  assert.match(panel(undefined, { error: "The freeze service is unavailable" }), /Freeze status unavailable: The freeze service is unavailable/);
  assert.match(panel(status({ canManage: true }), { actionError: "You already have a live freeze" }), /You already have a live freeze/);
});

test("row: the summary carries its full text and toggles open for a phone", () => {
  const html = banner(status({ freezes: [freeze({ reason: "a long reason that a phone would cut off mid-sentence" })] }));
  assert.match(html, /data-freeze-summary/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /title="System frozen by operator-1: a long reason that a phone would cut off mid-sentence"/);
});
