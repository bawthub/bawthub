/** TASK-4620: what the user's finger, mouse and keyboard do to the picture of a page, as input for that page. */
import type React from "react";
import { MAX_TEXT, PAGE_KEYS, type PageInput, type PageKey } from "@/lib/pageHandoff";

type Send = (event: PageInput) => void;
type Pointer = Pick<React.PointerEvent<HTMLElement>, "pointerId" | "pointerType" | "button" | "clientX" | "clientY" | "currentTarget">;

/** In the chat a finger's up-and-down drag scrolls the chat, so a press waits until it can't be one. */
const CHAT_HOLD_MS = 250;
const CHAT_SLOP_PX = 8;
/** Full screen only has to tell a press from the first of two scrolling fingers. */
const FULL_HOLD_MS = 80;
const FULL_SLOP_PX = 3;
/** Scrolling is sent in steps of this share of the picture's height. */
const SCROLL_STEP = 0.08;

const LAST = 0.9999;
const share = (value: number) => Math.min(LAST, Math.max(0, value));

function at(event: Pick<Pointer, "clientX" | "clientY" | "currentTarget">): { x: number; y: number } {
  const box = event.currentTarget.getBoundingClientRect();
  return { x: share((event.clientX - box.left) / box.width), y: share((event.clientY - box.top) / box.height) };
}

export function pointerInput(send: Send, full: boolean) {
  let press: { id: number; sent: boolean; last: { x: number; y: number }; from: [number, number]; timer?: ReturnType<typeof setTimeout> } | null = null;
  const fingers = new Map<number, number>();
  let scrolled = 0;

  const pressNow = () => {
    if (!press || press.sent) return;
    clearTimeout(press.timer);
    press.sent = true;
    send({ type: "down", ...press.last });
  };
  const letGo = () => {
    if (!press) return;
    clearTimeout(press.timer);
    if (press.sent) send({ type: "up", ...press.last });
    press = null;
  };

  return {
    down(event: Pointer) {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const touch = event.pointerType === "touch";
      if (touch && full) {
        fingers.set(event.pointerId, event.clientY);
        if (fingers.size > 1) {
          letGo();
          scrolled = 0;
          return;
        }
      }
      if (press) return;
      press = { id: event.pointerId, sent: false, last: at(event), from: [event.clientX, event.clientY] };
      if (touch) press.timer = setTimeout(pressNow, full ? FULL_HOLD_MS : CHAT_HOLD_MS);
      else pressNow();
    },
    move(event: Pointer) {
      const before = fingers.get(event.pointerId);
      if (before !== undefined) fingers.set(event.pointerId, event.clientY);
      if (before !== undefined && fingers.size > 1) {
        scrolled += (before - event.clientY) / fingers.size / event.currentTarget.getBoundingClientRect().height;
        if (Math.abs(scrolled) >= SCROLL_STEP) {
          send({ type: "wheel", ...at(event), dy: scrolled });
          scrolled = 0;
        }
        return;
      }
      if (press?.id !== event.pointerId) return;
      if (!press.sent) {
        const [dx, dy] = [Math.abs(event.clientX - press.from[0]), Math.abs(event.clientY - press.from[1])];
        // Going up or down, it may be a scroll the browser hasn't claimed yet: holding on is no press.
        if (!full && dy >= CHAT_SLOP_PX && dy > dx) clearTimeout(press.timer);
        if (full ? Math.max(dx, dy) < FULL_SLOP_PX : dx < CHAT_SLOP_PX || dx < dy) return;
        pressNow(); // where it began, so a slider's handle is what gets held
      }
      press.last = at(event);
      send({ type: "move", ...press.last });
    },
    up(event: Pointer) {
      fingers.delete(event.pointerId);
      if (press?.id !== event.pointerId) return;
      pressNow();
      press.last = at(event);
      letGo();
    },
    /** The browser took the finger, to scroll the chat: a press already made is let go, any other never was. */
    cancel(event: Pointer) {
      fingers.delete(event.pointerId);
      if (press?.id === event.pointerId) letGo();
    },
    wheel(event: Pick<React.WheelEvent<HTMLElement>, "deltaY" | "deltaMode" | "clientX" | "clientY" | "currentTarget">) {
      const { height } = event.currentTarget.getBoundingClientRect();
      scrolled += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1) / height;
      if (Math.abs(scrolled) < SCROLL_STEP) return;
      send({ type: "wheel", ...at(event), dy: Math.max(-3, Math.min(3, scrolled)) });
      scrolled = 0;
    },
    /** The picture goes away. */
    leave: letGo,
  };
}

/** Keeps something to delete in the field, or a phone's Backspace would say nothing. */
export const FIELD_REST = "\u200b";

/**
 * Typing goes to a field nobody sees, because only a field opens a phone's
 * keyboard. Phone keyboards rewrite words as they go, so what changed in the
 * field is what is typed on the page.
 */
export function typedInput(send: Send) {
  let had = [...FIELD_REST];
  const sync = (field: HTMLInputElement, composing: boolean) => {
    const has = [...field.value];
    let same = 0;
    while (same < had.length && same < has.length && had[same] === has[same]) same += 1;
    for (let i = same; i < had.length; i += 1) send({ type: "key", key: "Backspace" });
    const added = has.slice(same).filter((char) => char !== FIELD_REST && !/\p{C}/u.test(char));
    for (let i = 0; i < added.length; i += MAX_TEXT) send({ type: "text", text: added.slice(i, i + MAX_TEXT).join("") });
    had = has;
    if (!composing && !has.length) rest(field);
  };
  const rest = (field: HTMLInputElement) => {
    field.value = FIELD_REST;
    had = [...FIELD_REST];
  };
  return {
    rest,
    sync,
    /** Whether the key was one for the page. The rest arrive as typing. */
    key(key: string): boolean {
      if (key === "Backspace" || !(PAGE_KEYS as readonly string[]).includes(key)) return false;
      send({ type: "key", key: key as PageKey });
      return true;
    },
  };
}
