import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emitAppEvent } from "@/lib/appEvents";

mock.module("./voiceProxyMode", { namedExports: { usesVoiceProxy: () => true } });
mock.module("./useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "/api" } });
mock.module("@/lib/preferences", {
  namedExports: { usePreferences: () => ({ loading: false }), usePreference: (_key: string, fallback: unknown) => [fallback, () => {}] },
});

let VoiceCapabilityProvider: typeof import("./VoiceCapability").VoiceCapabilityProvider;
let useVoiceConfigured: typeof import("./VoiceCapability").useVoiceConfigured;
let useChatVoiceControls: typeof import("./chat/useChatVoiceControls").useChatVoiceControls;
before(async () => {
  ({ VoiceCapabilityProvider, useVoiceConfigured } = await import("./VoiceCapability"));
  ({ useChatVoiceControls } = await import("./chat/useChatVoiceControls"));
});

function ChatVoiceConsumer() {
  const configured = useVoiceConfigured();
  const { effectiveVoiceId } = useChatVoiceControls("sample-bot", "pocket:sample", false);
  return <span>{configured ? effectiveVoiceId : "No voice"}</span>;
}

for (const configured of [false, true]) {
  test(`chat startup with voice configured=${configured}`, async () => {
    const capPath = "/api/system/capabilities";
    const requests: string[] = [];
    const capability = Promise.withResolvers<Response>();
    const fetchMock = mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
      requests.push(input);
      if (input === capPath) {
        assert.equal(new Headers(init?.headers).get("X-BawtHub-Background"), "1");
        return capability.promise;
      }
      return Response.json({ providers: [], voices: [] });
    });
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
    // The app shell has the health verdict cached before chat mounts; TASK-3208:
    // its Voice row carries provider health, so chat reads no provider list.
    client.setQueryData(["admin-access", ""], { isAdmin: true });
    client.setQueryData(["system-health"], {
      status: "ok", checkedAt: "2026-01-01T00:00:00.000Z", summary: { ok: 1, degraded: 0, down: 0 },
      checks: [{ id: null, slug: "voice.pipeline", name: "Voice pipeline", group: "Voice", kind: "http", critical: true,
        status: "ok", reason: null, since: null, latencyMs: null, children: [{ name: "tts.pocket", status: "ok", reason: null }] }],
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    notifyManager.setScheduler(queueMicrotask);
    try {
      await act(async () => root.render(<QueryClientProvider client={client}>
        <VoiceCapabilityProvider><ChatVoiceConsumer /><ChatVoiceConsumer /></VoiceCapabilityProvider>
      </QueryClientProvider>));
      assert.deepEqual(requests, [capPath]);
      assert.equal(host.textContent, "No voiceNo voice");
      await act(async () => capability.resolve(Response.json({ voice: configured, ops: true, nameService: true, bugReports: true })));
      assert.deepEqual(requests.toSorted(), (configured ? [
        capPath, "/api/v1/tts/voices", "/api/v1/tts/voices?only_available=false",
      ] : [capPath]).toSorted());
      assert.equal(host.textContent, configured ? "pocket:samplepocket:sample" : "No voiceNo voice");
    } finally {
      await act(async () => root.unmount());
      client.clear();
      host.remove();
      fetchMock.mock.restore();
    }
  });
}

const healthWith = (status: "ok" | "down", children?: Array<{ name: string; status: "ok" | "degraded" | "down"; reason: string | null }>) => ({
  status: "ok", checkedAt: new Date().toISOString(), summary: { ok: 1, degraded: 0, down: 0 },
  checks: [{ id: null, slug: "voice.pipeline", name: "Voice pipeline", group: "Voice", kind: "http", critical: true,
    status, reason: null, since: null, latencyMs: null, ...(children ? { children } : {}) }],
});

test("TASK-3208: a pushed verdict never starts a provider read; mount decides the fallback", async () => {
  const requests: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string) => {
    requests.push(input);
    return input === "/api/system/capabilities" ? Response.json({ voice: true, ops: true, nameService: true, bugReports: true }) : Response.json({ providers: [], voices: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  // An older voice backend (no tts.* children), down when chat loads.
  client.setQueryData(["system-health"], healthWith("down"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  notifyManager.setScheduler(queueMicrotask);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <VoiceCapabilityProvider><ChatVoiceConsumer /></VoiceCapabilityProvider>
    </QueryClientProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(requests.includes("/api/v1/tts/providers"), false);
    // It recovers: health_changed writes an OK verdict still without children.
    await act(async () => { client.setQueryData(["system-health"], healthWith("ok")); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(requests.includes("/api/v1/tts/providers"), false);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    fetchMock.mock.restore();
  }
});

test("TASK-3208: an older voice backend gets one fallback read on mount", async () => {
  const requests: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string) => {
    requests.push(input);
    return input === "/api/system/capabilities" ? Response.json({ voice: true, ops: true, nameService: true, bugReports: true }) : Response.json({ providers: [], voices: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  client.setQueryData(["system-health"], healthWith("ok", [{ name: "tts", status: "ok", reason: null }]));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  notifyManager.setScheduler(queueMicrotask);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <VoiceCapabilityProvider><ChatVoiceConsumer /><ChatVoiceConsumer /></VoiceCapabilityProvider>
    </QueryClientProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(requests.filter((r) => r === "/api/v1/tts/providers").length, 1);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    fetchMock.mock.restore();
  }
});

test("TASK-3208: resync decides the fallback from the completed health read, not the stale one", async () => {
  const requests: string[] = [];
  const healthRead = Promise.withResolvers<Response>();
  const fetchMock = mock.method(globalThis, "fetch", async (input: string) => {
    requests.push(input);
    if (input === "/api/system/capabilities") return Response.json({ voice: true, ops: true, nameService: true, bugReports: true });
    if (input.startsWith("/api/system/health")) return healthRead.promise;
    return Response.json({ providers: [], voices: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  // Older voice backend, cached down when chat mounts: no fallback yet.
  client.setQueryData(["system-health"], healthWith("down"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  notifyManager.setScheduler(queueMicrotask);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <VoiceCapabilityProvider><ChatVoiceConsumer /></VoiceCapabilityProvider>
    </QueryClientProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(requests.includes("/api/v1/tts/providers"), false);
    // Back to the tab; the health read outlasts the 250 ms resync callback.
    await act(async () => { emitAppEvent("app:resync", { reason: "wake" } as never); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
    assert.equal(requests.includes("/api/v1/tts/providers"), false);
    // It completes: recovered, still without provider children.
    await act(async () => { healthRead.resolve(Response.json(healthWith("ok"))); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    assert.equal(requests.filter((r) => r === "/api/v1/tts/providers").length, 1);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    fetchMock.mock.restore();
  }
});
