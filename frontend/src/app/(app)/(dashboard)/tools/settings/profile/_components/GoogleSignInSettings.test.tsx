import assert from "node:assert/strict";
import { after, afterEach, before, mock, test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import type { OidcSettings, OidcSettingsView } from "@/lib/auth/oidcSettings";
import { ConfirmHost } from "@/lib/ui/confirmAction";

const win = new Window({ url: "https://hub.example.com/ops/system" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh() {} } });
const settings: OidcSettings = {
  revision: 1, providers: [],
  google: {
    redirectUri: "https://hub.example.com/api/auth/callback/google", error: null,
    provider: { providerId: "google", displayName: "Google", discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration", clientId: "" },
  },
};
let GoogleSignInSettings: typeof import("./GoogleSignInSettings").GoogleSignInSettings;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | null = null;
let client: QueryClient | null = null;
before(async () => {
  ({ GoogleSignInSettings } = await import("./GoogleSignInSettings"));
  ({ createRoot } = await import("react-dom/client"));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  client?.clear();
  client = null;
  document.body.replaceChildren();
});
after(() => win.happyDOM.close());

async function render(view: OidcSettingsView) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["auth", "oidc-settings"], view);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<QueryClientProvider client={client!}><GoogleSignInSettings /><ConfirmHost /></QueryClientProvider>));
}
function button(text: string) {
  const item = [...document.querySelectorAll("button")].find((b) => b.textContent === text);
  assert.ok(item, `Missing button: ${text}`);
  return item;
}

for (const kind of ["off", "sign-in", "forbidden"] as const) {
  test(`${kind} shows dormant guidance but no configuration controls`, async () => {
    await render({ kind });
    assert.match(document.body.textContent ?? "", /Sign in with Google/);
    assert.ok(document.querySelector("input") === null);
    assert.equal([...document.querySelectorAll("button")].some((b) => b.textContent === "Configure Google"), false);
  });
}

test("admin sees exact setup guide and a single portaled editor with blank secret", async () => {
  await render({ kind: "admin", settings });
  assert.match(document.body.textContent ?? "", /https:\/\/hub\.example\.com\/api\/auth\/callback\/google/);
  assert.match(document.body.textContent ?? "", /Web application/);
  assert.ok(document.querySelector('a[href="https://console.cloud.google.com/projectselector2/auth/overview"]'));
  assert.match(document.body.textContent ?? "", /Download JSON/);
  assert.match(document.body.textContent ?? "", /openid profile email/);
  assert.match(document.body.textContent ?? "", /Link Google/);
  await act(async () => button("Configure Google").click());
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  await act(async () => (dialog.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  assert.equal((document.querySelector("#google-client-secret") as HTMLInputElement).value, "");
  const clientSecret = document.querySelector("#google-client-secret")!;
  assert.ok(clientSecret.hasAttribute("data-secret-field"));
  assert.notEqual((clientSecret as HTMLInputElement).type, "password");
  assert.equal(button("Save Google settings").disabled, true);
  assert.equal(document.querySelectorAll("#google-client-secret").length, 1);
  await act(async () => button("Cancel").click());
  await act(async () => button("Discard").click());
  assert.ok(document.querySelector('[role="dialog"]') === null);
});

test("client JSON stays in the editor until explicit save, with a non-blocking redirect warning", async (t) => {
  const respond: typeof fetch = async () => new Response(null, { status: 200 });
  const fetchSpy = t.mock.method(globalThis, "fetch", respond);
  const localWrite = t.mock.method(win.localStorage, "setItem");
  const sessionWrite = t.mock.method(win.sessionStorage, "setItem");
  await render({ kind: "admin", settings });
  await act(async () => button("Configure Google").click());
  const picker = win.document.querySelector("#google-client-json");
  assert.ok(picker instanceof win.HTMLInputElement);
  const upload = async (body: unknown) => {
    const file = { size: 256, text: async () => JSON.stringify(body) };
    Object.defineProperty(picker, "files", { configurable: true, value: [file] });
    await act(async () => picker.dispatchEvent(new win.Event("change", { bubbles: true })));
    assert.equal(picker.value, "");
  };
  await upload({ installed: { client_id: "fixture", client_secret: "refused-secret" } });
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Desktop app client/);
  assert.ok(document.querySelector("#google-client-secret") === null);
  const fakeSecret = "fake-test-secret";
  await upload({ web: { client_id: "fixture.apps.googleusercontent.com", client_secret: fakeSecret, redirect_uris: [] } });
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Google won't send you back here/);
  assert.ok(document.querySelector('[role="alert"]')?.textContent?.includes(settings.google.redirectUri));
  assert.equal(document.querySelector<HTMLInputElement>("#google-client-secret")?.value, fakeSecret);
  assert.equal(button("Save Google settings").disabled, false);
  assert.equal(fetchSpy.mock.callCount(), 0);
  assert.equal(localWrite.mock.callCount(), 0);
  assert.equal(sessionWrite.mock.callCount(), 0);
  await act(async () => button("Save Google settings").click());
  const saves = fetchSpy.mock.calls.filter(({ arguments: args }) => args[0] === "/api/auth/oidc/providers");
  assert.equal(saves.length, 1);
  const [, request] = saves[0]!.arguments;
  assert.equal(request?.method, "PUT");
  assert.deepEqual(JSON.parse(String(request?.body)), {
    providers: [{ ...settings.google.provider, clientId: "fixture.apps.googleusercontent.com" }],
    expectedRevision: settings.revision,
    secrets: { google: fakeSecret },
  });
  assert.equal(localWrite.mock.callCount(), 0);
  assert.equal(sessionWrite.mock.callCount(), 0);
});

test("invalid origin explains the problem and cannot enable Google", async () => {
  await render({ kind: "admin", settings: { ...settings, google: { ...settings.google, error: "Google sign-in requires HTTPS." } } });
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /requires HTTPS/);
  await act(async () => button("Configure Google").click());
  await act(async () => (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  assert.equal(button("Save Google settings").disabled, true);
});
