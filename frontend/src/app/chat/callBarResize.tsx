/** TASK-2981: the call bar's corner resize handle (touch and mouse). Width only:
 *  the width picks the layout (four across or two by two); a free height only
 *  stretched the buttons into tall pills. */
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { resizeWidth, saveCallBarWidth } from "./callBarPosition";

export type CallBarSize = { width: number | null };

/** Sits on the corner facing the open room, so dragging it outward grows the bar
 *  wider; dragging it inward shrinks it. */
export function CallBarResizeHandle({ rootRef, right, top, onSize, onActive }: { rootRef: RefObject<HTMLDivElement | null>; right: boolean; top: boolean; onSize: (s: CallBarSize) => void; onActive: (on: boolean) => void }) {
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const bar = rootRef.current;
    const room = bar?.parentElement;
    if (!bar || !room) return;
    const b = bar.getBoundingClientRect();
    const r = room.getBoundingClientRect();
    const dirX = right ? -1 : 1;
    const sx = e.clientX;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture?.(e.pointerId);
    onActive(true);
    let last = { width: b.width };
    const move = (ev: PointerEvent) => {
      last = { width: resizeWidth(b.width, (ev.clientX - sx) * dirX, r.width) };
      onSize(last);
    };
    const end = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      onActive(false);
      saveCallBarWidth(last.width);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };
  return (
    <div
      role="separator"
      aria-label="Resize call bar"
      title="Drag to resize"
      data-testid="call-bar-resize"
      onPointerDown={onPointerDown}
      className={`pointer-events-auto absolute z-20 flex h-7 w-7 touch-none p-1 text-white/40 hover:text-white/80 cursor-ew-resize ${top ? "top-0 items-start" : "bottom-0 items-end"} ${right ? "left-0 justify-start" : "right-0 justify-end"}`}
    >
      <svg aria-hidden="true" viewBox="0 0 10 10" className={`h-2.5 w-2.5 ${right ? "-scale-x-100" : ""} ${top ? "-scale-y-100" : ""}`}><path d="M9 1 1 9M9 5 5 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
    </div>
  );
}
