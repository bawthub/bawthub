"use client";

import MainMenuSubNav from "@/app/MainMenuSubNav";
import type { Mode } from "./_components/PromptSettings";

export const modeHref = (mode: Mode) => `/studio/${mode}`;

export function modeFromPath(pathname: string): Mode {
  return pathname.startsWith(modeHref("video")) ? "video" : "image";
}

export default function StudioSubNav() {
  return <MainMenuSubNav destinationKey="studio" />;
}
