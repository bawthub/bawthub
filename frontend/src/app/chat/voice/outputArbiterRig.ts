import { createSpeechTurn, type SpeechTurnGate } from "../../callWindows/speechTurn";
import { OutputArbiter } from "./outputArbiter";
import type { ArbiterDeps } from "./outputArbiterTypes";

/** An OutputArbiter on a hand-moved clock, with everything it asks for logged (tests only). */
export function rig({ grant = true, ack = "auto", turn = createSpeechTurn().gate }: { grant?: boolean | "manual"; ack?: "auto" | "manual"; turn?: SpeechTurnGate } = {}) {
  let clock = 0;
  let nextToken = 1;
  let buffered = 0;
  /** Frames written that the sink has not yet reported played out. */
  let pending = false;
  const log = {
    stops: [] as string[],
    released: [] as (number | null)[],
    decoded: [] as { socket: string; tag: string; page: number }[],
    played: [] as number[],
    flushes: 0,
    rests: 0,
  };
  const acks: string[] = [];
  const grants: { turnId: string | null; resolve: (t: number | null) => void }[] = [];
  const deps: ArbiterDeps = {
    acquire: (turnId) =>
      grant === "manual"
        ? new Promise((resolve) => grants.push({ turnId, resolve }))
        : Promise.resolve(grant ? nextToken++ : null),
    turn,
    release: (token) => log.released.push(token),
    sendStop: (socket, turnId) => log.stops.push(`${socket}:${turnId}`),
    decode: (socket, tag, page) => {
      log.decoded.push({ socket, tag, page: page[0] });
      if (ack === "auto") queueMicrotask(() => arbiter.decoded(tag));
      else acks.push(tag);
    },
    flushOutput: () => { log.flushes++; buffered = 0; pending = false; },
    suspendOutput: () => { log.rests++; },
    play: (frame) => { log.played.push(frame[0]); pending = true; },
    sinkIdle: () => !pending && buffered <= 0.05,
    now: () => clock,
  };
  const arbiter = new OutputArbiter(deps);
  const page = (n: number) => new Uint8Array([n]);
  /** Every tag the decoder saw for a page byte. */
  const tagOf = (n: number) => log.decoded.find((d) => d.page === n)?.tag;
  return {
    arbiter, log, grants, acks, page, tagOf,
    advance: (ms: number) => { clock += ms; },
    setBuffered: (s: number) => { buffered = s; },
    /** The sink's own signal that everything written has played out. */
    sinkDrained: () => { pending = false; },
    settle: () => new Promise((r) => setTimeout(r, 0)),
  };
}
