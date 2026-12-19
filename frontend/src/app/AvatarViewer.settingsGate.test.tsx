import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  ResizeObserver: { configurable: true, value: window.ResizeObserver ?? class { observe() {} unobserve() {} disconnect() {} } },
});

// The real viewer, without WebGL, voice or chat. The Canvas mock reports the
// AvatarModel element it would draw, so "a frame" here is the props the model
// would first render with.
type ModelProps = { modelPath: string; meshVisibility: Record<string, boolean>; onModelDiscovered?: (info: unknown) => void };
const drawn: ModelProps[] = [];
let lastModel: ModelProps | null = null;
function FakeModel() { return null; }
function findModel(node: React.ReactNode): ModelProps | null {
  let hit: ModelProps | null = null;
  React.Children.forEach(node, (child) => {
    if (hit || !React.isValidElement(child)) return;
    const el = child as React.ReactElement<{ children?: React.ReactNode } & ModelProps>;
    if (el.type === FakeModel) hit = el.props;
    else hit = findModel(el.props.children);
  });
  return hit;
}
mock.module("@react-three/fiber", { namedExports: {
  Canvas: ({ children }: { children: React.ReactNode }) => {
    const m = findModel(children);
    if (m) { lastModel = m; drawn.push({ modelPath: m.modelPath, meshVisibility: { ...m.meshVisibility } }); }
    return null;
  },
  useFrame: () => {}, useThree: () => ({}), useLoader: () => ({}),
} });
mock.module("./avatar/AvatarModel", { defaultExport: Object.assign(FakeModel, { clearAvatarModelCache: () => {} }) });
let switchModel: (path: string) => void = () => {};
mock.module("./AvatarToolbar", { defaultExport: (p: { onModelSwitch: (path: string) => void }) => { switchModel = p.onModelSwitch; return null; } });
for (const m of ["./AvatarControlPanel", "./chat/StandaloneComposer", "./avatar/AvatarConversation", "./avatar/CameraRig",
  "./avatar/FullScreenLoader", "./avatar/BoneTestEffect", "./chat/DockedQuestion"]) {
  mock.module(m, { defaultExport: () => null });
}
mock.module("./avatar/AvatarSubtitles", { defaultExport: Object.assign(() => null, { CallHeardBubble: () => null }) });
mock.module("./SceneLighting", { defaultExport: Object.assign(() => null, { DEFAULT_SCENE_SETTINGS: {} }) });
mock.module("./VoiceCallContext", { namedExports: { useVoiceCall: () => ({ outputAnalyserRef: { current: null }, callBot: null, isInCall: false }) } });
mock.module("./voiceCallControls", { namedExports: { useVoiceCallControls: (sel: (s: object) => unknown) => sel({ botReply: "", pendingSubmit: null, liveUserText: "", controls: null }) } });
mock.module("./useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "/api" } });
const streams = { streams: {}, getStreamsForBot: () => [], cancelStream: () => {} };
mock.module("./chat/stream/ChatStreamContext", { namedExports: { useChatStream: () => streams, useChatStreamSummary: () => ({ streamingBotIds: [], hydratedStreamingBotIds: [] }) } });
const prefs = { get: () => undefined, set: () => {} };
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => prefs } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [], isLoading: false }) } });
mock.module("./chat/useSplitView", { namedExports: { useIsWide: () => true, useSplitView: (sel: (s: object) => unknown) => sel({ pinnedBot: null }) } });
mock.module("./chat/usePendingQuestionsHydration", { namedExports: { usePendingQuestionsHydration: () => {} } });
mock.module("./chat/useChatVoiceControls", { namedExports: { useChatVoiceControls: () => ({ effectiveVoiceId: null }) } });
mock.module("./chat/voice/useChatVoicePrefs", { namedExports: { useChatVoicePrefs: () => ({ enabled: false }) } });
mock.module("./BawtHubConfigurator", { namedExports: { getVoiceDisplayName: () => "" } });
const models = [{ name: "A", path: "/models/A.vrm" }, { name: "B", path: "/models/B.vrm" }];
const avatarStore = {
  availableModels: models, modelsLoaded: true, animationClips: [], fetchModels: () => {}, fetchAnimations: () => {},
  bumpPhotoVersion: () => {}, pendingAnimation: null, clearPendingAnimation: () => {},
};
mock.module("./useAvatarStore", { namedExports: { useAvatarStore: () => avatarStore, DEFAULT_AVATAR_MODEL: "/models/A.vrm" } });

// Settings requests resolve when the test says so, in any order.
type Deferred = { path: string; resolve: (body: unknown) => void };
const pendingSettings: Deferred[] = [];
const writes: string[] = [];
const look = (garment: string) => ({ id: `s-${garment}`, meshVisibility: { [garment]: true, Wardrobe: false }, morphOverrides: {}, materialOverrides: {} });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

test("the model is drawn only with its own saved look; out-of-order settings and startup never save", async (t) => {
  const { default: AvatarViewer } = await import("./AvatarViewer");
  const { createRoot } = await import("react-dom/client");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== "GET") { writes.push(`${init.method} ${url}`); return new Response("{}"); }
    if (url.includes("/api/avatar/settings")) {
      const path = new URL(url, "http://x").searchParams.get("modelPath") ?? "";
      return new Promise<Response>((resolve) => pendingSettings.push({ path, resolve: (b) => resolve(new Response(JSON.stringify(b))) }));
    }
    return new Response(url.includes("presets") ? "[]" : "null");
  });

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<AvatarViewer modelPath="/models/A.vrm" />));
  await settle();

  // App is up, settings for A still in flight: nothing drawn yet.
  assert.equal(drawn.length, 0, "no model frame before its settings arrive");
  assert.deepEqual(pendingSettings.map((p) => p.path), ["/models/A.vrm"]);

  // Switch to B while A's request is still open, then resolve B before A.
  await act(async () => switchModel("/models/B.vrm"));
  await settle();
  assert.equal(drawn.length, 0, "still nothing drawn while B's settings are pending");
  const [a, b] = [pendingSettings.find((p) => p.path === "/models/A.vrm")!, pendingSettings.find((p) => p.path === "/models/B.vrm")!];
  assert.ok(b, "B's settings were requested");
  await act(async () => b.resolve(look("BDress")));
  await settle();
  await act(async () => a.resolve(look("ASkirt")));
  await settle();

  assert.ok(drawn.length > 0, "B is drawn once its settings land");
  for (const f of drawn) {
    assert.equal(f.modelPath, "/models/B.vrm", "only B is ever drawn");
    assert.equal(f.meshVisibility.BDress, true, "every B frame carries B's saved look");
    assert.equal(f.meshVisibility.ASkirt, undefined, "A's late settings never reach B");
  }
  assert.deepEqual(writes, [], "startup and switching save nothing");

  // A model re-reports the same discovery when its menu controls change
  // (TASK-3450). That must not hand it a fresh look object, or it recomputes,
  // reports again and loops until React gives up (#185).
  const discovery = {
    meshes: [{ name: "BDress" }, { name: "Wardrobe" }], morphTargets: [], materials: [], boneCount: 0,
    embeddedAnimations: [], autoPresets: [{ id: "auto-upper", name: "Upper Body", pos: [0, 1, 2], tgt: [0, 1, 0] }],
  };
  await act(async () => lastModel!.onModelDiscovered!(discovery));
  await settle();
  const firstLook = lastModel!.meshVisibility;
  await act(async () => lastModel!.onModelDiscovered!({ ...discovery }));
  await settle();
  assert.equal(lastModel!.meshVisibility, firstLook, "re-reported discovery keeps the same look object");

  await act(async () => root.unmount());
});
