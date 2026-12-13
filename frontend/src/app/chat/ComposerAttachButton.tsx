"use client";

import React, { useState } from "react";
import { Camera, Image, Paperclip, Plus } from "lucide-react";
import AnchoredPopover from "../AnchoredPopover";
import { useHoldPress } from "./useHoldPress";
import { COMPOSER_ICON_BUTTON, COMPOSER_ICON_BUTTON_OPEN } from "./composerRowStyles";

interface ComposerAttachButtonProps {
  onPickPhotos: () => void;
  onTakePhoto?: () => void;
  onAttachFiles: () => void;
}

const ITEM =
  "touch-manipulation select-none flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-body text-white/90 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300";

/**
 * TASK-3130: + only attaches. A tap opens Photos / Take photo / File; a hold
 * on touch or a right-click on desktop goes straight to the photo picker.
 */
function ComposerAttachButton({ onPickPhotos, onTakePhoto, onAttachFiles }: ComposerAttachButtonProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  const { ref: anchorRef, isPressing, consumeHold, handlers } = useHoldPress<HTMLButtonElement>({
    blocked: false,
    onHold: () => { setOpen(false); onPickPhotos(); },
  });
  const pick = (action: () => void) => { setOpen(false); action(); };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={(event) => {
          if (consumeHold(event)) return;
          setOpen((value) => !value);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (isPressing()) return;
          pick(onPickPhotos);
        }}
        {...handlers}
        onMouseDown={(event) => {
          event.preventDefault();
          handlers.onMouseDown?.(event);
        }}
        aria-label="Attach"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Attach · hold or right-click for photos"
        className={`touch-none ${COMPOSER_ICON_BUTTON} ${open ? COMPOSER_ICON_BUTTON_OPEN : ""}`}
        style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none" }}
      >
        <Plus aria-hidden="true" className="h-[18px] w-[18px]" />
      </button>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        direction="above"
        align="left"
        shieldOutsideClicks
        offset={8}
        className="floating-glass-surface select-none [-webkit-touch-callout:none] z-[100] w-[190px] rounded-xl border p-1"
      >
        <div role="menu" aria-label="Attach">
          <button type="button" role="menuitem" className={ITEM} onContextMenu={(event) => event.preventDefault()} onClick={() => pick(onPickPhotos)}>
            <Image aria-hidden="true" className="h-4 w-4" />Photos
          </button>
          {onTakePhoto && (
            <button type="button" role="menuitem" className={ITEM} onContextMenu={(event) => event.preventDefault()} onClick={() => pick(onTakePhoto)}>
              <Camera aria-hidden="true" className="h-4 w-4" />Take photo
            </button>
          )}
          <button type="button" role="menuitem" className={ITEM} onContextMenu={(event) => event.preventDefault()} onClick={() => pick(onAttachFiles)}>
            <Paperclip aria-hidden="true" className="h-4 w-4" />File
          </button>
        </div>
      </AnchoredPopover>
    </>
  );
}

export default React.memo(ComposerAttachButton);
