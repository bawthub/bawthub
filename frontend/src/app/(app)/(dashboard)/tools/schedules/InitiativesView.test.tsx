import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { schedulesKey } from "./api";
import type { Initiative } from "./InitiativesView";
import type { ConfirmRequest } from "@/lib/ui/confirmAction";

const window = new Window({ url: "http://localhost/ops/schedules?view=initiatives" });
let answerConfirm: (request: ConfirmRequest) => boolean = () => false;
mock.module("@/lib/ui/confirmAction", { namedExports: { confirmAction: async (request: ConfirmRequest) => answerConfirm(request) } });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; window.close(); });
let createRoot: typeof import("react-dom/client").createRoot;
let InitiativesView: typeof import("./InitiativesView").InitiativesView;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ InitiativesView } = await import("./InitiativesView"));
});

function checkpoint(overrides: Partial<Initiative> = {}): Initiative {
  return {
    taskId: "task-fixture", task: { id: "task-fixture", shortId: "TASK-42", title: "Fixture initiative", status: "IN_PROGRESS" },
    mandateVersion: "guidance-v1", objective: "Keep evidence inspectable", acceptanceCriteria: "Reviewable progress",
    currentTaskRef: "TASK-43", nextAction: "Run the focused check", completedEvidence: ["Previous check passed"],
    blockers: ["Awaiting review"], operationIds: [], pendingCallbacks: ["Reviewer reply"],
    unresolvedUncertainty: null, generation: 3, leaseOwner: null, leaseExpiresAt: null,
    runTurnId: "turn-fixture", historyTruncated: false,
    updatedAt: "2026-11-15T21:00:00Z",
    events: [{ id: "event-fixture", kind: "run.released", outcome: "checked",
      generation: 3, turnId: "turn-fixture",
      createdAt: "2026-11-15T21:00:00Z" }],
    ...overrides,
  };
}

async function render(initiatives: Initiative[]) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData([...schedulesKey("fixture-user"), "initiatives"], initiatives);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={client}><InitiativesView user="fixture-user" /></QueryClientProvider>));
  return { container, close: async () => { await act(async () => root.unmount()); container.remove(); client.clear(); } };
}

test("idle checkpoint shows evidence, honest unsupported controls and task/change navigation", async () => {
  const view = await render([checkpoint()]);
  try {
    const text = view.container.textContent ?? "";
    assert.match(text, /Keep evidence inspectable/);
    assert.match(text, /Previous check passed/);
    assert.match(text, /Awaiting review/);
    assert.match(text, /Reviewer reply/);
    assert.match(text, /No linked schedule/);
    assert.match(text, /Not tracked yet/);
    assert.match(text, /No active lease/);
    assert.equal([...view.container.querySelectorAll("button")].some((b) => /Stop|Pause|Resume/.test(b.textContent ?? "")), false);
    assert.equal(view.container.querySelector("a[href='/tasks/tasks/TASK-43']")?.textContent, "TASK-43");
    assert.equal(view.container.querySelector("a[href='/repos?scope=turn&turn=turn-fixture']")?.textContent, "changes");
  } finally { await view.close(); }
});

test("Stop targets only the leased turn, honors denial and shows pending state without pausing a schedule", async () => {
  const requests: Array<{ url: string; body: unknown }> = [];
  let resolveStop!: (response: Response) => void;
  globalThis.fetch = (async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Promise<Response>((resolve) => { resolveStop = resolve; });
  }) as typeof fetch;
  const view = await render([checkpoint({ leaseOwner: "fixture-bot", leaseExpiresAt: "2099-01-01T00:00:00Z" })]);
  try {
    const button = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Stop current turn")!;
    assert.ok(button);
    answerConfirm = () => false;
    await act(async () => button.click());
    assert.deepEqual(requests, []);
    answerConfirm = ({ description }) => {
      assert.match(String(description), /does not pause future runs/);
      return true;
    };
    await act(async () => button.click());
    assert.deepEqual(requests, [{ url: "/api/chat/proxy/v1/chat/abort", body: { turn_id: "turn-fixture", source: "chat_stop" } }]);
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, "Stopping…");
    await act(async () => { resolveStop(new Response(JSON.stringify({ detail: "already_completed" }), { status: 200 })); });
    assert.equal(button.disabled, false);
    assert.equal(requests.length, 1);
  } finally { await view.close(); globalThis.fetch = originalFetch; }
});

test("clock-only expiry removes Stop without a fetch or unrelated render", async () => {
  const now = Date.now;
  const timeout = window.setTimeout;
  let clock = Date.parse("2026-11-16T04:00:00Z");
  let expire!: () => void;
  Date.now = () => clock;
  window.setTimeout = ((callback: () => void) => { expire = callback; return 1; }) as unknown as typeof window.setTimeout;
  const view = await render([checkpoint({ leaseOwner: "fixture-bot", leaseExpiresAt: "2026-11-16T04:01:00Z" })]);
  try {
    assert.match(view.container.textContent ?? "", /Stop current turn/);
    clock += 61_000;
    await act(async () => expire());
    assert.doesNotMatch(view.container.textContent ?? "", /Stop current turn|Lease held/);
    assert.match(view.container.textContent ?? "", /No active lease/);
  } finally { window.setTimeout = timeout; Date.now = now; await view.close(); }
});

test("expiry during confirmation never sends an abort", async () => {
  const now = Date.now;
  let clock = Date.parse("2026-11-16T04:00:00Z");
  Date.now = () => clock;
  const requests: string[] = [];
  globalThis.fetch = (async (url) => { requests.push(String(url)); return new Response("{}"); }) as typeof fetch;
  const view = await render([checkpoint({ leaseOwner: "fixture-bot", leaseExpiresAt: "2026-11-16T04:01:00Z" })]);
  try {
    answerConfirm = () => { clock += 61_000; return true; };
    const button = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Stop current turn")!;
    await act(async () => button.click());
    assert.deepEqual(requests, []);
  } finally { Date.now = now; globalThis.fetch = originalFetch; await view.close(); }
});

test("empty list is distinct from an idle initiative", async () => {
  const view = await render([]);
  try { assert.match(view.container.textContent ?? "", /No initiatives have saved a checkpoint yet/); }
  finally { await view.close(); }
});
