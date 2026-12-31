"use client";

import { useState } from "react";
import { useAvatarStore } from "../useAvatarStore";

/** The photo URL for a model path (must match API logic). */
export function modelPhotoUrl(modelPath: string): string {
  const rel = modelPath.replace(/^\/models\//, "");
  const noExt = rel.replace(/\.[^/.]+$/, "");
  return `/model-photos/${noExt.replace(/\//g, "__")}.jpg`;
}

/** An avatar's photo as a small picture, or a plain swatch when it has none. */
export function AvatarThumb({ path, className }: { path: string; className: string }) {
  const version = useAvatarStore((s) => s.photoVersions?.[path]);
  const src = version ? `${modelPhotoUrl(path)}?v=${version}` : modelPhotoUrl(path);
  const [failed, setFailed] = useState("");
  return failed === src
    ? <span aria-hidden className={`shrink-0 bg-gradient-to-br from-blue-600 to-indigo-900 ${className}`} />
    : <img src={src} alt="" className={`shrink-0 object-cover object-top ${className}`} onError={() => setFailed(src)} />;
}
