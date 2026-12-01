"use client";

import { useCallback, useEffect, useState } from "react";

const FILE_MIN = 240;
const FILE_MAX = 420;
const DIFF_MIN = 520;

function readWidth(key: string, fallback: number): number {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch {
    return fallback;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export function useRepoPaneWidths(containerWidth: number) {
  const [fileWidth, setFileWidth] = useState(() => readWidth("repos-workspace-file-width", 300));

  useEffect(() => {
    try {
      localStorage.setItem("repos-workspace-file-width", String(Math.round(fileWidth)));
    } catch {
      // Storage is optional; the in-memory width still works.
    }
  }, [fileWidth]);

  const resize = useCallback((event: React.PointerEvent) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = fileWidth;

    const move = (pointer: PointerEvent) => {
      const requested = startWidth + pointer.clientX - startX;
      setFileWidth(clamp(requested, FILE_MIN, Math.min(FILE_MAX, containerWidth - DIFF_MIN)));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }, [containerWidth, fileWidth]);

  return { fileWidth, resize };
}
