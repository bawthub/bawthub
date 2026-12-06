import assert from "node:assert/strict";
import test from "node:test";
import { GateRefusedError, gateNoticeId, refusalFromError } from "@/lib/systemGate";
import { useChatStore } from "../useChatStore";
import { useChatUiStore } from "../useChatUiStore";
import { useQueuedSteers } from "../turns/queuedSteers";
import { useNotificationStore } from "../../notifications/useNotificationStore";
import { refusedMessageAction, restoreRefusedSteer, settleRefusedSteer, streamGateRefusal, upsertGateNotice } from "./gateNotice";
import { queueActiveTurnMessage } from "./queueActiveTurnMessage";
import { registerSendAnyway, sendAnywayAction } from "./sendAnyway";
import { SteerRequestError } from "./steerRequest";
import { responseFailure } from "./streamFailure";

// Chat's three refusal paths under a freeze or hold (TASK-1233): the HTTP
// completion, llm-bawt's in-band warning, and a steer into a running turn.

const FROZEN = "system_frozen: deploy window (until 2026-10-26T12:05:00+00:00)";
const HELD = "system_held: restart";

/** The draft store persists with a debounced write; give it somewhere to write. */
function installLocalStorage() {
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); } },
  });
}

test("HTTP: 503 system_frozen and 409 system_held become refusals; other failures stay generic", async () => {
  const frozen = await responseFailure(Response.json({ detail: FROZEN }, { status: 503, statusText: "Service Unavailable" }));
  assert.ok(frozen instanceof GateRefusedError);
  assert.equal(refusalFromError(frozen)?.reason, "deploy window");
  const proxied = await responseFailure(new Response(`LLM Error: ${JSON.stringify({ detail: HELD })}`, { status: 409 }));
  assert.equal(refusalFromError(proxied)?.code, "system_held");
  // The wrong status for the code, another 503, or a 500 is a plain error.
  for (const response of [
    Response.json({ detail: FROZEN }, { status: 409, statusText: "Conflict" }),
    Response.json({ detail: "Agent bridge unavailable" }, { status: 503, statusText: "Service Unavailable" }),
    Response.json({ detail: FROZEN }, { status: 500, statusText: "Internal Server Error" }),
  ]) {
    const failure = await responseFailure(response);
    assert.equal(refusalFromError(failure), null);
    assert.match(failure.message, /^HTTP \d{3}: /);
  }
});

test("stream: a refusal error or an empty reply with the refusal warning; nothing else", () => {
  assert.equal(streamGateRefusal({ status: "error", error: FROZEN, warnings: [], content: "" })?.code, "system_frozen");
  assert.equal(streamGateRefusal({ status: "idle", warnings: [`request_failed: ${HELD}`], content: "" })?.code, "system_held");
  assert.equal(streamGateRefusal({ status: "idle", warnings: [HELD], content: "partial reply" }), null);
  assert.equal(streamGateRefusal({ status: "error", error: "HTTP 500: Internal Server Error", warnings: [], content: "" }), null);
});

test("the notice is plain and keyed to the refused message, so it never duplicates", () => {
  useChatStore.setState({ bots: {} });
  const refusal = refusalFromError(new GateRefusedError({ code: "system_frozen", reason: "deploy", until: null }))!;
  upsertGateNotice("gate-tests", "u1", refusal);
  upsertGateNotice("gate-tests", "u1", refusal);
  const notices = useChatStore.getState().getBotState("gate-tests").messages.filter((m) => m.id === gateNoticeId("u1"));
  assert.equal(notices.length, 1);
  assert.match(notices[0].content, /^System frozen: deploy\. This message wasn't delivered/);
  assert.doesNotMatch(notices[0].content, /❌/);
});

test("steer: a frozen 503 is a definite rejection carrying the refusal, never uncertain", async () => {
  const frozen = new SteerRequestError(503, FROZEN);
  assert.equal(frozen.outcome, "rejected");
  assert.equal(frozen.refusal?.code, "system_frozen");
  assert.equal(new SteerRequestError(409, HELD).outcome, "rejected");
  assert.equal(new SteerRequestError(503, "upstream timeout").outcome, "uncertain");
  assert.equal(new SteerRequestError(503, "upstream timeout").refusal, null);

  // The composer path: the queued steer is dropped, not marked uncertain, and
  // the error the composer catches still names the refusal.
  const botId = "gate-steer";
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
  useChatStore.getState().setMessages(botId, [{ id: "u1", role: "user", content: "start" }]);
  useQueuedSteers.setState({ messages: {} });
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("/api/chat/turn-logs")) return Response.json({ turns: [{ id: "turn-1", trigger_message_id: "u1" }] });
    if (url === "/api/chat/steer") return Response.json({ ok: false, detail: FROZEN }, { status: 503 });
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  const error = await queueActiveTurnMessage({
    botId, userId: "user-1", streams: {}, steerTurnId: "turn-1", fetcher,
    message: { id: "u2", role: "user", content: "also this" },
  }).then(() => assert.fail("expected a refusal"), (err: unknown) => err);
  assert.equal(refusalFromError(error)?.reason, "deploy window");
  assert.deepEqual(useQueuedSteers.getState().messages, {});
});

test("a refused steer's text goes back in the sending bot's empty draft, never over new typing or another bot's", () => {
  installLocalStorage();
  const drafts = useChatUiStore.getState();
  const draftOf = (bot: string) => useChatUiStore.getState().byBot[bot]?.draft ?? "";

  // Sent from bot A, refused after the user moved to bot B and typed there.
  drafts.setDraft("steer-a", "");
  drafts.setDraft("steer-b", "typing to b");
  assert.equal(restoreRefusedSteer("steer-a", "also this"), true);
  assert.equal(draftOf("steer-a"), "also this");
  assert.equal(draftOf("steer-b"), "typing to b");

  // Bot B on screen and empty, but bot A has newer text: A keeps it.
  drafts.setDraft("steer-a", "something newer");
  drafts.setDraft("steer-b", "");
  assert.equal(restoreRefusedSteer("steer-a", "also this"), false);
  assert.equal(draftOf("steer-a"), "something newer");
  assert.equal(draftOf("steer-b"), "");

  // A blank-only draft counts as empty; a blank steer restores nothing.
  drafts.setDraft("steer-a", "  \n");
  assert.equal(restoreRefusedSteer("steer-a", "also this"), true);
  assert.equal(draftOf("steer-a"), "also this");
  drafts.setDraft("steer-c", "");
  assert.equal(restoreRefusedSteer("steer-c", "   "), false);
  assert.equal(draftOf("steer-c"), "");
});

test("a refused steer stays in place with the refusal on it; without Send anyway its text goes back in an empty box", () => {
  installLocalStorage();
  const held = { code: "system_held" as const, reason: "restart", until: null };
  const notices = () => useNotificationStore.getState().notifications;
  const bubble = (bot: string, id: string) => useChatStore.getState().getBotState(bot).messages.find((m) => m.id === id);
  useChatStore.setState({ bots: {} });
  useNotificationStore.getState().clear();

  // A hold: no Send anyway, so the text also goes back in the empty box.
  useChatStore.getState().setMessages("steer-d", [{ id: "u1", role: "user", content: "start" }, { id: "u2", role: "user", content: "also this" }]);
  useChatUiStore.getState().setDraft("steer-d", "");
  settleRefusedSteer("steer-d", "u2", "also this", held);
  assert.deepEqual(bubble("steer-d", "u2")?.gateRefusal, { botId: "steer-d", refusal: held, standalone: true });
  assert.equal(useChatUiStore.getState().byBot["steer-d"]?.draft, "also this");
  assert.equal(notices().length, 1);
  assert.equal(notices()[0].tone, "warning");
  assert.equal(notices()[0].action, undefined);
  assert.match(notices()[0].message, /^System held: restart\. This message wasn't delivered.*Your text is back in the message box\.$/);
  assert.doesNotMatch(notices()[0].message, /❌|request_failed/);

  // Newer typing in the box (or an override send) is never overwritten; repeats coalesce.
  useChatStore.getState().setMessages("steer-e", [{ id: "u3", role: "user", content: "steer" }]);
  useChatUiStore.getState().setDraft("steer-e", "newer");
  settleRefusedSteer("steer-e", "u3", "steer", held);
  settleRefusedSteer("steer-e", "u3", "steer", held, { restoreDraft: false });
  assert.ok(bubble("steer-e", "u3")?.gateRefusal);
  assert.equal(useChatUiStore.getState().byBot["steer-e"]?.draft, "newer");
  const forE = notices().filter((n) => n.dedupeKey?.endsWith("steer-e"));
  assert.equal(forE.length, 1, "repeat refusals for one bot coalesce");
  assert.doesNotMatch(forE[0].message, /back in the message box/);
});

test("Send anyway: a freeze offers it, a hold offers Send when it lifts, an unmounted composer neither", () => {
  const sent: string[] = [];
  const unregister = registerSendAnyway("anyway-a", (text) => { sent.push(text); });
  const frozen = { code: "system_frozen" as const, reason: "reap", until: null };
  let cleared = false;
  const action = sendAnywayAction("anyway-a", "go on", frozen, () => { cleared = true; });
  assert.equal(action?.label, "Send anyway");
  assert.ok(action && "onClick" in action && action.onClick);
  action.onClick!();
  assert.deepEqual(sent, ["go on"]);
  assert.equal(cleared, true);
  assert.equal(sendAnywayAction("anyway-a", "go on", { ...frozen, code: "system_held" })?.label, "Send when it lifts");
  assert.equal(sendAnywayAction("anyway-a", "   ", frozen), undefined);
  assert.equal(sendAnywayAction("anyway-other", "go on", frozen), undefined);
  unregister();
  assert.equal(sendAnywayAction("anyway-a", "go on", frozen), undefined);
});

test("Send anyway on a refused chat message: the bubble offers it, one toast backs it up, it resends once", () => {
  installLocalStorage();
  const sent: string[] = [];
  const unregister = registerSendAnyway("anyway-b", (text) => { sent.push(text); });
  const frozen = { code: "system_frozen" as const, reason: "reap", until: null };
  useChatStore.setState({ bots: {} });
  useNotificationStore.getState().clear();
  useChatStore.getState().setMessages("anyway-b", [{ id: "u9", role: "user", content: "please look" }]);
  upsertGateNotice("anyway-b", "u9", frozen);
  upsertGateNotice("anyway-b", "u9", frozen);  // the second sync path: no second toast
  const messages = () => useChatStore.getState().getBotState("anyway-b").messages;
  assert.deepEqual(messages().find((m) => m.id === "u9")?.gateRefusal, { botId: "anyway-b", refusal: frozen, standalone: false });
  const toasts = useNotificationStore.getState().notifications.filter((n) => n.action?.label === "Send anyway");
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].durationMs, null, "stays until used or dismissed");
  // The bubble's own button: the same action, found from the message.
  refusedMessageAction("anyway-b", "u9", frozen)!.onClick!();
  assert.deepEqual(sent, ["please look"]);
  assert.deepEqual(messages().map((m) => m.id), []);
  // The backing toast goes with it, so its button can't send the text twice.
  assert.equal(useNotificationStore.getState().notifications.filter((n) => n.action?.label === "Send anyway").length, 0);
  unregister();
});

test("a refused steer under a freeze keeps its bubble and text there, and Send anyway resends it", () => {
  installLocalStorage();
  const sent: string[] = [];
  const unregister = registerSendAnyway("anyway-c", (text) => { sent.push(text); });
  const frozen = { code: "system_frozen" as const, reason: "reap", until: null };
  useChatStore.setState({ bots: {} });
  useNotificationStore.getState().clear();
  useChatStore.getState().setMessages("anyway-c", [{ id: "s1", role: "user", content: "steer me" }]);
  useChatUiStore.getState().setDraft("anyway-c", "");
  settleRefusedSteer("anyway-c", "s1", "steer me", frozen);
  const messages = () => useChatStore.getState().getBotState("anyway-c").messages;
  assert.equal(messages()[0].gateRefusal?.standalone, true);
  assert.equal(useChatUiStore.getState().byBot["anyway-c"]?.draft, "", "the bubble keeps the text; no second copy");
  const [toast] = useNotificationStore.getState().notifications;
  assert.equal(toast.action?.label, "Send anyway");
  assert.equal(toast.durationMs, null);
  refusedMessageAction("anyway-c", "s1", frozen)!.onClick!();
  assert.deepEqual(sent, ["steer me"]);
  assert.deepEqual(messages(), []);
  assert.equal(useNotificationStore.getState().notifications.length, 0, "the toast went with the bubble");
  unregister();
});
