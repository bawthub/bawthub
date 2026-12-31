"use client";

import { useState, type ReactNode } from "react";
import clsx from "clsx";

export const portraitUrl = (slug: string) => `/api/llm/profiles/bot/${encodeURIComponent(slug)}/portrait`;

/**
 * A bot's own picture, for the big spots only: small ones keep the emoji,
 * which still reads at that size (TASK-4759). `className` sizes the box; the
 * whole picture fits in it, uncropped. `version` is the roster's `portrait`,
 * so the box has its size before the picture arrives and a new picture loads
 * by itself. `fallback` (the emoji) shows for a bot without one, or if it
 * won't load.
 */
export function BotPortrait({ slug, version, className, fallback }: {
  slug: string;
  version: string | null | undefined;
  className: string;
  fallback: ReactNode;
}) {
  const src = version ? `${portraitUrl(slug)}?v=${version}` : null;
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return fallback;
  return (
    <span className={clsx("flex shrink-0 items-center justify-center", className)} data-bot-portrait>
      <img key={src} src={src} alt="" draggable={false} onError={() => setFailed(src)}
        className="max-h-full max-w-full select-none rounded-[10px]" />
    </span>
  );
}
