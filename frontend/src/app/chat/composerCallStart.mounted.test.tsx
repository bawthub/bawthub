/**
 * TASK-2428: a call started from the chat composer, mounted for real
 * (happy-dom, createRoot) so effects and store subscriptions run.
 *
 * Mirrors the production wiring: the shell mounts the engine while
 * `isInCall || startRequested`, and settles the request from its committed
 * isInCall; the engine consumes the request and mirrors shouldConnect into the
 * shell's isInCall from an effect. A successful start must keep the engine
 * mounted through that mirror; a failed start must clear the request.
 */

import "./RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { consumeStartRequest, settleStartRequestInCall, useVoiceCallControls } from "../voiceCallControls";

const lifecycle = { mounts: 0, unmounts: 0 };

interface Probe {
  outcome: "success" | "failure";
}

function Engine({ setIsInCall, probe }: { setIsInCall: (v: boolean) => void; probe: Probe }) {
  const [shouldConnect, setShouldConnect] = useState(false);
  const startRequested = useVoiceCallControls((s) => s.startRequested);
  const launched = useRef(false);
  const start = async (): Promise<boolean> => {
    await Promise.resolve(); // mic + audio setup
    if (probe.outcome === "failure") return false;
    setShouldConnect(true);
    return true;
  };
  useEffect(() => {
    setIsInCall(shouldConnect);
  }, [shouldConnect, setIsInCall]);
  useEffect(() => {
    lifecycle.mounts++;
    return () => {
      lifecycle.unmounts++;
    };
  }, []);
  useEffect(() => {
    if (!startRequested) {
      launched.current = false;
      return;
    }
    consumeStartRequest({ ready: true, inCall: shouldConnect, start }, launched);
  });
  return null;
}

function Shell({ probe }: { probe: Probe }) {
  const [isInCall, setIsInCall] = useState(false);
  const startRequested = useVoiceCallControls((s) => s.startRequested);
  useEffect(() => settleStartRequestInCall(isInCall), [isInCall, startRequested]);
  const mounted = isInCall || startRequested;
  return (
    <>
      <span data-in-call={String(isInCall)} />
      {mounted ? <Engine setIsInCall={setIsInCall} probe={probe} /> : null}
    </>
  );
}

async function run(outcome: Probe["outcome"]) {
  const probe: Probe = { outcome };
  lifecycle.mounts = 0;
  lifecycle.unmounts = 0;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  useVoiceCallControls.setState({ startRequested: false, controls: null });
  await act(async () => root.render(<Shell probe={probe} />));
  await act(async () => useVoiceCallControls.getState().requestStart());
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
  const inCall = host.querySelector("span")?.getAttribute("data-in-call");
  await act(async () => root.unmount());
  host.remove();
  return { probe: { ...lifecycle }, inCall, requested: useVoiceCallControls.getState().startRequested };
}

test("composer-started call keeps the engine mounted until the shell is in call", async () => {
  const { probe, inCall, requested } = await run("success");
  assert.equal(inCall, "true");
  assert.equal(requested, false, "shell settles the request once in call");
  assert.equal(probe.mounts, 1);
  assert.equal(probe.unmounts, 1, "only the final test unmount");
});

test("failed composer start clears the request and unmounts the engine", async () => {
  const { probe, inCall, requested } = await run("failure");
  assert.equal(inCall, "false");
  assert.equal(requested, false);
  assert.equal(probe.mounts, 1);
  assert.equal(probe.unmounts, 1);
});

test("a request while already in call is settled without a second start", () => {
  useVoiceCallControls.setState({ startRequested: true });
  const launched = { current: false };
  let starts = 0;
  assert.equal(consumeStartRequest({ ready: true, inCall: true, start: async () => (starts++, true) }, launched), null);
  settleStartRequestInCall(true);
  assert.equal(useVoiceCallControls.getState().startRequested, false);
  assert.equal(starts, 0);
});
