/**
 * A composer icon with two actions: a click does the main one, and right-click,
 * press-and-hold or the keyboard's menu key opens its popover. Spread the
 * result on the button.
 */
import { useCallback, type MouseEvent, type PointerEvent } from "react";
import { useLongPress } from "../../(app)/longPress";

export function useSecondaryPress({ onPress, open, onOpenChange }: {
  onPress: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const hold = useLongPress(useCallback(() => onOpenChange(true), [onOpenChange]));
  return {
    "aria-haspopup": "dialog" as const,
    "aria-expanded": open,
    // Keep the caret in the message box.
    onMouseDown: (e: MouseEvent) => e.preventDefault(),
    onClick: (e: MouseEvent) => {
      // Letting go of a hold also clicks. A keyboard click (detail 0) is never that one.
      if (hold.consumeClick() && e.detail > 0) return;
      onPress();
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      // A touch hold opens and never toggles shut.
      if (!hold.contextMenu()) onOpenChange(!open);
    },
    onPointerDown: (e: PointerEvent) => { hold.down(e); },
    onPointerMove: (e: PointerEvent) => hold.move(e),
    onPointerUp: (e: PointerEvent) => { hold.up(e); },
    onPointerCancel: () => hold.cancel(),
    style: { WebkitTouchCallout: "none" as const },
  };
}
