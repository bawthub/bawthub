"use client";

import { useCallback, useEffect, useState } from "react";
import { trackResizePointer } from "@/app/chat/resizePointer";
import { readDevicePreference, writeDevicePreference } from "@/app/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

const FILE_MIN = 240;
const FILE_MAX = 420;
const DIFF_MIN = 520;

function savedFileWidth(): number {
  const value = Number(readDevicePreference(DEVICE_PREF_KEYS.repoFileWidth));
  return Number.isFinite(value) && value > 0 ? value : 300;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export function useRepoPaneWidths(containerWidth: number) {
  const [fileWidth, setFileWidth] = useState(savedFileWidth);

  useEffect(() => {
    writeDevicePreference(DEVICE_PREF_KEYS.repoFileWidth, String(Math.round(fileWidth)));
  }, [fileWidth]);

  const resize = useCallback((event: React.PointerEvent) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = fileWidth;

    trackResizePointer(event, {
      project: (pointer) =>
        clamp(startWidth + pointer.clientX - startX, FILE_MIN, Math.min(FILE_MAX, containerWidth - DIFF_MIN)),
      apply: setFileWidth,
      finish: () => {},
    });
  },[containerWidth, fileWidth]);

  return { fileWidth, resize };
}
