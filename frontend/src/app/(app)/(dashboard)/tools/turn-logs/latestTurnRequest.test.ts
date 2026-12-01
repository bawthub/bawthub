import assert from "node:assert/strict";
import test from "node:test";
import { latestTurnRequest } from "./latestTurnRequest";

test("only the latest out-of-order turn-list response may select a turn", async () => {
  const requests = latestTurnRequest();
  const selection: string[] = [];
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstResponse = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const secondResponse = new Promise<void>((resolve) => { releaseSecond = resolve; });

  const firstIsCurrent = requests.begin();
  const first = firstResponse.then(() => { if (firstIsCurrent()) selection.push("first"); });
  const secondIsCurrent = requests.begin();
  const second = secondResponse.then(() => { if (secondIsCurrent()) selection.push("second"); });

  releaseSecond();
  await second;
  releaseFirst();
  await first;
  assert.deepEqual(selection, ["second"]);

  // A click invalidates the pending response even before navigation starts its fetch.
  const previousIsCurrent = requests.begin();
  requests.cancel();
  assert.equal(previousIsCurrent(), false);
});
