import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveChatScrollSnapshot,
  type ChatScrollSnapshot,
} from "./useChatScrollLock";

const FOLLOWING: ChatScrollSnapshot = {
  mode: "following",
  isAtBottom: true,
  bottomDistance: 0,
};

const LOCKED: ChatScrollSnapshot = {
  mode: "locked",
  isAtBottom: false,
  bottomDistance: 400,
};

test("a user scroll gesture away from the bottom locks the transcript", () => {
  const next = resolveChatScrollSnapshot({
    previousSnapshot: FOLLOWING,
    geometry: { scrollTop: 700, scrollHeight: 1800, clientHeight: 600 },
    userIntent: true,
  });

  assert.equal(next.mode, "locked");
  assert.equal(next.isAtBottom, false);
});

test("programmatic scroll updates geometry without changing lock mode", () => {
  const next = resolveChatScrollSnapshot({
    previousSnapshot: LOCKED,
    geometry: { scrollTop: 1200, scrollHeight: 1800, clientHeight: 600 },
    programmatic: true,
  });

  assert.equal(next.mode, "locked");
  assert.equal(next.isAtBottom, true);
});

test("a user returning to the bottom resumes following", () => {
  const next = resolveChatScrollSnapshot({
    previousSnapshot: LOCKED,
    geometry: { scrollTop: 1120, scrollHeight: 1800, clientHeight: 600 },
    userIntent: true,
  });

  assert.equal(next.mode, "following");
  assert.equal(next.isAtBottom, true);
});

test("completion-time layout shrink cannot release a held lock at the bottom", () => {
  // The live row can disappear before the terminal row has its measured
  // height. Browsers clamp scrollTop to the temporary new maximum and emit a
  // scroll event with no user gesture. The locked height-floor correction runs
  // immediately afterward, so this transient geometry must not unlock first.
  const next = resolveChatScrollSnapshot({
    previousSnapshot: LOCKED,
    geometry: { scrollTop: 1200, scrollHeight: 1800, clientHeight: 600 },
  });

  assert.equal(next.mode, "locked");
  assert.equal(next.isAtBottom, true);
});

test("a held lock survives streaming scroll events that carry no user intent", () => {
  // Content grew below the reader; the resulting scroll event has no
  // userIntent. The lock must hold — this is the bug the redesign fixes.
  const next = resolveChatScrollSnapshot({
    previousSnapshot: LOCKED,
    geometry: { scrollTop: 1000, scrollHeight: 2400, clientHeight: 600 },
  });

  assert.equal(next.mode, "locked");
  assert.equal(next.isAtBottom, false);
});

test("streaming growth while following never self-locks (no user intent)", () => {
  const next = resolveChatScrollSnapshot({
    previousSnapshot: FOLLOWING,
    geometry: { scrollTop: 1200, scrollHeight: 2100, clientHeight: 600 },
  });

  assert.equal(next.mode, "following");
  assert.equal(next.isAtBottom, false);
});

test("a layout-induced scroll while following does not lock without a gesture", () => {
  // Virtualizer re-measure / scrollTop clamp / keyboard resize: no userIntent,
  // so following holds even though the bottom is briefly off screen.
  const next = resolveChatScrollSnapshot({
    previousSnapshot: FOLLOWING,
    geometry: { scrollTop: 1000, scrollHeight: 1800, clientHeight: 600 },
  });

  assert.equal(next.mode, "following");
});

test("user intent locks even mid-stream (layout shifting underneath)", () => {
  const next = resolveChatScrollSnapshot({
    previousSnapshot: FOLLOWING,
    geometry: { scrollTop: 1000, scrollHeight: 1800, clientHeight: 500 },
    userIntent: true,
  });

  assert.equal(next.mode, "locked");
});

test("a verified small scroll-up locks even inside the re-follow threshold", () => {
  // 40px up is inside CHAT_SCROLL_BOTTOM_THRESHOLD. Staying "following" here
  // let the next idle mutation/resize pin the reader straight back down.
  const geometry = { scrollTop: 1160, scrollHeight: 1800, clientHeight: 600 };
  const next = resolveChatScrollSnapshot({
    previousSnapshot: FOLLOWING, geometry, userIntent: true, userLeftBottom: true,
  });
  assert.equal(next.mode, "locked");
  assert.equal(next.isAtBottom, true);
  // Intent alone (a downward wheel at the bottom) keeps following.
  assert.equal(resolveChatScrollSnapshot({ previousSnapshot: FOLLOWING, geometry, userIntent: true }).mode, "following");
});
