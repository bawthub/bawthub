import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import React, { act, useEffect } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";

const window = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let mounts = 0;
mock.module("@/app/(app)/(fullscreen)/avatar/page", { defaultExport: function Viewer() { useEffect(() => { mounts += 1; }, []); return null; } });
const prefs = { get: (_key: string, fallback: unknown) => fallback, set: () => {}, loading: false };
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => prefs } });
mock.module("@/app/(app)/(fullscreen)/_botShell/useBotRouteState", { namedExports: { useBotRouteState: () => "valid", useBotAliasTarget: () => null } });
mock.module("@/app/chat/stream/focusRegistry", { namedExports: { useFocusSurface: () => {} } });

test("switching bots from /avatar changes the address and keeps the loaded avatar (TASK-3943)", async () => {
  // routes.tsx reads import.meta.env (Vite) at load, so take its paths and pages from the source.
  const source = readFileSync(new URL("../../routes.tsx", import.meta.url), "utf8");
  const table = [...source.matchAll(/path: "(avatar(?:\/:bot\??)?)", element: <S><(\w+) /g)].map((m) => ({ path: m[1], page: m[2] }));
  const { default: AvatarBotPage } = await import("@/app/(app)/(fullscreen)/avatar/[bot]/page");
  const { default: AvatarPage } = await import("@/app/(app)/(fullscreen)/avatar/page");
  const pages: Record<string, React.ComponentType> = { AvatarBotPage, AvatarPage };
  const { useAppStore } = await import("@/app/useAppStore");
  const { useNavigateToBot } = await import("@/app/useNavigateToBot");
  const { createRoot } = await import("react-dom/client");
  let go: ReturnType<typeof useNavigateToBot>;
  function Shell() { go = useNavigateToBot(); return <Outlet />; }
  const router = createMemoryRouter(
    [{ element: <Shell />, children: table.map(({ path, page }) => ({ path, element: React.createElement(pages[page]) })) }],
    { initialEntries: ["/avatar"] },
  );
  useAppStore.setState({ selectedBot: "ada" });
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>,
  ));
  assert.equal(useAppStore.getState().selectedBot, "ada", "plain /avatar keeps the selected bot");
  for (const bot of ["bob", "cam"]) {
    await act(async () => go(bot as Parameters<typeof go>[0]));
    assert.equal(router.state.location.pathname, `/avatar/${bot}`);
    assert.equal(useAppStore.getState().selectedBot, bot);
  }
  await act(async () => { await router.navigate(-1); });
  assert.equal(useAppStore.getState().selectedBot, "bob", "Back returns to the bot before");
  assert.equal(mounts, 1, "the viewer is never remounted");
  await act(async () => root.unmount());
});
