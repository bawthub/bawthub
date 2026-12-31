// TASK-4773: picking the current default again on System jobs saves it as the user's own choice.
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import { JOB_MODEL_NOTE } from "@/app/tools/jobModel";
import { GLOBAL_SETTINGS, runtimeSettingsKey } from "@/app/tools/runtimeSettings";
import type { ModelEndpoint } from "@/lib/api-types";
import JobModelsSection from "./JobModelsSection";

const window = new Window({ url: "http://localhost/ops/automation" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const online = {
  id: 7, model_id: 7, access_path_id: 1, model_key: "small", display_name: "Small", model_vendor: "openai",
  access_vendor: "openai", access_path_key: "hosted", protocol: "openai-chat", auth_mechanism: "api-key",
  eligibility: { eligible: true, state: "ok", reason: null },
} as unknown as ModelEndpoint;

test("the same model picked again on System jobs is saved, after the picker says what it can send", async (t) => {
  const saved: unknown[][] = [];
  t.mock.method(toolsApi, "setRuntimeSetting", async (...args: unknown[]) => { saved.push(args); return {}; });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false }, mutations: { retry: false } } });
  client.setQueryData(["config-schema"], { settings: { maintenance_model: { ui_widget: "model", label: "Default job model", help: "Help." } } });
  client.setQueryData(runtimeSettingsKey(GLOBAL_SETTINGS), { settings: [{ key: "maintenance_model", value: "small@hosted" }] });
  client.setQueryData(["model-catalog", "endpoints", "scope", "jobs"], [online]);
  await act(async () => root.render(<QueryClientProvider client={client}><JobModelsSection /></QueryClientProvider>));

  assert.match(host.textContent ?? "", /Automatic choice\./);
  await act(async () => host.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  assert.ok(dialog.textContent?.includes(JOB_MODEL_NOTE), "said before a pick");
  const current = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Small"))!;
  await act(async () => current.click());
  await settle();

  assert.equal(saved.length, 1);
  assert.ok(JSON.stringify(saved[0]).includes("small@hosted"));
  assert.match(host.textContent ?? "", /You chose this default\./);
  await act(async () => root.unmount());
});
