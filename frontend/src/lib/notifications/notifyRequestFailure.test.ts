import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { RequestError } from "@/lib/requestError";
import { UNREADABLE_IMAGE_MESSAGE, UnreadableImageError } from "@/lib/readImageFile";
import { notifyImageUploadFailures, notifyRequestFailure, unreportedFailureCount } from "./notifyRequestFailure";
import { useNotificationStore } from "./useNotificationStore";

const errors = () => useNotificationStore.getState().notifications.filter((n) => n.tone === "error");

beforeEach(() => useNotificationStore.setState({ notifications: [] }));

test("a 5xx the fetch notifier already showed is not toasted again", () => {
  assert.equal(notifyRequestFailure(new RequestError("boom", 500), "Couldn't save"), false);
  assert.equal(errors().length, 0);
});

test("a 503 gate refusal remains caller-visible instead of being suppressed", async () => {
  const { ApiError } = await import("@/lib/apiClient");
  const message = "system_frozen: runtime maintenance";
  assert.equal(notifyRequestFailure(new ApiError(message, 503, message), "Couldn't move"), true);
  assert.equal(errors()[0]?.message, message);
});

test("a 4xx rejection shows the server's message", () => {
  assert.equal(notifyRequestFailure(new RequestError("Title is required", 400), "Couldn't save"), true);
  assert.equal(errors()[0]?.message, "Title is required");
});

test("a batch summary skips rejections the fetch notifier already showed", () => {
  const shown = { status: "rejected", reason: new RequestError("boom", 500) } as const;
  const other = { status: "rejected", reason: new Error("offline") } as const;
  const ok = { status: "fulfilled", value: 1 } as const;
  assert.equal(unreportedFailureCount([shown, ok]), 0);
  assert.equal(unreportedFailureCount([shown, other, other]), 2);
});

test("a plain error or non-error falls back as before", () => {
  notifyRequestFailure(new Error("offline"), "Couldn't save");
  notifyRequestFailure("weird", "Couldn't save");
  assert.deepEqual(errors().map((n) => n.message).sort(), ["Couldn't save", "offline"]);
});

test("a 5xx through the real fetch wrapper and API clients toasts once", async () => {
  const { installGlobalFetchNotifier, fetchNotifierSettled } = await import("@/app/notifications/installGlobalFetchNotifier");
  const { uploadImage } = await import("@/lib/uploads");
  const { agentsApi } = await import("@/app/tasks/api");
  const { requestJson } = await import("@/lib/apiClient");
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const fakeWindow = {
    location: { origin: "https://app.bawthub.com", reload: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url === "/api/chat/auth") return Response.json({ entity_id: "operator" });
      if (url === "/api/gate-refusal") return Response.json({ detail: "system_frozen: runtime maintenance" }, { status: 503 });
      return Response.json({ error: "forced failure" }, { status: 500 });
    },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: fakeWindow });
  try {
    installGlobalFetchNotifier();
    globalThis.fetch = window.fetch;
    for (const attempt of [
      () => uploadImage("data:image/png;base64,AA==", "a.png", { taskId: "t1" }),
      () => agentsApi.updateProject("p1", { contextPrompt: "draft" }),
    ]) {
      useNotificationStore.setState({ notifications: [] });
      await attempt().then(
        () => assert.fail("expected the request to fail"),
        (err: unknown) => notifyRequestFailure(err, "Couldn't save", { source: "Tasks" }),
      );
      await fetchNotifierSettled();
      assert.deepEqual(errors().map((n) => n.source), ["fetch"]);
    }
    useNotificationStore.setState({ notifications: [] });
    await requestJson("/api/gate-refusal").then(
      () => assert.fail("expected the gate to refuse the action"),
      (err: unknown) => notifyRequestFailure(err, "Couldn't move", { source: "Models" }),
    );
    await fetchNotifierSettled();
    assert.deepEqual(errors().map(n => [n.source, n.message]), [["Models", "system_frozen: runtime maintenance"]]);
  } finally {
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});

test("images whose file is gone get their own message, apart from the batch summary", () => {
  const gone = { status: "rejected", reason: new UnreadableImageError() } as const;
  const other = { status: "rejected", reason: new Error("offline") } as const;
  notifyImageUploadFailures([gone, gone], (n) => `Couldn't upload ${n}`);
  assert.deepEqual(errors().map((n) => n.message), [UNREADABLE_IMAGE_MESSAGE]);
  notifyImageUploadFailures([other], (n) => `Couldn't upload ${n}`);
  assert.ok(errors().some((n) => n.message === "Couldn't upload 1"));
});
