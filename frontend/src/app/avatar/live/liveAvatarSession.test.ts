import assert from "node:assert/strict";
import test from "node:test";
import { attachAvatarChannel, avatarSinkActive, setAvatarReady } from "./liveAvatarSink";
import { startLiveAvatar, type SessionDeps } from "./liveAvatarSession";

const openChannel = { readyState: "open", bufferedAmount: 0, send: () => undefined } as unknown as RTCDataChannel;
const sink = { attach: attachAvatarChannel, setReady: setAvatarReady };
const noop = { onStream: () => undefined, onFailed: () => undefined };

function deps(fetchImpl: typeof fetch, createPeer: SessionDeps["createPeer"]): SessionDeps {
  return { fetch: fetchImpl, createPeer, sink };
}

test("unreachable health stays hidden: no peer, sink detached so local audio plays", async () => {
  attachAvatarChannel(openChannel, true);
  assert.equal(avatarSinkActive(), true);
  let peers = 0;
  const result = await startLiveAvatar("nova", noop, deps(
    async () => Response.json({ configured: true, reachable: false }),
    () => { peers += 1; throw new Error("must not connect"); },
  ));
  assert.deepEqual(result.ok ? null : result.reason, "unreachable");
  assert.equal(peers, 0);
  assert.equal(avatarSinkActive(), false);
});

test("unconfigured and network errors degrade the same way", async () => {
  const unconfigured = await startLiveAvatar("nova", noop, deps(async () => Response.json({ configured: false }), () => { throw new Error("no"); }));
  assert.equal(unconfigured.ok ? null : unconfigured.reason, "not_configured");
  const down = await startLiveAvatar("nova", noop, deps(async () => { throw new TypeError("offline"); }, () => { throw new Error("no"); }));
  assert.equal(down.ok ? null : down.reason, "unreachable");
  assert.equal(avatarSinkActive(), false);
});

test("a rejected offer closes the peer and leaves the sink detached", async () => {
  let closed = false;
  const calls: string[] = [];
  const listeners = new Map<string, () => void>();
  const channel = {
    binaryType: "blob",
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
  };
  const peer = {
    iceGatheringState: "complete",
    connectionState: "new",
    localDescription: { sdp: "v=0", type: "offer" },
    addTransceiver: () => undefined,
    createDataChannel: () => channel,
    createOffer: async () => ({ sdp: "v=0", type: "offer" }),
    setLocalDescription: async () => undefined,
    setRemoteDescription: async () => undefined,
    addEventListener: () => undefined,
    close: () => { closed = true; },
  } as unknown as ReturnType<SessionDeps["createPeer"]>;
  const result = await startLiveAvatar("nova", noop, deps(async (input) => {
    calls.push(String(input));
    if (String(input).endsWith("/health")) return Response.json({ configured: true, reachable: true, renderer: "ready" });
    if (String(input).endsWith("/offer")) return Response.json({ detail: "unknown avatar" }, { status: 404 });
    return Response.json({ ok: true });
  }, () => peer));
  assert.equal(result.ok ? null : result.reason, "connect_failed");
  assert.equal(closed, true);
  assert.equal(avatarSinkActive(), false);
  assert.ok(calls.includes("/api/avatar-live/session/stop"));
  // A late channel open after failure must not re-attach the sink.
  listeners.get("open")?.();
  assert.equal(avatarSinkActive(), false);
});

test("stop names the answered session, so a replaced browser can't end its successor", async () => {
  const calls: string[] = [];
  const peer = {
    iceGatheringState: "complete",
    connectionState: "new",
    localDescription: { sdp: "v=0", type: "offer" },
    addTransceiver: () => undefined,
    createDataChannel: () => ({ addEventListener: () => undefined }),
    createOffer: async () => ({ sdp: "v=0", type: "offer" }),
    setLocalDescription: async () => undefined,
    setRemoteDescription: async () => undefined,
    addEventListener: () => undefined,
    close: () => undefined,
  } as unknown as ReturnType<SessionDeps["createPeer"]>;
  const result = await startLiveAvatar("nova", noop, deps(async (input) => {
    calls.push(String(input));
    if (String(input).endsWith("/health")) return Response.json({ configured: true, reachable: true, renderer: "ready" });
    if (String(input).endsWith("/offer")) return Response.json({ sdp: "v=0", type: "answer", session_id: "s7" });
    return Response.json({ ok: true });
  }, () => peer));
  assert.ok(result.ok);
  result.session.stop();
  assert.ok(calls.includes("/api/avatar-live/session/stop?session_id=s7"));
});
