/**
 * TASK-3492: the app shell's OutputArbiter, wired to the shared output
 * pipeline, the phone app's playback lock and each voice pane's socket. Owned
 * by VoiceCallProvider so every pane and read-aloud share one queue.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SharedAudioOutput } from "../../VoiceCallContext";
import { interruptAvatarSpeech } from "../../avatar/live/liveAvatarSink";
import { acquirePlayback, onPlaybackRevoked, releasePlayback } from "../../nativeShell/playbackLock";
import { speechTurn } from "../../callWindows/speechTurn";
import { cutLiveCapture, noteLiveTurn } from "../responseAudio/responseAudioStore";
import { OutputArbiter, type ArbiterState } from "./outputArbiter";

type Decoder = NonNullable<ReturnType<SharedAudioOutput["createTaggedDecoder"]>>;

interface SocketEntry {
  ws: WebSocket;
  decoder: Decoder | null;
  /** Pages the arbiter released before the output existed, in order. */
  waiting: { tag: string; page: Uint8Array }[];
}

export interface OutputArbiterHandle {
  arbiter: OutputArbiter;
  state: ArbiterState;
  registerSocket: (socketId: string, ws: WebSocket, botId: string) => void;
  unregisterSocket: (socketId: string) => void;
  /** Build decoders for sockets that got audio before the output was ready. */
  outputReady: () => void;
}

interface ArbiterEnv {
  sockets: Map<string, SocketEntry>;
  io: { current: { playFrame: SharedAudioOutput["playFrame"]; getBufferedSeconds: () => number; sinkIdle: () => boolean; resetOutput: () => void; suspendOutput: () => void; createTaggedDecoder: SharedAudioOutput["createTaggedDecoder"] } };
  output: { current: SharedAudioOutput["outputRef"]["current"] };
  buffered: { current: number };
}

/** Builds the arbiter around a mutable env the hook keeps current. */
function buildArbiter(env: ArbiterEnv): { arbiter: OutputArbiter; decoderFor: (entry: SocketEntry) => Decoder | null } {
  const decoderFor = (entry: SocketEntry): Decoder | null => {
    const context = env.output.current?.audioContext;
    if (entry.decoder && entry.decoder.context !== context) {
      entry.decoder.close();
      entry.decoder = null;
    }
    entry.decoder ??= env.io.current.createTaggedDecoder((tag, frame) => arbiter.frame(tag, frame), (tag) => arbiter.decoded(tag));
    if (entry.decoder) {
      for (const w of entry.waiting.splice(0)) entry.decoder.decode(w.tag, w.page);
    }
    return entry.decoder;
  };
  const arbiter: OutputArbiter = new OutputArbiter({
    acquire: (turnId, opts) => acquirePlayback(turnId, opts),
    release: (token) => releasePlayback(token),
    turn: speechTurn,
    sendStop: (socketId, turnId) => {
      const ws = env.sockets.get(socketId)?.ws;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "stop", turn_id: turnId }));
    },
    decode: (socketId, tag, page) => {
      const entry = env.sockets.get(socketId);
      if (!entry) return;
      const decoder = decoderFor(entry);
      if (decoder) decoder.decode(tag, page);
      else entry.waiting.push({ tag, page });
    },
    flushOutput: () => {
      cutLiveCapture(); // before the reset: it needs the unheard backlog (TASK-3786)
      env.io.current.resetOutput();
      interruptAvatarSpeech();
      env.buffered.current = 0;
    },
    suspendOutput: () => env.io.current.suspendOutput(),
    play: (frame, turnId) => {
      noteLiveTurn(turnId);
      env.io.current.playFrame(frame);
    },
    sinkIdle: () => env.io.current.sinkIdle(),
    sampleRate: () => env.output.current?.audioContext.sampleRate ?? 48_000,
    now: () => performance.now(),
  });
  return { arbiter, decoderFor };
}

export function useOutputArbiter(audioOutput: SharedAudioOutput, call: { inCall: boolean; callBot: string | null }): OutputArbiterHandle {
  const { outputRef, bufferedSecondsRef, getBufferedSeconds, sinkIdle, resetOutput, suspendOutput, playFrame, createTaggedDecoder } = audioOutput;
  const io = useRef({ playFrame, getBufferedSeconds, sinkIdle, resetOutput, suspendOutput, createTaggedDecoder });
  useEffect(() => { io.current = { playFrame, getBufferedSeconds, sinkIdle, resetOutput, suspendOutput, createTaggedDecoder }; }, [playFrame, getBufferedSeconds, sinkIdle, resetOutput, suspendOutput, createTaggedDecoder]);
  // The provider's output refs are stable for the app's lifetime.
  const [env] = useState<ArbiterEnv>(() => ({ sockets: new Map(), io, output: outputRef, buffered: bufferedSecondsRef }));
  const [{ arbiter, decoderFor }] = useState(() => buildArbiter(env));
  const sockets = env.sockets;

  const state = useSyncExternalStore(
    useCallback((cb) => arbiter.subscribe(cb), [arbiter]),
    () => arbiter.getState(),
    () => arbiter.getState(),
  );

  useEffect(() => onPlaybackRevoked((token) => arbiter.revoked(token)), [arbiter]);
  useEffect(() => speechTurn.listen(() => arbiter.turnCame(), () => arbiter.hushed()), [arbiter]);
  useEffect(() => { arbiter.setCall(call.inCall ? call.callBot : null); }, [arbiter, call.inCall, call.callBot]);

  const registerSocket = useCallback((socketId: string, ws: WebSocket, botId: string) => {
    const old = sockets.get(socketId);
    if (old && old.ws !== ws) {
      old.decoder?.close();
      arbiter.socketGone(socketId);
    }
    if (old?.ws !== ws) sockets.set(socketId, { ws, decoder: null, waiting: [] });
    arbiter.bindSocket(socketId, botId);
  }, [arbiter, sockets]);

  const unregisterSocket = useCallback((socketId: string) => {
    const entry = sockets.get(socketId);
    if (!entry) return;
    arbiter.socketGone(socketId);
    entry.decoder?.close();
    sockets.delete(socketId);
  }, [arbiter, sockets]);

  const outputReady = useCallback(() => {
    for (const entry of sockets.values()) if (entry.waiting.length) decoderFor(entry);
  }, [sockets, decoderFor]);

  return useMemo(() => ({ arbiter, state, registerSocket, unregisterSocket, outputReady }), [arbiter, state, registerSocket, unregisterSocket, outputReady]);
}
