/**
 * One live avatar WebRTC session (TASK-2825), kept free of React so the
 * degrade path is testable.
 *
 * Protocol (avatar_service/stream_app.py): the browser offers recvonly video +
 * audio and opens one data channel (the service accepts any label) carrying
 * 24 kHz int16 PCM frames plus JSON {t:"end"|"interrupt"} controls; that is
 * what liveAvatarSink sends. The service answers with the full SDP (no
 * trickle ICE), so the offer is sent after local gathering completes.
 *
 * The sink is only marked ready once the remote video is playing, so local
 * audio keeps playing until the face is actually on screen; any failure
 * detaches the sink so voice falls back to the speakers.
 */
import { attachAvatarChannel, setAvatarReady } from "./liveAvatarSink";
import { avatarUsable, fetchAvatarHealth, stopAvatarSession, type AvatarHealth } from "./liveAvatarApi";

export const AVATAR_CHANNEL_LABEL = "speech";
const ICE_GATHER_TIMEOUT_MS = 3_000;

type Peer = Pick<RTCPeerConnection,
  "addTransceiver" | "createDataChannel" | "createOffer" | "setLocalDescription" | "setRemoteDescription"
  | "close" | "addEventListener" | "iceGatheringState" | "localDescription" | "connectionState">;

export interface SinkApi {
  attach: (channel: RTCDataChannel | null, ready?: boolean) => void;
  setReady: (ready: boolean) => void;
}

export interface SessionDeps {
  fetch: typeof fetch;
  createPeer: () => Peer;
  sink: SinkApi;
}

export const defaultSessionDeps = (): SessionDeps => ({
  fetch: (...args) => fetch(...args),
  createPeer: () => new RTCPeerConnection({ iceServers: [] }),
  sink: { attach: attachAvatarChannel, setReady: setAvatarReady },
});

export type StartResult =
  | { ok: true; session: LiveAvatarSession }
  | { ok: false; reason: "not_configured" | "unreachable" | "connect_failed"; health?: AvatarHealth };

export interface LiveAvatarSession {
  stream: MediaStream | null;
  /** Video is on screen: route TTS to the avatar. */
  markPlaying: () => void;
  /** Detach the sink, close the peer and stop the service session. */
  stop: () => void;
}

interface StartOptions {
  onStream: (stream: MediaStream) => void;
  /** The connection dropped after it was up. */
  onFailed: () => void;
  signal?: AbortSignal;
}

function waitForIce(pc: Peer): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, ICE_GATHER_TIMEOUT_MS);
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") done(); });
  });
}

export async function startLiveAvatar(bot: string, opts: StartOptions, deps: SessionDeps = defaultSessionDeps()): Promise<StartResult> {
  deps.sink.attach(null);
  const health = await fetchAvatarHealth(deps.fetch);
  if (!avatarUsable(health)) {
    return { ok: false, reason: health.configured ? "unreachable" : "not_configured", health };
  }
  if (opts.signal?.aborted) return { ok: false, reason: "connect_failed" };

  let pc: Peer | null = null;
  let stopped = false;
  let posted = false;
  let sessionId: string | undefined;
  const session: LiveAvatarSession = {
    stream: null,
    markPlaying: () => { if (!stopped) deps.sink.setReady(true); },
    stop: () => {
      if (stopped) return;
      stopped = true;
      deps.sink.attach(null);
      try { pc?.close(); } catch { /* already closed */ }
      // Before the answer arrives the id is unknown; an unscoped stop is the
      // only way to end the session this offer may have started.
      if (posted) stopAvatarSession(deps.fetch, sessionId);
    },
  };

  try {
    pc = deps.createPeer();
    pc.addTransceiver("video", { direction: "recvonly" });
    pc.addTransceiver("audio", { direction: "recvonly" });
    const channel = pc.createDataChannel(AVATAR_CHANNEL_LABEL, { ordered: true });
    channel.binaryType = "arraybuffer";
    channel.addEventListener("open", () => { if (!stopped) deps.sink.attach(channel, false); });
    channel.addEventListener("close", () => { if (!stopped) deps.sink.attach(null); });
    pc.addEventListener("track", (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      if (session.stream !== stream) { session.stream = stream; opts.onStream(stream); }
    });
    pc.addEventListener("connectionstatechange", () => {
      const state = pc?.connectionState;
      if (!stopped && (state === "failed" || state === "closed" || state === "disconnected")) {
        session.stop();
        opts.onFailed();
      }
    });

    await pc.setLocalDescription(await pc.createOffer());
    await waitForIce(pc);
    if (opts.signal?.aborted) { session.stop(); return { ok: false, reason: "connect_failed" }; }
    const local = pc.localDescription;
    if (!local) throw new Error("no local description");
    posted = true;
    const res = await deps.fetch("/api/avatar-live/offer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sdp: local.sdp, type: local.type, bot }),
      signal: opts.signal,
    });
    if (!res.ok) throw new Error(`offer ${res.status}`);
    const answer = (await res.json()) as { sdp: string; type: RTCSdpType; session_id?: string };
    if (typeof answer.session_id === "string") sessionId = answer.session_id;
    if (opts.signal?.aborted) { session.stop(); return { ok: false, reason: "connect_failed" }; }
    await pc.setRemoteDescription({ sdp: answer.sdp, type: answer.type });
    return { ok: true, session };
  } catch {
    session.stop();
    return { ok: false, reason: "connect_failed", health };
  }
}
