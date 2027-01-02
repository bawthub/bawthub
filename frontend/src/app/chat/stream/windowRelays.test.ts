import assert from "node:assert/strict";
import test from "node:test";
import { relayWindowFrame } from "./windowRelays";

test("relayWindowFrame dispatches owned frames and ignores the rest", () => {
  const seen: Array<[string, unknown]> = [];
  const target = new EventTarget();
  const original = globalThis.window;
  Object.assign(globalThis, { window: target });
  for (const name of ["app:system-event", "app:bot-profile-changed", "app:auth-settings-changed"]) {
    target.addEventListener(name, (event) => seen.push([name, (event as CustomEvent).detail]));
  }
  try {
    const frame = { _type: "system_event", id: "7" };
    assert.equal(relayWindowFrame(frame), true);
    assert.equal(relayWindowFrame({ _type: "bot_profile_changed" }), true);
    assert.equal(relayWindowFrame({ _type: "auth_settings_changed" }), true);
    assert.equal(relayWindowFrame({ _type: "tool_event" }), false);
    assert.equal(relayWindowFrame({ _type: "constructor" }), false, "no prototype keys");
    assert.equal(relayWindowFrame(null), false);
    assert.deepEqual(seen.map(([name]) => name), ["app:system-event", "app:bot-profile-changed", "app:auth-settings-changed"]);
    assert.equal(seen[0][1], frame);
  } finally {
    Object.assign(globalThis, { window: original });
  }
});

const RELAYED: [name: string, event: string, frame: { _type: string }][] = [
  ["avatar_animation is relayed with its request (TASK-4985)", "app:avatar-animation", { _type: "avatar_animation", request_id: "r1", name: "Wave" } as { _type: string }],
  ["coming_up_changed is relayed with its list (TASK-4086)", "app:coming-up-changed", { _type: "coming_up_changed", items: [] } as { _type: string }],
  ["topic_report_saved is relayed with its row (TASK-4360)", "app:topic-report-saved", { _type: "topic_report_saved", report: { id: "r1" } } as { _type: string }],
  ["companion_memory is relayed with its rows (TASK-4090)", "app:companion-memory-changed", { _type: "companion_memory", memories: [] } as { _type: string }],
  ["services_changed is relayed with its rows (TASK-3210)", "app:services-changed", { _type: "services_changed", services: { services: [] } } as { _type: string }],
  ["computer_access_changed is relayed with its state (TASK-4073)", "app:computer-access-changed", { _type: "computer_access_changed", access: { allowed: true } } as { _type: string }],
  ["media_library_changed is relayed with its item (TASK-4176)", "app:media-library-changed", { _type: "media_library_changed", change: "added", item: { asset_id: "ma_1" } } as { _type: string }],
  ["media_models_changed is relayed with its library (TASK-4127)", "app:media-models-changed", { _type: "media_models_changed", models: [], defaults: { image: null, video: null } } as { _type: string }],
  ["bug_report_changed is relayed with where the report is (TASK-4919)", "app:bug-report-changed", { _type: "bug_report_changed", receipt: "r_1", state: "draft", new: true } as { _type: string }],
  ["search_settings_changed is relayed with its settings (TASK-4701)", "app:search-settings-changed", { _type: "search_settings_changed", settings: { providers: [] } } as { _type: string }],
  ["outside_ai_changed is relayed with its companies (TASK-4766)", "app:outside-ai-changed", { _type: "outside_ai_changed", companies: [] } as { _type: string }],
  ["helper_pcs is relayed with its rows (TASK-4948)", "app:helper-pcs", { _type: "helper_pcs", as_of: 1, helpers: [] } as { _type: string }],
];
for (const [name, event, frame] of RELAYED) test(name, () => {
  const target = new EventTarget();
  const original = globalThis.window;
  Object.assign(globalThis, { window: target });
  let detail: unknown = null;
  target.addEventListener(event, (sent) => { detail = (sent as CustomEvent).detail; });
  try {
    assert.equal(relayWindowFrame(frame), true);
    assert.equal(detail, frame);
  } finally {
    Object.assign(globalThis, { window: original });
  }
});
