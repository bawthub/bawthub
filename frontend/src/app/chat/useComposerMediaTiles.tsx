"use client";

import React, { useRef, useState } from "react";
import CameraCaptureDialog, { useHasCamera } from "./CameraCaptureDialog";
import { useHasTouch } from "./viewport/useTouchDevice";

interface Options {
  isTouchDevice: boolean;
  /** Change handler for the hidden photo picker input. */
  onFilesSelected: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onCapture: (file: File) => void;
  onCameraClosed: () => void;
}

interface MediaTiles {
  attachPhotos: (() => void) | undefined;
  takePhoto: (() => void) | undefined;
  /** TASK-3130: the + attach menu's Photos on every device (media-only picker). */
  pickPhotos: () => void;
  /** TASK-3130: the + attach menu's Take photo; phones use the native camera capture. */
  capturePhoto: (() => void) | undefined;
  /** Hidden photo input plus the camera dialog when open; render once. */
  mediaElements: React.ReactNode;
}

/**
 * The composer's Photos and Camera quick tiles. Phones (any touch input, not
 * just a coarse primary pointer: the Fold reports a fine one, TASK-3060) get
 * the photo picker and keep their native Camera/Files sheet. Desktop pickers
 * never offer the camera, so desktops that report one get an in-app capture
 * dialog instead (TASK-3068).
 */
export function useComposerMediaTiles({
  isTouchDevice,
  onFilesSelected,
  onCapture,
  onCameraClosed,
}: Options): MediaTiles {
  // TASK-2888: an input with no accept filter makes Android offer only
  // Camera/Camcorder/Files. A media-only accept opens its photo picker.
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const captureInputRef = useRef<HTMLInputElement | null>(null);
  const hasTouch = useHasTouch();
  const phoneLike = isTouchDevice || hasTouch;
  const hasCamera = useHasCamera(!phoneLike);
  const [cameraOpen, setCameraOpen] = useState(false);
  return {
    attachPhotos: phoneLike ? () => photoInputRef.current?.click() : undefined,
    takePhoto: hasCamera ? () => setCameraOpen(true) : undefined,
    pickPhotos: () => photoInputRef.current?.click(),
    capturePhoto: phoneLike ? () => captureInputRef.current?.click() : hasCamera ? () => setCameraOpen(true) : undefined,
    mediaElements: (
      <>
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={onFilesSelected}
        />
        {phoneLike && (
          <input
            ref={captureInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={onFilesSelected}
          />
        )}
        {cameraOpen && (
          <CameraCaptureDialog
            onClose={() => {
              setCameraOpen(false);
              onCameraClosed();
            }}
            onCapture={onCapture}
          />
        )}
      </>
    ),
  };
}
