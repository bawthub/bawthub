import assert from "node:assert/strict";
import { after, afterEach, before, mock, test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import type { SignInState } from "@/lib/auth/signInState";
import type { VoiceCallControls } from "../voiceCallControls";

const win = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let session: SignInState["kind"] = "signed-in";
let signedIn: () => void = () => {};
mock.module("@/lib/auth/signInState", {
  namedExports: { resolveSignInState: async () => ({ kind: session }), forgetSignedInData() {} },
});
mock.module("./SignInScreens", {
  namedExports: {
    AuthScreen: ({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) => <main><h1>{title}</h1>{description ? <p>{description}</p> : null}{children}</main>,
    SignInForm: ({ onDone }: { onDone: () => void }) => { signedIn = onDone; return null; },
    GateLoadingScreen: () => null,
    OwnerSetupForm: () => null,
  },
});
mock.module("@/lib/RecoverySurface", { namedExports: { RecoverySurface: () => null } });

let SignInGate: typeof import("./SignInGate").default;
let store: typeof import("../voiceCallControls").useVoiceCallControls;
let requireUserSelection: typeof import("@/lib/selectedUser").requireUserSelection;
let canAutoSignIn: typeof import("@/lib/auth/autoSignIn").canAutoSignIn;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: SignInGate } = await import("./SignInGate"));
  ({ useVoiceCallControls: store } = await import("../voiceCallControls"));
  ({ requireUserSelection } = await import("@/lib/selectedUser"));
  ({ canAutoSignIn } = await import("@/lib/auth/autoSignIn"));
  ({ createRoot } = await import("react-dom/client"));
});

const REASON = "Your call ended because you were signed out.";
const text = () => document.body.textContent ?? "";
let root: Root;

/** The app; like the call engine, it takes the call with it when it unmounts. */
function App() {
  React.useEffect(() => () => store.getState().setControls(null), []);
  return <p>the app</p>;
}

async function open() {
  session = "signed-in";
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><SignInGate><App /></SignInGate></QueryClientProvider>));
  assert.match(text(), /the app/);
}
const startCall = () => act(async () => store.getState().setControls({ inCall: true } as VoiceCallControls));
async function expire() {
  session = "sign-in";
  await act(async () => requireUserSelection());
  assert.match(text(), /Sign in to BawtHub/);
}

afterEach(async () => {
  await act(async () => root.unmount());
  store.getState().setControls(null);
  document.body.replaceChildren();
  win.sessionStorage.clear();
});
after(() => win.happyDOM.close());

test("a sign-in that expires during a call says why the call ended, and waits to be read", async () => {
  await open();
  await startCall();
  await expire();
  assert.ok(text().includes(REASON));
  assert.equal(canAutoSignIn(), false);
});

test("without a call it says nothing about one", async () => {
  await open();
  await expire();
  assert.ok(!text().includes(REASON));
  assert.equal(canAutoSignIn(), true);
});

test("signing in again clears the reason", async () => {
  await open();
  await startCall();
  await expire();
  session = "signed-in";
  await act(async () => signedIn());
  assert.match(text(), /the app/);
  await expire();
  assert.ok(!text().includes(REASON));
});
