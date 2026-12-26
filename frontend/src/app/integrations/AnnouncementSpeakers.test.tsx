import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { act } from "react";
import { Window } from "happy-dom";
import CredentialIntegrationCard from "./CredentialIntegrationCard";
import type { IntegrationDescriptor, SpeakerList } from "./api";

const card = (url: string, extra: Partial<IntegrationDescriptor> = {}): IntegrationDescriptor => ({
  id: "home-assistant", label: "Home Assistant", description: "", requirements: "", setup_url: "", auth_method: "credentials",
  configured: true, scopes: [], admin_scopes: [], limitations: "", reauthorization_required: false, has_unverified_credentials: false,
  client: { client_id: "", redirect_uri: "", has_client_secret: false },
  connection: { connected: true, account: null, status: "connected", connected_at: null },
  fields: [
    { name: "url", label: "URL", kind: "url", required: true, placeholder: "", value: url },
    { name: "token", label: "Token", kind: "secret", required: true, placeholder: "", set: true },
  ],
  requires_one_of: [], ...extra,
});
const den = { entity_id: "media_player.den", name: "Den", available: true };
const kitchen = { entity_id: "media_player.kitchen", name: "Kitchen", available: true };
const list = (extra: Partial<SpeakerList> = {}): SpeakerList =>
  ({ home: "http://ha.example", speakers: [den, kitchen], allowed: [], error: null, problem: null, ...extra });

type Call = { method: string; path: string; body?: { targets?: string[]; home?: string } };

/** Renders the card in a DOM; `answer` plays the backend. */
async function mount(t: TestContext, item: IntegrationDescriptor, answer: (call: Call) => unknown) {
  const window = new Window();
  const keys = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const previous = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  const calls: Call[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET", path: String(url).split("/v1/integrations")[1],
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const reply = answer(call);
    return reply instanceof Response ? reply : Response.json(reply);
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (next: IntegrationDescriptor) =>
    act(async () => root.render(<CredentialIntegrationCard item={next} onChanged={async () => {}} />));
  t.after(async () => {
    await act(async () => root.unmount());
    await window.happyDOM.close();
    keys.forEach((key, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  });
  await render(item);
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  return {
    calls, render, button,
    text: () => host.textContent ?? "",
    boxes: () => [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")],
    click: (element: HTMLElement | undefined) => { assert.ok(element); return act(async () => element.click()); },
    type: (name: string, value: string) => act(async () => {
      const input = host.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    }),
    save: () => act(async () => {
      host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    }),
  };
}

test("speakers start unchecked, and Save changes saves only the choice", async (t) => {
  let allowed: string[] = [];
  const ui = await mount(t, card("http://ha.example"), (call) => {
    if (call.method === "PUT") allowed = call.body?.targets ?? [];
    return list({ allowed });
  });
  assert.match(ui.text(), /Announcement speakersOff/);
  assert.deepEqual(ui.boxes().map((box) => box.checked), [false, false]);
  await ui.click(ui.boxes()[1]);
  assert.match(ui.text(), /Unsaved changes/);
  assert.ok(ui.button("Save and test connection"));
  await ui.save();
  assert.deepEqual(ui.calls.filter((c) => c.method === "PUT"),
    [{ method: "PUT", path: "/home-assistant/speakers", body: { targets: ["media_player.kitchen"], home: "http://ha.example" } }]);
  assert.match(ui.text(), /1 allowed/);
  assert.match(ui.text(), /Speakers saved\./);
  assert.doesNotMatch(ui.text(), /Unsaved changes/);
  await ui.click(ui.boxes()[1]);
  await ui.save();
  assert.deepEqual(allowed, []);
  assert.match(ui.text(), /Announcements are off\./);
});

test("a failed save keeps the choice and explains it", async (t) => {
  const ui = await mount(t, card("http://ha.example"), (call) =>
    call.method === "PUT" ? Response.json({ detail: "ha_unreachable" }, { status: 400 }) : list());
  await ui.click(ui.boxes()[0]);
  await ui.save();
  assert.match(ui.text(), /didn't answer at the saved URL/);
  assert.equal(ui.boxes()[0].checked, true);
  assert.match(ui.text(), /Unsaved changes/);
});

test("duplicate names show their entity ID, and a missing saved speaker can be removed", async (t) => {
  const ui = await mount(t, card("http://ha.example"), () => list({
    speakers: [den, { ...den, entity_id: "media_player.den_2" }, { ...kitchen, available: false }],
    allowed: [kitchen.entity_id],
  }));
  assert.match(ui.text(), /media_player\.den_2/);
  assert.match(ui.text(), /KitchenUnavailable/);
  assert.doesNotMatch(ui.text(), /media_player\.kitchen/);
  const gone = ui.boxes()[2];
  assert.equal(gone.checked, true);
  assert.equal(gone.disabled, false);
});

test("no compatible speakers reads differently from a failed lookup", async (t) => {
  const ui = await mount(t, card("http://ha.example"), () => list({ speakers: [] }));
  assert.match(ui.text(), /no speakers that can play announcements/);
  assert.ok(!ui.button("Retry"));
});

test("Retry after a lost request restores the saved speakers instead of clearing them", async (t) => {
  let up = false;
  const ui = await mount(t, card("http://ha.example"), () =>
    up ? list({ allowed: [den.entity_id] }) : Response.json({}, { status: 502 }));
  assert.match(ui.text(), /couldn't be loaded/);
  assert.ok(ui.button("Save changes"));
  up = true;
  await ui.click(ui.button("Retry"));
  assert.equal(ui.boxes()[0].checked, true);
  assert.doesNotMatch(ui.text(), /Unsaved changes|couldn't be loaded/);
});

test("Retry keeps a choice not saved yet", async (t) => {
  let error: string | null = "ha_unreachable";
  const ui = await mount(t, card("http://ha.example"), () => list({ allowed: [den.entity_id], error }));
  await ui.click(ui.boxes()[0]);
  error = null;
  await ui.click(ui.button("Retry"));
  assert.equal(ui.boxes()[0].checked, false);
  assert.match(ui.text(), /Unsaved changes/);
});

test("saving a different home loads its own speakers and drops the unsaved choice", async (t) => {
  const ui = await mount(t, card("http://ha.example"), (call) =>
    call.path === "/home-assistant/credentials" ? card("http://other.example") : list());
  await ui.click(ui.boxes()[0]);
  await ui.type("url", "http://other.example");
  await ui.save();
  await ui.render(card("http://other.example"));
  assert.equal(ui.boxes()[0].checked, false);
  assert.deepEqual(ui.calls.map((c) => `${c.method} ${c.path}`),
    ["GET /home-assistant/speakers", "PUT /home-assistant/credentials", "GET /home-assistant/speakers"]);
});

test("Test connection is one lookup: a failure shows once, and recovery clears it and fills the list", async (t) => {
  let up = false;
  const ui = await mount(t, card("http://ha.example"), () => up ? list({ allowed: [den.entity_id] }) : list({
    allowed: [den.entity_id], error: "ha_unreachable",
    speakers: [{ entity_id: den.entity_id, name: den.entity_id, available: false }],
  }));
  await ui.click(ui.button("Test connection"));
  assert.equal(ui.text().match(/didn't answer/g)?.length, 1);
  assert.doesNotMatch(ui.text(), /Working:/);
  up = true;
  await ui.click(ui.button("Test connection"));
  assert.doesNotMatch(ui.text(), /didn't answer|media_player/);
  assert.match(ui.text(), /Working: Home Assistant answered/);
  assert.deepEqual(ui.boxes().map((box) => box.checked), [true, false]);
  assert.ok(ui.calls.every((c) => c.method === "GET" && c.path === "/home-assistant/speakers"));
});

test("while the address is edited the old home's speakers are out of reach, and undoing it restores the draft", async (t) => {
  const ui = await mount(t, card("http://ha.example"), () => list());
  await ui.click(ui.boxes()[0]);
  await ui.type("url", "http://other.example");
  assert.equal(ui.boxes().length, 0);
  assert.match(ui.text(), /Save the new address first/);
  assert.match(ui.text(), /won't carry over/);
  await ui.type("url", "http://ha.example");
  assert.equal(ui.boxes()[0].checked, true);
  assert.match(ui.text(), /Unsaved changes/);
});

test("the field waits for a connection and stays off other integrations", async (t) => {
  const ui = await mount(t, card("", { configured: false }), () => list());
  assert.doesNotMatch(ui.text(), /Announcement speakers/);
  await ui.render(card("http://nas.example", { id: "object-store", label: "Object storage" }));
  assert.doesNotMatch(ui.text(), /Announcement speakers/);
  assert.equal(ui.calls.length, 0);
});
