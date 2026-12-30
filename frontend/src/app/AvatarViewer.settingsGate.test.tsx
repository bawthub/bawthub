import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { isFailureReported } from "@/lib/requestError";

const window = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  ResizeObserver: { configurable: true, value: window.ResizeObserver ?? class { observe() {} unobserve() {} disconnect() {} } },
  MutationObserver: { configurable: true, value: window.MutationObserver },
});

// The real viewer, without WebGL, voice or chat. The Canvas mock reports the
// AvatarModel element it would draw, so "a frame" here is the props the model
// would first render with.
type ModelProps = { modelPath: string; meshVisibility: Record<string, boolean>; onModelDiscovered?: (info: unknown) => void };
const drawn: ModelProps[] = [];
let lastModel: ModelProps | null = null;
/** What the viewer does when the model's file can't be loaded. */
let failModel: () => void = () => {};
/** What React asks the viewer's error boundary first, before the canvas reports the error to the window. */
let catchError: (error: Error) => void = () => {};
function FakeModel() { return null; }
function findModel(node: React.ReactNode): ModelProps | null {
  let hit: ModelProps | null = null;
  React.Children.forEach(node, (child) => {
    if (hit || !React.isValidElement(child)) return;
    const el = child as React.ReactElement<{ children?: React.ReactNode } & ModelProps>;
    const { onError } = el.props as { onError?: () => void };
    if (onError) {
      failModel = onError;
      catchError = (el.type as unknown as { getDerivedStateFromError: (error: Error) => void }).getDerivedStateFromError;
    }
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
type Toolbar = { onModelSwitch: (path: string) => void; conversationOpen: boolean; studioOpen: boolean; onToggleConversation: () => void; onToggleStudio: () => void };
let toolbar: Toolbar | null = null;
let sheet: { open: boolean; covered?: boolean } | null = null;
mock.module("./AvatarToolbar", { defaultExport: (p: Toolbar) => { toolbar = p; switchModel = p.onModelSwitch; return null; } });
type Panel = { onArmSpaceChange: (value: number) => void; onModelDeleted: (path: string) => void };
let panel: Panel | null = null;
mock.module("./AvatarControlPanel", { defaultExport: (p: Panel) => { panel = p; return null; } });
for (const m of ["./chat/StandaloneComposer", "./avatar/CameraRig",
  "./avatar/BoneTestEffect", "./chat/DockedQuestion"]) {
  mock.module(m, { defaultExport: () => null });
}
mock.module("./avatar/AvatarConversation", { defaultExport: (p: { open: boolean; covered?: boolean }) => { sheet = p; return null; } });
type LoaderProps = { error: string | null; onRetry: () => void; onPickModel: (path: string) => void; otherModels: { path: string }[] };
let loader: LoaderProps | null = null;
mock.module("./avatar/FullScreenLoader", { defaultExport: (p: LoaderProps) => { loader = p; return null; } });
mock.module("./avatar/AvatarSubtitles", { defaultExport: Object.assign(() => null, { CallHeardBubble: () => null }) });
mock.module("./SceneLighting", { defaultExport: Object.assign(() => null, { DEFAULT_SCENE_SETTINGS: {}, TONE_CURVES: {} }) });
mock.module("./VoiceCallContext", { namedExports: { useVoiceCall: () => ({ outputAnalyserRef: { current: null }, callBot: null, isInCall: false }) } });
mock.module("./voiceCallControls", { namedExports: { useVoiceCallControls: (sel: (s: object) => unknown) => sel({ botReply: "", pendingSubmit: null, liveUserText: "", controls: null }) } });
mock.module("./useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "/api" } });
const streams = { streams: {}, getStreamsForBot: () => [], cancelStream: () => {} };
mock.module("./chat/stream/ChatStreamContext", { namedExports: { useChatStream: () => streams, useChatStreamSummary: () => ({ streamingBotIds: [] }) } });
type FakePrefs = { get: () => string | undefined; set: (key: string, value: unknown) => void; loading: boolean; loadError?: boolean };
let prefs: FakePrefs = { get: () => undefined, set: () => {}, loading: false };
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => prefs } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [], isLoading: false }), isAgentBot: () => false } });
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

// TASK-3889: which avatar is drawn, and when nothing may be.
test("waits for the saved avatar, follows a new one without saving it, and holds one that killed the page", async (t) => {
  const { default: AvatarViewer } = await import("./AvatarViewer");
  const { createRoot } = await import("react-dom/client");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: unknown) => new Response(String(input).includes("presets") ? "[]" : "null"));
  const saved: unknown[] = [];
  const setPrefs = (path: string | undefined, loading: boolean) => {
    let value = path;
    prefs = { get: () => value, set: (_k, v) => { saved.push(v); value = v as string; }, loading };
  };
  drawn.length = 0;
  setPrefs(undefined, true);
  const host = document.createElement("div");
  const root = createRoot(host as unknown as Element);
  const render = async () => { await act(async () => root.render(<AvatarViewer />)); await settle(); };
  await render();
  assert.equal(drawn.length, 0, "nothing is loaded while the saved choice is on its way");

  prefs = { ...prefs, loadError: true }; // slow or failed; the store is retrying
  await render();
  assert.equal(drawn.length, 0, "a failed try doesn't load this browser's older choice");

  setPrefs("/models/B.vrm", false);
  await render();
  assert.deepEqual([...new Set(drawn.map((d) => d.modelPath))], ["/models/B.vrm"], "only the saved avatar is ever loaded");

  setPrefs("/models/A.vrm", false); // picked on another device
  await render();
  assert.equal(drawn.at(-1)!.modelPath, "/models/A.vrm");
  assert.deepEqual(saved, [], "following is not a pick");
  await act(async () => root.unmount());

  // The page was killed while A loaded.
  localStorage.setItem("bawthub-avatar-loading", JSON.stringify({ path: "/models/A.vrm", at: Date.now(), page: "killed" }));
  drawn.length = 0;
  const again = createRoot(host as unknown as Element);
  await act(async () => again.render(<AvatarViewer />));
  await settle();
  assert.equal(drawn.length, 0, "the same load is not repeated");
  assert.match(loader!.error ?? "", /closed last time while A was loading/);
  assert.deepEqual(loader!.otherModels.map((m) => m.path), ["/models/B.vrm"]);
  await act(async () => loader!.onRetry());
  await settle();
  assert.equal(drawn.at(-1)!.modelPath, "/models/A.vrm", "the user can still try");
  await act(async () => loader!.onPickModel("/models/B.vrm"));
  await settle();
  assert.equal(drawn.at(-1)!.modelPath, "/models/B.vrm");
  assert.deepEqual(saved, ["/models/B.vrm"], "picking another avatar saves it");
  await act(async () => again.unmount());
  assert.equal(localStorage.getItem("bawthub-avatar-loading"), null, "closing the viewer clears the mark");
});

test("Settings never closes the chat: beside it when wide, over it when narrow (TASK-3932)", async (t) => {
  const { default: AvatarViewer } = await import("./AvatarViewer");
  const { avatarChatRemembered, useAvatarPane } = await import("./avatar/avatarPane");
  const { useAppStore } = await import("@/lib/useAppStore");
  const { createRoot } = await import("react-dom/client");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: unknown) => new Response(String(input).includes("presets") ? "[]" : "null"));
  useAppStore.setState({ selectedBot: "sample" });
  const press = async (key: "onToggleConversation" | "onToggleStudio") => { await act(async () => toolbar![key]()); };
  const shown = () => ({ chat: toolbar!.conversationOpen, settings: toolbar!.studioOpen, menu: useAvatarPane.getState().bot });

  for (const width of [1440, 390]) {
    window.happyDOM.setViewport({ width, height: 900 });
    localStorage.clear();
    const root = createRoot(document.createElement("div") as unknown as Element);
    await act(async () => root.render(<AvatarViewer />));
    await settle();
    await press("onToggleConversation");
    await press("onToggleStudio");
    if (width === 1440) {
      assert.deepEqual(shown(), { chat: true, settings: true, menu: "sample" });
      await press("onToggleConversation");
      assert.deepEqual(shown(), { chat: false, settings: true, menu: null });
      await act(async () => useAvatarPane.getState().requestOpen());
      assert.deepEqual(shown(), { chat: true, settings: true, menu: "sample" }, "the Chat menu's Both keeps Settings");
    } else {
      assert.deepEqual(shown(), { chat: false, settings: true, menu: null });
      assert.deepEqual([sheet!.open, sheet!.covered], [true, true], "still mounted under Settings");
      assert.equal(avatarChatRemembered(), true, "the remembered choice is unchanged");
      await press("onToggleConversation");
      assert.deepEqual(shown(), { chat: true, settings: false, menu: "sample" }, "the chat button shows the covered chat");
      await press("onToggleStudio");
    }
    await press("onToggleStudio");
    assert.deepEqual(shown(), { chat: true, settings: false, menu: "sample" }, "closing Settings leaves the chat up");
    await act(async () => root.unmount());
  }
});

test("switching bots keeps the layout, and reopening the page restores it (TASK-3941)", async (t) => {
  const { default: AvatarViewer } = await import("./AvatarViewer");
  const { useAvatarPane } = await import("./avatar/avatarPane");
  const { useAppStore } = await import("@/lib/useAppStore");
  const { createRoot } = await import("react-dom/client");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: unknown) => new Response(String(input).includes("presets") ? "[]" : "null"));
  const select = async (bot: string) => { await act(async () => useAppStore.setState({ selectedBot: bot })); await settle(); };
  const shown = () => ({ chat: toolbar!.conversationOpen, menu: useAvatarPane.getState().bot });

  for (const width of [1440, 390]) {
    window.happyDOM.setViewport({ width, height: 900 });
    localStorage.clear();
    useAppStore.setState({ selectedBot: "ada" });
    const open = async () => {
      const root = createRoot(document.createElement("div") as unknown as Element);
      await act(async () => root.render(<AvatarViewer />));
      await settle();
      return root;
    };
    let root = await open();
    assert.deepEqual(shown(), { chat: false, menu: null }, "a new device starts as Avatar");
    await act(async () => useAvatarPane.getState().requestOpen());
    await select("bob"); // never opened here before
    assert.deepEqual(shown(), { chat: true, menu: "bob" }, "Both stays Both");
    await act(async () => root.unmount());
    root = await open();
    assert.deepEqual(shown(), { chat: true, menu: "bob" }, "reopening keeps Both");
    await act(async () => useAvatarPane.getState().requestClose());
    await select("ada"); // last left in Both
    assert.deepEqual(shown(), { chat: false, menu: null }, "Avatar stays Avatar");
    await act(async () => root.unmount());
    root = await open();
    assert.deepEqual(shown(), { chat: false, menu: null }, "reopening keeps Avatar");
    await act(async () => root.unmount());
  }
});

test("a missing avatar is replaced on screen only; a tweak is saved on leaving, but not after deleting", async (t) => {
  const { default: AvatarViewer } = await import("./AvatarViewer");
  const { createRoot } = await import("react-dom/client");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  const settingsWrites: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    if (init?.method && String(input).includes("/api/avatar/settings")) settingsWrites.push(JSON.parse(String(init.body)).modelPath);
    return new Response(String(input).includes("presets") ? "[]" : "null");
  });
  const picks: unknown[] = [];
  prefs = { get: () => "/models/gone.vrm", set: (_key, value) => picks.push(value), loading: false };
  drawn.length = 0;
  const open = async () => {
    const root = createRoot(document.createElement("div") as unknown as Element);
    await act(async () => root.render(<AvatarViewer />));
    await settle();
    await act(async () => lastModel!.onModelDiscovered!({ meshes: [], morphTargets: [], materials: [], boneCount: 0, embeddedAnimations: [], autoPresets: [] }));
    await settle();
    return root;
  };
  let root = await open();
  assert.equal(drawn.at(-1)!.modelPath, "/models/A.vrm");
  assert.deepEqual(picks, [], "every other device keeps the avatar the user picked");

  await act(async () => panel!.onArmSpaceChange(0.3));
  assert.deepEqual(settingsWrites, [], "still waiting for edits to pause");
  await act(async () => root.unmount());
  assert.deepEqual(settingsWrites, ["/models/A.vrm"]);

  // The only avatar: there is no other one to switch to.
  avatarStore.availableModels = [models[0]];
  try {
    root = await open();
    await act(async () => panel!.onArmSpaceChange(0.6));
    await act(async () => panel!.onModelDeleted("/models/A.vrm"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    await act(async () => root.unmount());
    assert.equal(settingsWrites.length, 1, "the deleted avatar's settings don't come back");
  } finally {
    avatarStore.availableModels = models;
  }
});

test("an avatar that can't be loaded stays picked, named in the message, and Try again is for it (TASK-4306)", async (t) => {
  const { default: AvatarViewer } = await import("./AvatarViewer");
  const { createRoot } = await import("react-dom/client");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: unknown) => new Response(String(input).includes("presets") ? "[]" : JSON.stringify(look("x"))));
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<AvatarViewer modelPath="/models/B.vrm" />));
  await settle();
  const failure = new Error("Could not load /models/B.vrm");
  catchError(failure);
  assert.equal(isFailureReported(failure), true, "the loader shows it, so the global pop-up stays quiet");
  await act(async () => failModel());
  assert.equal(loader!.error, "B couldn't be loaded.");
  assert.deepEqual(loader!.otherModels.map((m) => m.path), ["/models/A.vrm"]);
  await act(async () => loader!.onRetry());
  await settle();
  assert.equal(loader!.error, null);
  assert.equal(lastModel!.modelPath, "/models/B.vrm");
  await act(async () => root.unmount());
});
