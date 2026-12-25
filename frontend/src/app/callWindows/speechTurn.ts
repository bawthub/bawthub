/**
 * TASK-4109: this window's turn to read a reply aloud. The browser and the
 * desktop avatar each have their own output queue, so the voice server gives
 * the windows of one computer turns (bawthub/speech_turns.py).
 *
 * The queue asks here before a reply with sound plays, and says when it has
 * played out. With nobody to take turns with (a phone, or no voice server) it
 * plays at once, so a reply is never held for good.
 */
type Frame = Record<string, unknown>;

/** A dropped connection comes back within this; after that the window is on its own. */
export const ALONE_MS = 5_000;

export interface SpeechTurnGate {
  /** No other window to take turns with. */
  alone: () => boolean;
  /** Asks for [reply]'s turn; true once it has come. Replaces the last ask. */
  take: (reply: string, readAloud?: boolean) => boolean;
  /** Resolves when [take] should be asked again, or was replaced. */
  changed: () => Promise<void>;
  /** Nothing to say: the next window may speak. */
  leave: () => void;
  /** Called when a turn comes, and when read-aloud elsewhere stops this window. */
  listen: (onTurn: () => void, onHush: () => void) => () => void;
}

export interface SpeechTurnLink {
  /** A connection to the server is being opened, or was lost. */
  offline: () => void;
  receive: (msg: Frame) => boolean;
  /** This page keeps no connection any more. */
  close: () => void;
}

export function createSpeechTurn(): { gate: SpeechTurnGate; open: (send: (frame: Frame) => void) => SpeechTurnLink } {
  let send: ((frame: Frame) => void) | null = null;
  let state: "alone" | "offline" | "online" = "alone";
  let ask: { reply: string; readAloud: boolean; mine: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiters: (() => void)[] = [];
  let listener: { onTurn: () => void; onHush: () => void } | null = null;

  const wake = () => { for (const done of waiters.splice(0)) done(); };
  const tell = () => {
    if (ask && state === "online") send?.({ type: "speak", reply: ask.reply, read_aloud: ask.readAloud });
  };
  const goAlone = () => {
    clearTimeout(timer);
    state = "alone";
    if (ask) ask.mine = true;
    wake();
    listener?.onTurn();
  };

  const gate: SpeechTurnGate = {
    alone: () => state === "alone",
    take: (reply, readAloud = false) => {
      if (ask?.reply !== reply) {
        ask = { reply, readAloud, mine: state === "alone" };
        wake();
        tell();
      }
      return ask.mine;
    },
    changed: () => new Promise((resolve) => { waiters.push(resolve); }),
    leave: () => {
      if (!ask) return;
      ask = null;
      wake();
      if (state === "online") send?.({ type: "spoken" });
    },
    listen: (onTurn, onHush) => {
      const mine = { onTurn, onHush };
      listener = mine;
      return () => { if (listener === mine) listener = null; };
    },
  };

  const open = (sendFrame: (frame: Frame) => void): SpeechTurnLink => {
    send = sendFrame;
    const offline = () => {
      if (state === "offline") return;
      state = "offline";
      clearTimeout(timer);
      timer = setTimeout(goAlone, ALONE_MS);
    };
    offline();
    return {
      offline: () => { if (state === "online") offline(); },
      receive: (msg) => {
        if (msg.type === "speech") {
          clearTimeout(timer);
          state = "online";
          tell();
        } else if (msg.type === "speak") {
          if (ask && ask.reply === msg.reply && !ask.mine) {
            ask.mine = true;
            wake();
            listener?.onTurn();
          }
        } else if (msg.type === "hush") {
          listener?.onHush();
        } else return false;
        return true;
      },
      close: () => {
        send = null;
        goAlone();
      },
    };
  };
  return { gate, open };
}

const shared = createSpeechTurn();
/** The page's own turn-taking: the output queue asks, CallWindows connects it. */
export const speechTurn = shared.gate;
export const openSpeechTurn = shared.open;
