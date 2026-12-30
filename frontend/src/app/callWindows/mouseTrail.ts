/**
 * TASK-4667: proves which avatar window is on this browser's computer. While
 * the voice server is looking (`locate`), a mouse movement over the page is
 * recorded for a moment, and each avatar window it could be records where the
 * mouse is on its own screen (`track`). The server (page_place.py) matches the
 * two; the browser and the avatar share calls and turns to speak only then.
 */
import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import type { Frame } from "./callWindowLink";

/** When (ms on this computer's clock), x, y. */
type Point = [number, number, number];

const RECORD_MS = 1_000;
const SAMPLE_MS = 40;
/** The pause after a movement that proved nothing doubles up to this. */
const PAUSE_MAX_MS = 15_000;

/** Where the mouse is on this computer's screen; only the desktop app knows. */
export async function screenCursor(): Promise<{ x: number; y: number } | null> {
  if (!DESKTOP_AVATAR) return null;
  const w = window as unknown as {
    __TAURI__?: { window?: { cursorPosition?: () => Promise<{ x: number; y: number }> } };
  };
  return (await w.__TAURI__?.window?.cursorPosition?.().catch(() => null)) ?? null;
}

export interface MouseTrail {
  /** True when the frame was for this. */
  receive: (msg: Frame) => boolean;
  /** The connection was lost: the server asks again on the next one. */
  stop: () => void;
}

export function createMouseTrail(send: (frame: Frame) => void, cursor = screenCursor): MouseTrail {
  let looking = false;
  let pauseMs = RECORD_MS;
  let quietUntil = 0;
  let trail: Point[] | null = null;
  let recording: ReturnType<typeof setTimeout> | undefined;
  let sampling = false;
  let stopped = 0;

  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    const now = Date.now();
    if (!trail) {
      if (now < quietUntil) return;
      trail = [];
      send({ type: "moving" });
      recording = setTimeout(() => {
        send({ type: "trail", points: trail ?? [] });
        trail = null;
        quietUntil = Date.now() + pauseMs;
        pauseMs = Math.min(pauseMs * 2, PAUSE_MAX_MS);
      }, RECORD_MS);
    }
    const last = trail.at(-1);
    if (last && now - last[0] < SAMPLE_MS / 2) return;
    // Zoom changes the size of a page pixel, never of a screen one.
    const scale = window.devicePixelRatio || 1;
    trail.push([now, event.clientX * scale, event.clientY * scale]);
  };

  const look = (on: boolean) => {
    if (on) {
      pauseMs = RECORD_MS;
      quietUntil = 0;
    }
    if (on === looking) return;
    looking = on;
    if (on) window.addEventListener("pointermove", onMove, { passive: true, capture: true });
    else {
      window.removeEventListener("pointermove", onMove, { capture: true });
      clearTimeout(recording);
      trail = null;
    }
  };

  const track = async () => {
    if (sampling) return;
    sampling = true;
    const run = stopped;
    const points: Point[] = [];
    const until = Date.now() + RECORD_MS;
    try {
      while (Date.now() < until && run === stopped) {
        const asked = Date.now();
        const at = await cursor();
        if (!at) return;
        points.push([(asked + Date.now()) / 2, at.x, at.y]);
        await new Promise((resolve) => setTimeout(resolve, SAMPLE_MS));
      }
      if (run === stopped) send({ type: "trail", points });
    } finally {
      sampling = false;
    }
  };

  return {
    receive: (msg) => {
      if (msg.type === "locate") look(true);
      else if (msg.type === "located") look(false);
      else if (msg.type === "track") void track();
      else return false;
      return true;
    },
    stop: () => {
      stopped += 1;
      look(false);
    },
  };
}
