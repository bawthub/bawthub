import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
  attachSpeakerClaims,
  noteSentMessage,
  noteUserInput,
  resetSpeakerClaimsForTests,
} from "./speakerClaims";

type Frame = Record<string, unknown>;

function recorder() {
  const frames: Frame[] = [];
  return { frames, send: (frame: Frame) => { frames.push(frame); } };
}

const sentIds = (frames: Frame[]) =>
  frames.filter((f) => f.type === "sent").map((f) => f.message_id);

afterEach(() => {
  resetSpeakerClaimsForTests();
  mock.timers.reset();
});

describe("speaker claims (TASK-3276)", () => {
  it("claims a sent message on the bot's open socket only", () => {
    const sock = recorder();
    attachSpeakerClaims("dash", sock.send);
    noteSentMessage("dash", "m1");
    noteSentMessage("other", "m2");
    assert.deepEqual(sentIds(sock.frames), ["m1"]);
  });

  it("replays recent claims and input when the socket reconnects", () => {
    noteSentMessage("dash", "m1");
    const sock = recorder();
    attachSpeakerClaims("dash", sock.send);
    assert.deepEqual(sentIds(sock.frames), ["m1"]);
    assert.ok(sock.frames.some((f) => f.type === "active"));
  });

  it("reports input at most every few seconds", () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const sock = recorder();
    attachSpeakerClaims("dash", sock.send);
    noteUserInput();
    noteUserInput();
    assert.equal(sock.frames.length, 1);
    mock.timers.tick(6_000);
    noteUserInput();
    assert.equal(sock.frames.length, 2);
  });

  it("a stale socket's detach leaves the newer socket bound", () => {
    const first = recorder();
    const second = recorder();
    const detachFirst = attachSpeakerClaims("dash", first.send);
    attachSpeakerClaims("dash", second.send);
    detachFirst();
    noteSentMessage("dash", "m3");
    assert.deepEqual(sentIds(second.frames), ["m3"]);
    assert.deepEqual(sentIds(first.frames), []);
  });
});
