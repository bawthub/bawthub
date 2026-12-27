import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { act } from "react";
import type { CampusSnapshot } from "./campusModel";
import type { CampusSource, UseCampus } from "./useCampus";

const streaming = new Set<string>();
mock.module("@/app/chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => streaming } });

test("a first load that failed can be tried again", async () => {
  const { useCampus } = await import("./useCampus");
  let answer: (snapshot: CampusSnapshot | null) => void = () => {};
  let calls = 0;
  const source: CampusSource = {
    fetchSnapshot: () => ++calls === 1 ? Promise.reject(new Error("offline")) : new Promise((resolve) => { answer = resolve; }),
  };
  let campus!: UseCampus;
  function Probe() { campus = useCampus(source); return null; }
  await mountTest(<Probe />);
  await act(async () => {});
  assert.equal(campus.status, "error");
  await act(async () => campus.retry());
  assert.equal(campus.status, "loading");
  assert.equal(calls, 2);
  await act(async () => answer(null));
  assert.equal(campus.status, "unavailable");
});
