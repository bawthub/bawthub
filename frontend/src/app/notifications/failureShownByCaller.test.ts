import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { browseMedia, deleteMedia, type MediaAsset } from "@/app/(app)/(dashboard)/tools/media/api";
import { integrationsApi, keepApi } from "@/app/integrations/api";
import { nextcloudApi } from "@/app/integrations/nextcloudApi";
import { taskQuery } from "@/app/(app)/(dashboard)/tasks/_components/TaskLoad";
import { scheduleMutation, scheduleRequest } from "@/app/(app)/(dashboard)/tools/schedules/api";
import { useThreadStore } from "@/app/chat/threads/useThreadStore";
import { agentsApi } from "@/app/tasks/api";
import { mediaModelsApi } from "@/app/models/mediaModels";
import type { ProviderUsage } from "@/app/chat/useUsage";
import { balanceRequest } from "@/app/providers/ProviderBalanceControl";
import { isEmbeddingOnly, searchLibrary } from "@/app/models/ollamaLibrary";
import { toolsApi } from "@/app/tools/api";
import { getSignInSecurity, listConnectedApps, listPersonalTokens } from "@/lib/auth/authClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { requestJson } from "@/lib/apiClient";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { markFailureReported } from "@/lib/requestError";
import { fetchHealthChecks } from "@/lib/systemHealthApi";
import { chatUploadFile } from "@/lib/uploads";
import { installGlobalErrorNotifier } from "./installGlobalErrorNotifier";
import { fetchNotifierSettled, installGlobalFetchNotifier } from "./installGlobalFetchNotifier";
import { isServerOutage, resetServerOutage } from "./serverOutage";

const titles = () => useNotificationStore.getState().notifications.map((n) => n.title);
const clear = () => useNotificationStore.getState().clear();

let status = 500;
let auth: "up" | "down" | "expired" = "up";
let reloads = 0;
const sent: { mark: string | null }[] = [];
const listeners = new Map<string, (event: unknown) => void>();
const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url === "/api/chat/auth") {
    if (auth === "down") throw new TypeError("Failed to fetch");
    return auth === "expired" ? { type: "opaqueredirect", status: 0, ok: false } as Response : Response.json({ entity_id: "operator" });
  }
  sent.push({ mark: new Headers(init?.headers).get("X-BawtHub-Background") });
  if (status === 0) throw new TypeError("Failed to fetch");
  return status === 500 ? Response.json({ detail: "It broke" }, { status }) : new Response("<html>gateway</html>", { status });
};
Object.defineProperty(globalThis, "window", { configurable: true, value: {
  location: { origin: "https://app.example.com", reload: () => { reloads++; } },
  addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, listener); },
  removeEventListener: (type: string) => { listeners.delete(type); },
  dispatchEvent: () => true,
  fetch: send,
} });
installGlobalFetchNotifier();
installGlobalErrorNotifier();
globalThis.fetch = window.fetch;

test("a 500 raises the toast unless the caller shows it, and the caller gets the reason either way", async () => {
  clear();
  await assert.rejects(requestJson("/api/thing", failureShownByCaller()), /It broke/);
  await fetchNotifierSettled();
  assert.deepEqual(titles(), []);
  await assert.rejects(requestJson("/api/thing"), /It broke/);
  await fetchNotifierSettled();
  assert.deepEqual(titles(), ["Server error (500)"]);
});

test("a server that is down still raises the outage notice for such a request", async () => {
  for (const down of [502, 0]) {
    clear();
    status = down;
    auth = "down";
    await assert.rejects(requestJson("/api/thing", failureShownByCaller()));
    await fetchNotifierSettled();
    assert.equal(isServerOutage(), true, `status ${down}`);
    assert.equal(titles().length, 1);
    resetServerOutage();
  }
  status = 500;
  auth = "up";
});

test("only requests whose failure is on screen carry the mark", async () => {
  const { signal } = new AbortController();
  const asset = { asset_id: "ma_test" } as MediaAsset;
  const picture = new File(["x"], "a.png", { type: "image/png" });
  const image = { kind: "image", provider: "openai", model_id: "m" } as const;
  const requests: Record<string, [mark: string | null, run: () => Promise<unknown>]> = {
    "media list": ["shown", () => browseMedia(new URLSearchParams(), signal)],
    "media delete": ["shown", () => deleteMedia(asset, "operator")],
    "library upload": ["shown", () => chatUploadFile(picture, { library: true })],
    "chat upload": [null, () => chatUploadFile(picture)],
    "model test": ["shown", () => mediaModelsApi.test(image)],
    "model add": ["shown", () => mediaModelsApi.add(image, false)],
    "model rename": [null, () => mediaModelsApi.rename(1, "New name")],
    "library search": ["shown", () => searchLibrary("sample", signal)],
    "embedding check": [null, () => isEmbeddingOnly("sample", signal)],
    "all settings": ["shown", () => toolsApi.getAllRuntimeSettings()],
    "integrations": ["shown", () => integrationsApi.list()],
    "balance save": ["shown", () => balanceRequest({ provider: "sample_api" } as ProviderUsage, 5)],
    "integration removal": [null, () => integrationsApi.disconnect("sample")],
    "Keep notes": ["shown", () => keepApi.list("google-keep")],
    "Talk rooms": ["shown", () => nextcloudApi.rooms()],
    "Talk sign-in": [null, () => nextcloudApi.login("https://cloud.example.com")],
    "users": ["shown", () => toolsApi.getProfiles("user")],
    "monitor list": ["shown", () => fetchHealthChecks(failureShownByCaller())],
    "monitors elsewhere": [null, () => fetchHealthChecks()],
    "sign-in security": ["shown", () => getSignInSecurity()],
    "connection tokens": ["shown", () => listPersonalTokens()],
    "connected apps": ["shown", () => listConnectedApps()],
    "schedule change": ["shown", () => scheduleMutation("operator", "/s1/pause")],
    "schedule list": [null, () => scheduleRequest("operator")],
    "task in its popup": ["shown", () => new QueryClient().fetchQuery({ ...taskQuery("TASK-1"), retry: false })],
    "task elsewhere": [null, () => agentsApi.getTask("TASK-1")],
    "conversation rename": ["shown", () => useThreadStore.getState().renameThread("bot-a", "operator", "t1", "New name")],
    "conversation removed from the list": ["shown", () => useThreadStore.getState().deleteThread("bot-a", "operator", "t1", failureShownByCaller())],
    "private conversation ended": [null, () => useThreadStore.getState().deleteThread("bot-a", "operator", "t1")],
    "bot profile elsewhere": [null, () => toolsApi.getBotProfile("bot-a")],
  };
  for (const [name, [mark, run]] of Object.entries(requests)) {
    sent.length = 0;
    await run().catch(() => {});
    assert.deepEqual(sent.map((request) => request.mark), [mark], name);
  }
  await fetchNotifierSettled();
});

test("an error the page shows isn't raised again as uncaught; any other one is", () => {
  clear();
  const shown = new Error("Could not load /models/A.vrm");
  markFailureReported(shown);
  listeners.get("error")!({ error: shown, message: shown.message });
  assert.deepEqual(titles(), []);
  listeners.get("error")!({ error: new Error("Something else"), message: "Something else" });
  assert.deepEqual(titles(), ["Unexpected error"]);
});

test("an expired sign-in still sends such a request to sign-in", async () => {
  clear();
  auth = "expired";
  await assert.rejects(requestJson("/api/thing", failureShownByCaller()));
  await fetchNotifierSettled();
  assert.equal(reloads, 1);
  assert.deepEqual(titles(), []);
  auth = "up";
});
