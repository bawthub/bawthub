import { useState } from "react";
import type { MessageAttachment } from "../messageTypes";
import type { BrowseStep } from "./browseSessions";

/** The newest step with a picture. */
export const lastPicture = (steps: readonly BrowseStep[]): BrowseStep | null => steps.findLast((step) => step.picture) ?? null;

/** One step's picture in the box around it. One that can't be loaded says so; another's never stands in for it. */
export default function BrowsePicture({ picture, alt, thumb = false, empty = "" }: {
  picture: MessageAttachment | null; alt: string; thumb?: boolean; empty?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = picture && ((thumb ? picture.urls.thumb : undefined) ?? picture.urls.preview ?? picture.urls.original);
  if (!src || failed === src) {
    return <span className={`flex h-full w-full items-center justify-center px-2 text-center text-white/60 ${thumb ? "text-caption" : "text-body"}`}>{src ? "Picture unavailable" : empty}</span>;
  }
  // The same element throughout, so the old picture stays until the new one has loaded.
  return <img src={src} alt={alt} draggable={false} onError={() => setFailed(src)}
    className={`block h-full w-full ${thumb ? "object-cover object-top" : "object-contain"}`} />;
}
