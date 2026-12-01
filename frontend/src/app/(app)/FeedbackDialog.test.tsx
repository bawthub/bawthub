import assert from "node:assert/strict";
import test, { before, beforeEach, afterEach, mock, type TestContext } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { Window } from "happy-dom";
import { isAgentBot } from "@/lib/useBots";
import { useChatStore } from "../chat/useChatStore";
import { useQueuedSteers } from "../chat/turns/queuedSteers";
import { normalizeMessageAuthor } from "../chat/messageAuthor";
import type { ChatStreamActions } from "../chat/stream/chatStreamActions";
import type { ActiveStream } from "../chat/stream/ChatStreamContext";
import type { DeliverySettler } from "../chat/stream/deliveryOutcome";
import { notify } from "../notifications/notify";
import { DEFAULT_DURATION_MS, useNotificationStore } from "../notifications/useNotificationStore";
import { clearPromptTemplateCache } from "../tasks/taskDispatchPrompt";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  HTMLInputElement: { configurable: true, value: window.HTMLInputElement },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  FileReader: { configurable: true, value: window.FileReader },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const botId = "feedback-test-agent";
const project = { id: "project-fixture", name: "Chat System", agentBotId: botId, color: "#abcdef" };
const screenshot = "https://example.test/feedback.png";
const profile = { entity_type: "user", entity_id: "viewer-fixture", display_name: "Actual Viewer", color: "#123456", status: "canonical" };
let selectedUser = "viewer-fixture";
let streams: ActiveStream[] = [];
const starts: Parameters<ChatStreamActions["startStream"]>[0][] = [];
let delivery: DeliverySettler | undefined;
let startError = false;
const actions = {
  getStreamsForBot: () => streams,
  startStream: async (input: Parameters<ChatStreamActions["startStream"]>[0]) => {
    starts.push(input); delivery = input.onDelivery;
    if (startError) throw new Error("Request could not start");
  },
};
mock.module("../chat/stream/ChatStreamContext", { namedExports: { useChatStreamActions: () => actions } });
mock.module("@/lib/useBots", { namedExports: { isAgentBot, useBots: () => ({ bots: [{ slug: botId, name: "Fixture Planner", agent_backend: "claude-code" }] }) } });
mock.module("../useAppStore", { namedExports: { useAppStore: (selector: (s: { selectedUser: string }) => unknown) => selector({ selectedUser }) } });
let uploadGate: Promise<void> | null = null;
const namedUploadGates = new Map<string, Promise<void>>();
mock.module("../../lib/uploads", { namedExports: { uploadImage: async (_dataUrl: string, name: string) => {
  const named = namedUploadGates.get(name);
  if (named) { await named; return { url: `https://example.test/${name}` }; }
  if (uploadGate) { await uploadGate; return { url: `https://example.test/${name}` }; }
  return { url: screenshot };
} } });
// Keep the real feedback component, prompts, viewer-author hook, dispatch and stores;
// replace only unrelated UI widgets with native controls in this mounted fixture.
mock.module("@/lib/ui", { namedExports: {
  Select: ({ value, onChange, options }: { value: string; onChange: (value: string) => void; options: { value: string; label: string }[] }) => <select value={value} onChange={e => onChange(e.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>,
  Textarea: ({ autoGrow: _auto, minRows: _min, maxRows: _max, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { autoGrow: boolean; minRows: number; maxRows: number }) => { void _auto; void _min; void _max; return <textarea {...props} />; },
} });
let FeedbackDialog: typeof import("./FeedbackDialog").default;
let appActions: typeof import("../appActions/appActionStore");
let NotificationHost: typeof import("../notifications/NotificationHost").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: FeedbackDialog } = await import("./FeedbackDialog"));
  appActions = await import("../appActions/appActionStore");
  ({ default: NotificationHost } = await import("../notifications/NotificationHost"));
  ({ createRoot } = await import("react-dom/client"));
});
beforeEach(() => {
  notify.clear();
  starts.length = 0; delivery = undefined; streams = []; selectedUser = "viewer-fixture"; startError = false;
  useChatStore.setState({ bots: {}, activeTurnsByBot: {} });
  useQueuedSteers.setState({ messages: {} });
  appActions.useAppActionStore.setState({ feedback: null });
});
afterEach(() => mock.restoreAll());
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); }); };
function findButton(text: string) {
  const button = [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === text);
  assert.ok(button, `Missing button: ${text}`); return button;
}
function LocationProbe() {
  const { pathname } = useLocation();
  return <output data-feedback-test-path>{pathname}</output>;
}
async function fixture(t: TestContext, options: { busy?: boolean; steerFailure?: boolean; steerTimeout?: boolean; focusFailure?: boolean; createFailure?: boolean; promptFailure?: boolean; author?: object } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["identity-presentation", "user", "viewer-fixture"], options.author ?? profile);
  const requests: { url: string; method: string; body?: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    requests.push({ url, method, body });
    if (url === "/api/tasks/projects") return Response.json([project]);
    if (url === "/api/tasks/tasks" && method === "POST") {
      if (options.createFailure) return Response.json({ error: "Create unavailable" }, { status: 503 });
      return Response.json({ ...body, id: "task-fixture", shortId: "TASK-123", project, steps: [], imageUrls: body?.imageUrls ?? [] });
    }
    if (url === "/api/tasks/tasks/task-fixture") {
      if (options.focusFailure && body?.focus) return Response.json({ error: "Focus unavailable" }, { status: 503 });
      return Response.json({ id: "task-fixture" });
    }
    if (url.endsWith("/context")) return new Response("Project context fixture");
    if (url.includes("/prompts/") && options.promptFailure) return Response.json({ detail: "unavailable" }, { status: 503 });
    if (url.includes("/prompts/")) return Response.json({ body: "Bounded planning instructions {task_context}" });
    if (url.includes("/turn-logs")) return Response.json({ turns: options.busy ? [{ id: "busy-turn", trigger_message_id: "busy-message", steer_caps: ["next"] }] : [] });
    if (url === "/api/chat/steer" && options.steerTimeout) return Response.json({ detail: "timeout" }, { status: 504 });
    if (url === "/api/chat/steer") return options.steerFailure
      ? Response.json({ detail: "active_run_mismatch" }, { status: 409 })
      : Response.json({ ok: true, persisted: true });
    throw new Error(`Unmocked request forbidden: ${method} ${url}`);
  });
  if (options.busy) {
    streams = [{ botId, status: "streaming", content: "existing reply", userMessageId: "busy-message" } as ActiveStream];
    useChatStore.getState().setLastStreamUserMsgId(botId, "busy-message");
    useChatStore.getState().setActiveStreamMessageId(botId, "busy-message");
  }
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/chat"]}><button onClick={() => appActions.runAppAction("feedback")}>Feedback</button><FeedbackDialog /><NotificationHost /><LocationProbe /></MemoryRouter></QueryClientProvider>));
  await act(async () => findButton("Feedback").click()); await flush();
  // Use the native setter so React sees a genuine input change.
  const title = document.querySelector<HTMLInputElement>('input[placeholder="Short feedback/task title"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(title, "Inline edits");
    title.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(fileInput, "files", { configurable: true, value: [new window.File(["image"], "feedback.png", { type: "image/png" })] });
  await act(async () => fileInput.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event)); await flush();
  assert.ok(document.querySelector(`img[src="${screenshot}"]`), "Uploaded screenshot stays attached to the draft");
  const refine = document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1];
  assert.ok(refine, "Project should auto-select and offer refinement");
  await act(async () => refine.click());
  return {
    requests,
    async submit() { await act(async () => findButton("Submit").click()); await flush(); },
    async dispose() { await act(async () => root.unmount()); client.clear(); host.remove(); },
  };
}
function taskLink() { return document.querySelector<HTMLAnchorElement>('a[href="/tasks/TASK-123"]'); }
function feedbackResult() {
  const results = useNotificationStore.getState().notifications.filter(n => n.source === "Feedback");
  assert.equal(results.length, 1, "One shared feedback result, not a second bespoke toast");
  const result = results[0];
  assert.equal(result.count, 1);
  assert.equal(result.tone, /not confirmed|couldn't add it/.test(result.message) ? "warning" : "success");
  assert.ok(document.querySelector('[aria-label="Live events"]')?.parentElement === document.body, "Only the shared host owns the result portal");
  assert.ok(document.querySelector(".fixed.bottom-8") === null, "No bespoke bottom result panel");
  assert.deepEqual(result.action, { label: "Open TASK-123", href: "/tasks/TASK-123" });
  assert.equal(result.durationMs, DEFAULT_DURATION_MS[result.tone], "Shared lifecycle owns expiry");
  assert.equal(result.persist, undefined, "Local confirmation does not invent a durable bell receipt");
  assert.equal(result.serverEventId, undefined);
  assert.ok(document.querySelector('[aria-label="Dismiss feedback result"]') === null);
  assert.equal(useNotificationStore.getState().history.filter(n => n.source === "Feedback").length, 1);
  return result;
}

test("optimistic feedback uses viewer author, keeps task/screenshots and waits beyond headers for admission", async t => {
  const f = await fixture(t);
  try {
    await f.submit();
    assert.equal(starts.length, 1);
    const input = starts[0];
    assert.equal(input.taskId, "task-fixture"); assert.equal(input.userId, "viewer-fixture");
    assert.deepEqual(input.userMessage.author, normalizeMessageAuthor(profile));
    assert.deepEqual(useChatStore.getState().getBotState(botId).messages[0].author, normalizeMessageAuthor(profile));
    assert.match(input.requestMessages![0].content as string, /Bounded planning instructions/);
    assert.match(input.requestMessages![0].content as string, /Inline edits/);
    assert.match(input.requestMessages![0].content as string, /\[Page: \/chat\]/);
    assert.match(input.requestMessages![0].content as string, /https:\/\/example.test\/feedback.png/);
    assert.deepEqual(f.requests.find(r => r.method === "POST" && r.url === "/api/tasks/tasks")?.body?.imageUrls, [screenshot]);
    assert.ok(taskLink() === null, "Headers are not proof of delivery");
    assert.equal(useNotificationStore.getState().notifications.length, 0);
    assert.equal(useNotificationStore.getState().history.length, 0, "Pending is not a sent receipt in Events");
    assert.ok(findButton("Submit").disabled);
    // Repeated keyboard submission and Escape cannot create another task.
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () => {
      dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }) as unknown as KeyboardEvent);
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });
    assert.equal(f.requests.filter(r => r.method === "POST" && r.url === "/api/tasks/tasks").length, 1);
    assert.ok(document.querySelector('[role="dialog"]'));
    await act(async () => delivery!({ ok: true, kind: "admitted" }));
    assert.match(feedbackResult().message, /delivery confirmed/);
    assert.ok(taskLink()); assert.ok(document.querySelector('[role="dialog"]') === null);
    assert.equal(feedbackResult().tone, "success");
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Dismiss event"]')!.click());
    assert.ok(taskLink() === null);
    assert.equal(useNotificationStore.getState().notifications.length, 0);
    assert.equal(useNotificationStore.getState().history.length, 1, "Dismissal keeps the shared Events receipt");
  } finally { await f.dispose(); }
});

test("no submit path sends while a screenshot is still uploading", async t => {
  const f = await fixture(t);
  let release!: () => void;
  uploadGate = new Promise<void>(resolve => { release = resolve; });
  try {
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", { configurable: true, value: [new window.File(["image"], "late.png", { type: "image/png" })] });
    await act(async () => fileInput.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event)); await flush();
    const posts = () => f.requests.filter(r => r.method === "POST" && r.url === "/api/tasks/tasks");
    assert.ok(findButton("Submit").disabled, "Submit is disabled during upload");
    await f.submit();
    const dialog = document.querySelector('[role="dialog"]')!;
    const title = document.querySelector<HTMLInputElement>('input[placeholder="Short feedback/task title"]')!;
    await act(async () => {
      dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }) as unknown as KeyboardEvent);
      title.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as KeyboardEvent);
    });
    await flush();
    assert.equal(posts().length, 0, "Neither Cmd/Ctrl+Enter nor title Enter submits mid-upload");
    await act(async () => { release(); await uploadGate; }); await flush();
    assert.ok(!findButton("Submit").disabled);
    await f.submit();
    assert.deepEqual(posts()[0]?.body?.imageUrls, [screenshot, "https://example.test/late.png"]);
  } finally { uploadGate = null; release(); await f.dispose(); }
});

test("an earlier upload batch finishing cannot reopen submit while a later batch is pending", async t => {
  const f = await fixture(t);
  const release: Record<string, () => void> = {};
  for (const name of ["a.png", "b.png"]) namedUploadGates.set(name, new Promise<void>(resolve => { release[name] = resolve; }));
  try {
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const pick = async (name: string) => {
      Object.defineProperty(fileInput, "files", { configurable: true, value: [new window.File(["image"], name, { type: "image/png" })] });
      await act(async () => fileInput.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event)); await flush();
    };
    await pick("a.png"); await pick("b.png");
    const posts = () => f.requests.filter(r => r.method === "POST" && r.url === "/api/tasks/tasks");
    await act(async () => { release["a.png"](); await namedUploadGates.get("a.png"); }); await flush();
    assert.ok(findButton("Submit").disabled, "Batch B is still uploading after A finishes");
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () => {
      dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }) as unknown as KeyboardEvent);
    });
    await flush();
    assert.equal(posts().length, 0, "Cmd/Ctrl+Enter cannot create a task while B uploads");
    await act(async () => { release["b.png"](); await namedUploadGates.get("b.png"); }); await flush();
    assert.ok(!findButton("Submit").disabled);
    await f.submit();
    assert.deepEqual(posts()[0]?.body?.imageUrls, [screenshot, "https://example.test/a.png", "https://example.test/b.png"]);
  } finally { Object.values(release).forEach(r => r()); namedUploadGates.clear(); await f.dispose(); }
});

test("busy agent uses one shared queued steer, complete prompt and unchanged active routing", async t => {
  const f = await fixture(t, { busy: true });
  try {
    await f.submit(); assert.equal(starts.length, 0);
    const steers = f.requests.filter(r => r.url === "/api/chat/steer");
    assert.equal(steers.length, 1); assert.equal(steers[0].body?.turnId, "busy-turn");
    assert.match(String(steers[0].body?.message), /Bounded planning instructions/);
    assert.match(String(steers[0].body?.message), /https:\/\/example.test\/feedback.png/);
    const state = useChatStore.getState().getBotState(botId);
    assert.equal(state.activeStreamMessageId, "busy-message"); assert.equal(state.lastStreamUserMsgId, "busy-message");
    assert.equal(state.messages[0].author?.entityId, "viewer-fixture");
    assert.equal(useQueuedSteers.getState().messages[state.messages[0].id!].state, "queued");
    assert.match(feedbackResult().message, /refinement queued/);
    assert.ok(taskLink());
  } finally { await f.dispose(); }
});

for (const kind of ["queued", "complete"] as const) {
  test(`idle stream's ${kind} delivery is surfaced accurately`, async t => {
    const f = await fixture(t);
    try {
      await f.submit(); await act(async () => delivery!({ ok: true, kind }));
      assert.match(feedbackResult().message, kind === "queued" ? /refinement queued/ : /delivery confirmed/);
      assert.ok(taskLink());
    } finally { await f.dispose(); }
  });
}

for (const busy of [false, true]) {
  test(`${busy ? "busy steer refusal" : "detached body failure"} keeps the created task linked without retry or false success`, async t => {
    const f = await fixture(t, { busy, steerFailure: busy });
    try {
      await f.submit(); if (!busy) await act(async () => delivery!({ ok: false, error: "Invalid queued ACK" }));
      assert.match(feedbackResult().message, /Task created; refinement delivery not confirmed/);
      assert.match(feedbackResult().message, busy ? /The active reply changed while sending.*Delivery is unconfirmed; your message has been kept/ : /Invalid queued ACK/);
      assert.ok(taskLink()); assert.ok(document.querySelector('[role="dialog"]') === null);
      assert.equal(f.requests.filter(r => r.method === "POST" && r.url === "/api/tasks/tasks").length, 1);
      assert.equal(starts.length, busy ? 0 : 1);
      assert.equal(f.requests.filter(r => r.url === "/api/chat/steer").length, busy ? 1 : 0);
    } finally { await f.dispose(); }
  });
}

test("uncertain busy delivery stays uncertain and never falls back to another stream", async t => {
  const f = await fixture(t, { busy: true, steerTimeout: true });
  try {
    await f.submit();
    assert.equal(starts.length, 0);
    const row = useChatStore.getState().getBotState(botId).messages[0];
    assert.equal(useQueuedSteers.getState().messages[row.id!].state, "uncertain");
    assert.match(feedbackResult().message, /not confirmed.*timeout/);
    assert.ok(taskLink());
    assert.equal(f.requests.filter(r => r.url === "/api/chat/steer").length, 1);
  } finally { await f.dispose(); }
});

test("a rejected stream start leaves one saved task with actionable delivery error", async t => {
  const f = await fixture(t); startError = true;
  try {
    await f.submit(); assert.equal(starts.length, 1);
    assert.match(feedbackResult().message, /not confirmed.*Request could not start/);
    assert.ok(taskLink());
  } finally { await f.dispose(); }
});

test("a refinement prompt that cannot load leaves the new task unclaimed and sends nothing (TASK-1548)", async t => {
  clearPromptTemplateCache();
  const f = await fixture(t, { promptFailure: true });
  try {
    await f.submit();
    assert.equal(starts.length, 0, "no planner turn starts");
    assert.equal(f.requests.some(r => r.url === "/api/tasks/tasks/task-fixture" && r.body?.status === "PLANNING"), false, "task never moves to PLANNING");
    assert.match(feedbackResult().message, /not confirmed.*agents\.task_spec prompt \(HTTP 503\)/);
    assert.ok(taskLink());
  } finally { clearPromptTemplateCache(); await f.dispose(); }
});

test("feedback without refinement only creates/focuses the task", async t => {
  const f = await fixture(t);
  try {
    await act(async () => document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click());
    await f.submit(); assert.equal(starts.length, 0);
    assert.match(feedbackResult().message, /Feedback task created; focused/);
    assert.ok(taskLink()); assert.equal(f.requests.filter(r => r.url.includes("turn-logs") || r.url === "/api/chat/steer").length, 0);
  } finally { await f.dispose(); }
});

test("no selected user cannot report sent or create an anonymous chat bubble", async t => {
  selectedUser = "";
  const f = await fixture(t);
  try {
    await f.submit(); assert.equal(starts.length, 0);
    assert.match(feedbackResult().message, /Select a user/);
    assert.ok(taskLink()); assert.equal(useChatStore.getState().getBotState(botId).messages.length, 0);
  } finally { await f.dispose(); }
});

test("stale viewer presentation cannot impersonate the previous user", async t => {
  const f = await fixture(t, { author: { ...profile, entity_id: "other-viewer" } });
  try {
    await f.submit(); assert.equal(starts[0].userMessage.author?.entityId, "viewer-fixture");
    assert.notEqual(starts[0].userMessage.author?.displayName, "Unknown participant");
    await act(async () => delivery!({ ok: true, kind: "admitted" }));
  } finally { await f.dispose(); }
});

test("focus failure does not discard the task or suppress confirmed delivery", async t => {
  const f = await fixture(t, { focusFailure: true });
  try {
    await f.submit(); await act(async () => delivery!({ ok: true, kind: "admitted" }));
    assert.match(feedbackResult().message, /delivery confirmed.*couldn't add it to the focus list/);
    assert.ok(taskLink());
  } finally { await f.dispose(); }
});

test("create failure keeps the draft and never dispatches", async t => {
  const f = await fixture(t, { createFailure: true });
  try {
    await f.submit(); assert.equal(starts.length, 0); assert.ok(document.querySelector('[role="dialog"]'));
    assert.match(document.querySelector('[role="dialog"]')?.textContent ?? "", /Create unavailable/);
    assert.equal((document.querySelector('input[placeholder="Short feedback/task title"]') as HTMLInputElement).value, "Inline edits");
    assert.ok(taskLink() === null);
    assert.equal(useNotificationStore.getState().history.length, 0, "Form errors stay inline; no saved-task receipt");
  } finally { await f.dispose(); }
});

for (const width of [375, 1440]) {
  test(`shared host and Events retain the task action after expiry at ${width}px`, async t => {
    window.happyDOM.setWindowSize({ width, height: 900 });
    const f = await fixture(t);
    try {
      await f.submit();
      await act(async () => delivery!({ ok: true, kind: "queued" }));
      const result = feedbackResult();
      assert.match(result.message, /refinement queued/);
      assert.doesNotMatch(result.message, /delivery confirmed|sent/);
      assert.ok(taskLink());
      await act(async () => useNotificationStore.getState().expire(result.createdAt + result.durationMs!));
      assert.equal(useNotificationStore.getState().notifications.length, 0);
      assert.equal(useNotificationStore.getState().history.length, 1);
      assert.ok(taskLink() === null, "Shared expiry removes the live pill");
      await act(async () => { window.dispatchEvent(new window.Event("app:open-event-log")); });
      const log = document.querySelector('[aria-label="Event history"]');
      assert.ok(log);
      assert.match(log.textContent ?? "", /refinement queued/);
      assert.equal(document.querySelectorAll('a[href="/tasks/TASK-123"]').length, 1);
      await act(async () => taskLink()!.click());
      assert.equal(document.querySelector("[data-feedback-test-path]")?.textContent, "/tasks/TASK-123", "Shared task action navigates without another create/send");
      assert.equal(f.requests.filter(r => r.method === "POST" && r.url === "/api/tasks/tasks").length, 1);
      assert.equal(starts.length, 1);
      assert.ok(document.querySelector('[aria-label="Dismiss feedback result"]') === null);
    } finally { await f.dispose(); }
  });
}

test("repeated delivery settlement makes only one feedback notice and leaves existing event ownership alone", async t => {
  const f = await fixture(t);
  try {
    let existingId = "";
    await act(async () => {
      existingId = notify.error("Existing delivery handler notice", { source: "Chat", dedupeKey: "inter-bot-delivery:fixture" });
    });
    await f.submit();
    await act(async () => {
      delivery!({ ok: false, error: "Delivery not accepted" });
      delivery!({ ok: true, kind: "admitted" });
    });
    const result = feedbackResult();
    assert.equal(result.tone, "warning");
    assert.match(result.message, /not confirmed.*Delivery not accepted.*existing task before retrying/);
    const state = useNotificationStore.getState();
    assert.equal(state.notifications.length, 2, "One original handler event plus one aggregate saved-task result");
    assert.equal(state.notifications.find(n => n.id === existingId)?.count, 1);
    assert.equal(state.history.length, 2, "No duplicated delivery-event receipt or fabricated backend event");
    assert.equal(f.requests.filter(r => r.method === "POST" && r.url === "/api/tasks/tasks").length, 1);
    assert.equal(starts.length, 1);
  } finally { await f.dispose(); }
});

test("a combined focus and refinement failure is one shared warning with the existing task action", async t => {
  const f = await fixture(t, { busy: true, steerFailure: true, focusFailure: true });
  try {
    await f.submit();
    const result = feedbackResult();
    assert.equal(result.tone, "warning");
    assert.match(result.message, /not confirmed.*The active reply changed while sending.*Delivery is unconfirmed; your message has been kept/);
    assert.match(result.message, /couldn't add it to the focus list/);
    assert.ok(taskLink());
    assert.equal(starts.length, 0);
    assert.equal(f.requests.filter(r => r.url === "/api/chat/steer").length, 1);
  } finally { await f.dispose(); }
});

test("the feedback action opens one dialog from anywhere: slash text prefills, a closed draft survives", async t => {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    if (String(input) === "/api/tasks/projects") return Response.json([project]);
    throw new Error(`Unmocked request forbidden: ${String(input)}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const titleValue = () => document.querySelector<HTMLInputElement>('input[placeholder="Short feedback/task title"]')?.value;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/tasks"]}><FeedbackDialog /></MemoryRouter></QueryClientProvider>));
    assert.ok(document.querySelector('[role="dialog"]') === null, "Closed until the action runs");
    await act(async () => appActions.runAppAction("feedback", { text: "  save button vanished  " })); await flush();
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
    assert.equal(titleValue(), "save button vanished");
    await act(async () => findButton("Cancel").click());
    assert.ok(document.querySelector('[role="dialog"]') === null);
    // A plain reopen (shortcut or bot bar) keeps the unsent draft.
    await act(async () => appActions.runAppAction("feedback")); await flush();
    assert.equal(titleValue(), "save button vanished");
    await act(async () => appActions.runAppAction("feedback", { text: "another" })); await flush();
    assert.equal(titleValue(), "another", "Each run with text applies its own prefill");
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); }
});

test("a hand-picked project, including None, survives navigation and reopen; an automatic pick follows the page", async t => {
  const projects = [project, { id: "project-tasks", name: "Agent Task System", agentBotId: botId, color: "#fedcba" }];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    if (String(input) === "/api/tasks/projects") return Response.json(projects);
    throw new Error(`Unmocked request forbidden: ${String(input)}`);
  });
  function GoTo({ to }: { to: string }) { const navigate = useNavigate(); return <button onClick={() => navigate(to)}>{`Go ${to}`}</button>; }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const projectSelect = () => [...document.querySelectorAll("select")].find(s => [...s.options].some(o => o.value === "project-tasks"))!;
  const reopen = async (to: string) => {
    await act(async () => appActions.useAppActionStore.getState().closeFeedback()); await flush();
    await act(async () => findButton(`Go ${to}`).click()); await flush();
    await act(async () => appActions.runAppAction("feedback")); await flush();
  };
  const choose = async (value: string) => {
    const select = projectSelect();
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!.call(select, value);
      select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/chat"]}><GoTo to="/tasks" /><GoTo to="/chat" /><FeedbackDialog /></MemoryRouter></QueryClientProvider>));
    await act(async () => appActions.runAppAction("feedback")); await flush();
    assert.equal(projectSelect().value, "project-fixture", "Opening on /chat picks the chat project");
    await reopen("/tasks");
    assert.equal(projectSelect().value, "project-tasks", "Without a manual pick the project follows the page");

    await choose("");
    await reopen("/chat");
    assert.equal(projectSelect().value, "", "A manual None survives navigation and reopen");

    await choose("project-tasks");
    await reopen("/tasks");
    await reopen("/chat");
    assert.equal(projectSelect().value, "project-tasks", "A manual project survives navigation and reopen");
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); }
});
