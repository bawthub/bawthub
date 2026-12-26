// Unsaved profile edits: opening another user asks first; another tab of the same user doesn't.
import { win } from "../../../../chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, useNavigate, useSearchParams, type NavigateFunction } from "react-router-dom";

const nothing = () => null;
for (const path of ["@/app/_components/IdentityColorPicker", "./ProfileSummaryCard"]) mock.module(path, { defaultExport: nothing });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }) } });
mock.module("./PortraitEditor", { namedExports: { PortraitEditor: nothing } });
mock.module("./ProfileAvatarEditor", {
  namedExports: {
    ProfileAvatarEditor: ({ onChange }: { onChange: (avatar: string) => void }) =>
      <button type="button" data-testid="edit" onClick={() => onChange("🦊")}>Edit</button>,
  },
});

let ProfileEditor: typeof import("./ProfileEditor").default;
let NavigationGuards: typeof import("@/lib/navigationGuard").NavigationGuards;
let SaveBarScope: typeof import("@/lib/ui/SaveBar").SaveBarScope;
let ConfirmHost: typeof import("@/lib/ui/confirmAction").ConfirmHost;
before(async () => {
  Object.assign(globalThis, { CustomEvent: win.CustomEvent, Event: win.Event, sessionStorage: win.sessionStorage });
  ({ default: ProfileEditor } = await import("./ProfileEditor"));
  ({ NavigationGuards } = await import("@/lib/navigationGuard"));
  ({ SaveBarScope } = await import("@/lib/ui/SaveBar"));
  ({ ConfirmHost } = await import("@/lib/ui/confirmAction"));
});

test("unsaved edits to a user ask before the page shows another user or the list", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ entity_type: "user", entity_id: "alice", display_name: "Alice", attributes: [] }));
  const dialogs = () => document.querySelectorAll('[role="dialog"]').length;
  const stay = () => act(async () => {
    [...document.querySelectorAll("button")].find((el) => el.textContent === "Stay")!.click();
  });

  let go!: NavigateFunction;
  function Page() {
    go = useNavigate();
    const id = useSearchParams()[0].get("user");
    return id ? <ProfileEditor target={{ type: "user", id }} /> : <p>All users</p>;
  }
  win.happyDOM.setURL("http://localhost/users?user=alice");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  t.after(async () => { await act(async () => root.unmount()); client.clear(); });
  await act(async () => root.render(
    <QueryClientProvider client={client}><BrowserRouter><NavigationGuards>
      <SaveBarScope><Page /></SaveBarScope>
    </NavigationGuards><ConfirmHost /></BrowserRouter></QueryClientProvider>,
  ));
  for (let i = 0; i < 20 && !host.querySelector("[data-testid=edit]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  await act(async () => host.querySelector<HTMLElement>("[data-testid=edit]")!.click());
  const navigate = (to: string) => act(async () => { void go(to); });

  await navigate("/users?user=alice&tab=account");
  assert.equal(dialogs(), 0, "the same user's other tab keeps the edits");
  for (const elsewhere of ["/users?user=bob", "/users"]) {
    await navigate(elsewhere);
    assert.equal(dialogs(), 1, `${elsewhere} asks first`);
    await stay();
    assert.equal(dialogs(), 0);
    assert.ok(host.querySelector("[data-testid=page-save-bar]"), "staying keeps the edits");
  }
});
